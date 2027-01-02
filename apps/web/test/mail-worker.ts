import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare, type V4ModuleDefinition } from "miniflare";

const app = resolve(import.meta.dirname, "..");
const serverDir = join(app, "dist/server");
const resourceTemplate = join(app, "dist/test-resource-template");

interface BuiltConfig {
	compatibility_date: string;
	compatibility_flags?: string[];
}

/** One line the Worker wrote to its console. */
export interface WorkerLog {
	level: string;
	message: string;
}

/** What Mail handed to its email binding. */
/** What the `EMAIL` binding was asked to send: account email, or mail from a mailbox. */
export interface SentEmail {
	from: string | { name: string; email: string };
	to: string | string[];
	cc?: string[];
	subject: string;
	text: string;
	html?: string;
	headers?: Record<string, string>;
	attachments?: {
		filename: string;
		type: string;
		disposition: "attachment" | "inline";
		contentId?: string;
		content: string;
	}[];
	/** The id `send()` gave back for it, as Email Service's delivery events name it. */
	messageId: string;
}

/** A message on a queue, as Cloudflare hands it to the Worker's `queue()`. */
export interface QueuedMessage {
	id: string;
	timestamp: Date;
	body: unknown;
	attempts: number;
}

/** What `queue()` did with a batch: which messages it acknowledged and which it wants again. */
export interface QueueOutcome {
	outcome: string;
	ackAll: boolean;
	retryBatch: { retry: boolean; delaySeconds?: number };
	explicitAcks: string[];
	retryMessages: { msgId: string; delaySeconds?: number }[];
}

/** What tests do with the bucket raw mail goes to. */
interface TestBucket {
	list(options: { prefix: string }): Promise<{ objects: { key: string }[] }>;
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
	put(key: string, value: string | ArrayBuffer): Promise<unknown>;
	delete(key: string): Promise<void>;
}

/** The address Mail sends from in tests. */
export const EMAIL_FROM = { name: "Gateweave Mail", email: "mail@mail.test" };

/**
 * A caller that gives up: it passes a request to the last isolate through a service binding and aborts
 * after a moment, which cancels the request there as a client going away does in production. A client
 * hanging up on Miniflare does not.
 */
const IMPATIENT = `
export default {
	async fetch(request, env) {
		const target = new Request(new URL(request.url).searchParams.get("to"), request);
		try {
			return await env.TARGET.fetch(target, { signal: AbortSignal.timeout(300) });
		} catch {
			return new Response("Stopped waiting", { status: 504 });
		}
	},
};
`;

// The first question about OAuth resources, which Better Auth asks while it sets itself up, waits a
// second for D1. Later ones are asked at once.
const SLOW_AUTH_SETUP = `
import { env } from "cloudflare:workers";
const statements = Object.getPrototypeOf(env.DB.prepare("SELECT 1"));
let waited = false;
for (const name of ["all", "first", "raw", "run"]) {
	const ask = statements[name];
	statements[name] = async function (...args) {
		if (!waited && this.statement.includes("oauth_resource")) {
			waited = true;
			console.log("auth setup waits for D1");
			await scheduler.wait(1_000);
		}
		return ask.apply(this, args);
	};
}
export * from "./index.js";
export { default } from "./index.js";
`;

// Stands in for Cloudflare Email Service behind the EMAIL binding: `send` keeps each message,
// and a fetch lists them. A recipient's address can ask for a failure, as Email Service's would:
// "refuse-E_CODE@" is refused with that code; "busy-N@", "daily-N@" and "lost-N@" fail N times,
// busy, out of quota or with no code at all, then go.
const OUTBOX = `
import { WorkerEntrypoint } from "cloudflare:workers";
const sent = [];
const tries = new Map();
// https://developers.cloudflare.com/email-service/reference/headers/
const allowedHeaders = new Set([
	"in-reply-to", "references", "thread-index", "thread-topic",
	"list-unsubscribe", "list-unsubscribe-post", "list-id", "list-archive", "list-help",
	"list-owner", "list-post", "list-subscribe", "precedence", "auto-submitted",
	"content-language", "keywords", "comments", "importance", "priority", "sensitivity",
	"organization", "require-recipient-valid-since", "expires", "reply-by", "archived-at",
	"otp-token",
]);
function failure(address) {
	const local = address.slice(0, address.indexOf("@"));
	const refused = /^refuse-(E_[A-Z_]+)$/.exec(local);
	if (refused) return new Error(refused[1] + ": refused for the test");
	const failing = /^(busy|daily|lost)-(\\d+)$/.exec(local);
	if (!failing) return null;
	const count = (tries.get(address) ?? 0) + 1;
	tries.set(address, count);
	if (count > Number(failing[2])) return null;
	if (failing[1] === "lost") return new Error("The connection went away");
	return new Error((failing[1] === "busy" ? "E_RATE_LIMIT_EXCEEDED" : "E_DAILY_LIMIT_EXCEEDED") + ": try later");
}
// As Email Service does (measured 2026-11-09), a file whose content is a string goes as those
// characters, not as the Base64 they spell. What went is kept as Base64, to compare with requests.
function asSent(file) {
	const content = file.content;
	const bytes =
		typeof content === "string"
			? new TextEncoder().encode(content)
			: ArrayBuffer.isView(content)
				? new Uint8Array(content.buffer, content.byteOffset, content.byteLength)
				: new Uint8Array(content);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return { ...file, content: btoa(binary) };
}
export default class Outbox extends WorkerEntrypoint {
	async send(message) {
		for (const [name, value] of Object.entries(message.headers ?? {})) {
			const custom = name.length <= 100 && /^X-[A-Za-z0-9_-]+$/i.test(name);
			if (!allowedHeaders.has(name.toLowerCase()) && !custom) {
				throw new Error("E_HEADER_NOT_ALLOWED: header is not allowlisted");
			}
			if (new TextEncoder().encode(value).byteLength > 2048) {
				throw new Error("E_HEADER_NOT_ALLOWED: header value is too long");
			}
		}
		const recipients = [message.to, message.cc ?? []].flat();
		for (const address of recipients) {
			const error = failure(address);
			if (error) throw error;
		}
		const messageId = "<" + crypto.randomUUID() + "@outbox.test>";
		const attachments = message.attachments?.map(asSent);
		sent.push({ ...message, ...(attachments ? { attachments } : {}), messageId });
		return { messageId };
	}
	async fetch() {
		return Response.json(sent);
	}
}
`;

// Stands in for Gateweave Backup: a Worker with a service binding to the app's Backup entrypoint,
// as a deployment's backup Worker has. POST /<method> calls it with the body's array as arguments,
// and answers {result} or {error}.
const BACKUP = `
export default {
	async fetch(request, env) {
		const method = new URL(request.url).pathname.slice(1);
		try {
			return Response.json({ result: await env.MAIL[method](...(await request.json())) });
		} catch (error) {
			return Response.json({ error: String(error?.message ?? error) });
		}
	},
};
`;

// Only sender-check tests replace a bucket read. Other keys and all writes still use R2.
const SENDER_CHECK_MAILBOX = `
export * from "./index.js";
export { default } from "./index.js";
import { Mailbox as BuiltMailbox } from "./index.js";

export class Mailbox extends BuiltMailbox {
	constructor(ctx, env) {
		const bucket = env.RAW_MAIL;
		const raw = new Proxy(bucket, {
			get(target, name) {
				if (name === "get") return async (key, options) => {
					if (options?.range && key === "stalled-original") return new Promise(() => {});
					if (options?.range && key === "paused-original") {
						const response = await fetch("https://original.test/paused");
						return { body: response.body, size: Number(response.headers.get("content-length")) };
					}
					return bucket.get(key, options);
				};
				const value = target[name];
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		super(ctx, { ...env, RAW_MAIL: raw });
	}

	async fetch() {
		await this.ctx.storage.setAlarm(Date.now());
		return new Response();
	}
}
`;

// Stands in for the app's Audience objects with the first destroy failing, as an object or the
// network under it can. The second uses the real one.
const FAILING_AUDIENCE = `
export * from "./index.js";
export { default } from "./index.js";
import { Audience as BuiltAudience } from "./index.js";

let failed = false;
export class Audience extends BuiltAudience {
	async destroy() {
		if (this.ctx.id.name.startsWith("blocked-audience-") || !failed) {
			failed = true;
			throw new Error("destroy failed for the test");
		}
		await super.destroy();
	}
}
`;

/** Every module of the built Worker. Its migrations are imported as text. */
function builtModules(): V4ModuleDefinition[] {
	const modules: V4ModuleDefinition[] = [];
	for (const file of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
		const path = join(serverDir, file);
		if (file.endsWith(".js")) modules.push({ type: "ESModule", path });
		else if (file.endsWith(".sql")) modules.push({ type: "Text", path });
	}
	return modules;
}

/**
 * Runs the Worker's clock `scale` times as fast, so that a test waits out the app's own retry
 * delays (15 seconds before a send is tried again, 5 before a webhook) in a fraction of the time.
 * `Date` is read through this clock everywhere in the isolate, and every Durable Object's alarm is
 * set and read on it, so the code sees the same delays it would in production. Only the harness
 * changes: what the app waits is its own, untouched. Timers (`setTimeout`, a request's timeout)
 * keep real time, so leave this off where a test races one against a delay.
 */
const fastClock = (inner: string, scale: number) => `
export * from "./${inner}";
import * as built from "./${inner}";

// What the Worker's clock reads, for a test that compares a time the app wrote with now.
export default {
	...built.default,
	fetch(request, env, ctx) {
		if (new URL(request.url).pathname === "/__clock") return Response.json(Date.now());
		return built.default.fetch(request, env, ctx);
	},
};

const SCALE = ${scale};
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
// workerd's clock reads 0 while a module loads, so the clock starts from the first request.
let start = null;
const begin = () => (start ??= realNow());
const fast = (real) => begin() + (real - begin()) * SCALE;
const slow = (at) => Math.ceil(begin() + (at - begin()) / SCALE);
globalThis.Date = class extends RealDate {
	constructor(...args) {
		if (args.length === 0) super(fast(realNow()));
		else super(...args);
	}
	static now() {
		return fast(realNow());
	}
};

// workerd checks the state it is given, so the object is built with the real one and then reads
// its state through the clock.
function onClock(object, ctx) {
	const storage = new Proxy(ctx.storage, {
		get(target, name) {
			if (name === "setAlarm")
				return (at, options) => target.setAlarm(slow(at instanceof RealDate ? at.getTime() : at), options);
			if (name === "getAlarm")
				return async (options) => {
					const at = await target.getAlarm(options);
					return at === null ? null : fast(at);
				};
			const value = Reflect.get(target, name, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const state = new Proxy(ctx, {
		get(target, name) {
			if (name === "storage") return storage;
			const value = Reflect.get(target, name, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	Object.defineProperty(object, "ctx", { value: state, configurable: true, writable: true });
}

export class Mailbox extends built.Mailbox {
	constructor(ctx, env) {
		super(ctx, env);
		onClock(this, ctx);
	}
}
export class Webhooks extends built.Webhooks {
	constructor(ctx, env) {
		super(ctx, env);
		onClock(this, ctx);
	}
}
export class Audience extends built.Audience {
	constructor(ctx, env) {
		super(ctx, env);
		onClock(this, ctx);
	}
}
export class RateLimiter extends built.RateLimiter {
	constructor(ctx, env) {
		super(ctx, env);
		onClock(this, ctx);
	}
}
`;

/**
 * The built Worker in workerd, as deployed: D1 migrated and served at `origin` without a
 * network. Requests go in through `fetch`.
 *
 * Every outbound request fails, the way a deployed Worker's request to its own hostname does.
 * Mail needs no outside service for sign-in, so code that only works because local dev can
 * reach itself fails here instead of in production. Email is on, and lands in `emails()`.
 *
 * With `isolates` above 1, more copies of the Worker share the database and Durable Objects but
 * nothing in memory, as isolates in production do. `fetchIn` reaches a given one.
 *
 * Requests to a host in `hosts` reach its handler, as a provider elsewhere would be reached. The
 * other settings go in `settings`.
 *
 * With `keptIn`, D1, R2 and the Durable Objects are kept in that folder, so that a later start with
 * the same folder finds them, as a deployment's next version does. Pass `BETTER_AUTH_SECRET` in
 * `settings` for sessions to last across starts.
 */
export async function startMail(
	origin: string,
	{
		isolates = 1,
		hosts = {},
		withoutDatabase = false,
		withoutSecret = false,
		plainMail = false,
		settings = {},
		isolateSettings = [],
		keptIn,
		inspectMailboxes = false,
		senderCheckTests = false,
		audienceDestroyFails = false,
		slowAuthSetup = false,
		realPasswords = false,
		clockScale = 1,
		timeoutCapMs,
	}: {
		isolates?: number;
		hosts?: Record<string, (request: Request) => Response | Promise<Response>>;
		/** What a branch's Preview lacks. */
		withoutDatabase?: boolean;
		withoutSecret?: boolean;
		/** No `SECRETS_KEY`, so raw mail is kept as it comes, as before sealing. */
		plainMail?: boolean;
		settings?: Record<string, string>;
		/** Settings that only this copy has, as a deployment's old and new versions would differ. */
		isolateSettings?: Record<string, string>[];
		keptIn?: string;
		inspectMailboxes?: boolean;
		senderCheckTests?: boolean;
		/** Makes the first Audience destroy throw; later ones use the real object. */
		audienceDestroyFails?: boolean;
		/** Makes D1 slow to answer the first question Better Auth's setup asks, in each isolate. */
		slowAuthSetup?: boolean;
		/** Pays the production password cost. Tests use a low-cost scrypt in the harness otherwise. */
		realPasswords?: boolean;
		/** Runs the Worker's clock this many times as fast (see `fastClock`). */
		clockScale?: number;
		/** Caps long abort timeouts inside the tested Worker; production code is untouched. */
		timeoutCapMs?: number;
	} = {},
) {
	const config = JSON.parse(readFileSync(join(serverDir, "wrangler.json"), "utf8")) as BuiltConfig;
	const outbound: string[] = [];
	const logs: WorkerLog[] = [];
	const modules = builtModules();
	if (senderCheckTests)
		modules.unshift({
			type: "ESModule",
			path: join(serverDir, "sender-check-test.js"),
			contents: SENDER_CHECK_MAILBOX,
		});
	if (audienceDestroyFails)
		modules.unshift({
			type: "ESModule",
			path: join(serverDir, "audience-destroy-test.js"),
			contents: FAILING_AUDIENCE,
		});
	if (slowAuthSetup)
		modules.unshift({
			type: "ESModule",
			path: join(serverDir, "slow-auth-setup-test.js"),
			contents: SLOW_AUTH_SETUP,
		});
	if (!realPasswords) {
		// Better Auth's scrypt is deliberately costly. Hundreds of tests sign someone up only as
		// setup, so the harness keeps the same algorithm and hash shape with much smaller test
		// parameters. Production code is untouched; password-tries passes `realPasswords`.
		let patched = false;
		for (const module of modules) {
			if (patched) break;
			if (module.type !== "ESModule") continue;
			const source =
				typeof module.contents === "string" ? module.contents : readFileSync(module.path, "utf8");
			const replaced = source.replace(
				/N:\s*16384,(\s*)r:\s*16,(\s*)p:\s*1,(\s*)dkLen:\s*64/,
				"N: 2,$1r: 1,$2p: 1,$3dkLen: 64",
			);
			if (replaced !== source) {
				module.contents = replaced;
				patched = true;
			}
		}
		if (!patched) throw new Error("Missing the password cost to reduce");
	}
	const entryPath = join(serverDir, "index.js");
	const entry = modules.find((module) => module.path === entryPath);
	if (timeoutCapMs && entry) {
		entry.contents = `const abortTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = ms => abortTimeout(Math.min(ms, ${timeoutCapMs}));
${typeof entry.contents === "string" ? entry.contents : readFileSync(entry.path, "utf8")}`;
	}
	if (clockScale !== 1) {
		// Wrap the outermost module, not necessarily the built entry: sender-check and other test
		// wrappers are modules of their own, and wrapping around them must not bypass them.
		const outermost = modules[0];
		if (!outermost) throw new Error("Missing Worker entry");
		modules.unshift({
			type: "ESModule",
			path: join(serverDir, "fast-clock-test.js"),
			contents: fastClock(relative(serverDir, outermost.path), clockScale),
		});
	}
	const secret = randomBytes(32).toString("base64url");
	// Raw mail is sealed, as a deployment with this setting seals it. `settings` may name another.
	const secretsKey = randomBytes(32).toString("base64");
	const names = Array.from({ length: isolates }, (_, i) => (i === 0 ? "mail" : `mail-${i + 1}`));
	// The empty database is migrated once in the worker tests' global setup. Copying that
	// database state keeps every test file from paying the same 43 migrations again; an
	// explicit `keptIn` still starts exactly where its earlier start left off.
	let temporaryResources: string | undefined;
	let resources = keptIn;
	if (!resources && existsSync(resourceTemplate)) {
		temporaryResources = mkdtempSync(join(tmpdir(), "mail-resources-"));
		cpSync(join(resourceTemplate, "d1"), join(temporaryResources, "d1"), { recursive: true });
		resources = temporaryResources;
	}
	// Miniflare 5 still takes its documented v4 options through this converter.
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			unsafeTriggerHandlers: true,
			unsafeInspectDurableObjects: inspectMailboxes,
			...(resources ? { resourcePersistencePath: resources } : {}),
			// Keep what the Worker logs for `logs`, and still show it as Miniflare would.
			handleStructuredLogs: (log) => {
				logs.push(log);
				console.error(`[worker ${log.level}] ${log.message}`);
			},
			workers: [
				...names.map((name, index) => ({
					name,
					// Requests go to the first copy unless their host is another copy's route.
					routes: index === 0 ? [] : [`${name}.test/*`],
					modules,
					modulesRoot: serverDir,
					compatibilityDate: config.compatibility_date,
					compatibilityFlags: config.compatibility_flags,
					bindings: {
						...(withoutSecret ? {} : { BETTER_AUTH_SECRET: secret }),
						...(plainMail ? {} : { SECRETS_KEY: secretsKey }),
						BETTER_AUTH_URL: origin,
						EMAIL_FROM: `${EMAIL_FROM.name} <${EMAIL_FROM.email}>`,
						...settings,
						...isolateSettings[index],
					},
					serviceBindings: { EMAIL: "outbox" },
					d1Databases: { [withoutDatabase ? "UNBOUND_DB" : "DB"]: "mail-test" },
					r2Buckets: { RAW_MAIL: "mail-test" },
					// Every copy uses the first one's Durable Objects.
					durableObjects: {
						RATE_LIMITER: { className: "RateLimiter", useSQLite: true, scriptName: names[0] },
						MAILBOX: { className: "Mailbox", useSQLite: true, scriptName: names[0] },
						WEBHOOKS: { className: "Webhooks", useSQLite: true, scriptName: names[0] },
						AUDIENCE: { className: "Audience", useSQLite: true, scriptName: names[0] },
					},
					outboundService: (request: Request) => {
						outbound.push(request.url);
						const host = new URL(request.url).host;
						const handler = hosts[host];
						if (handler) return handler(request);
						return new Response("Outbound requests are blocked in this test", { status: 502 });
					},
				})),
				{
					name: "impatient",
					modules: true,
					script: IMPATIENT,
					routes: ["impatient.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TARGET: names[names.length - 1] as string },
				},
				{
					name: "backup",
					modules: true,
					script: BACKUP,
					routes: ["backup.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { MAIL: { name: names[0] as string, entrypoint: "Backup" } },
				},
				{
					name: "outbox",
					modules: true,
					script: OUTBOX,
					routes: ["outbox.test/*"],
					compatibilityDate: config.compatibility_date,
				},
			],
		}),
	);

	const db = await mf.getD1Database(withoutDatabase ? "UNBOUND_DB" : "DB");
	// Miniflare's types for the bucket don't come through, so this names the part tests use.
	const bucket = (await mf.getR2Bucket("RAW_MAIL")) as unknown as TestBucket;
	const migrations = join(app, "migrations");
	// A database kept from an earlier start is migrated already.
	if (temporaryResources) {
		// The template was migrated in the global setup. Its copy stands for a database migrated at
		// this start, or health checks would age that migration by the whole test run.
		const now = Date.now();
		await db
			.prepare("UPDATE job_run SET started_at = ?, finished_at = ? WHERE name = 'daily'")
			.bind(now, now)
			.run();
	}
	const migrated = await db
		.prepare("SELECT 1 AS yes FROM sqlite_master WHERE type = 'table' AND name = 'user'")
		.first();
	const statements = (migrated ? [] : readdirSync(migrations))
		.filter((name) => name.endsWith(".sql"))
		.sort()
		.flatMap((file) =>
			readFileSync(join(migrations, file), "utf8")
				.split("--> statement-breakpoint")
				.map((statement) => statement.trim())
				.filter(Boolean),
		);
	// SQLite keeps the order inside a batch. The chunks keep one batch small; before them,
	// every migration file was a round trip of its own.
	for (let at = 0; at < statements.length; at += 50) {
		await db.batch(statements.slice(at, at + 50).map((statement) => db.prepare(statement)));
	}

	/** A `fetch` that reaches one copy of the Worker directly. Redirects are returned. */
	async function fetchIn(
		isolate: number,
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> {
		const name = names[isolate];
		if (!name) throw new Error(`There are only ${names.length} isolates`);
		const request = new Request(input, init);
		const url = new URL(request.url);
		if (isolate > 0) url.host = `${name}.test`;
		// A test's request arrives as a page's fetch would, as before Miniflare 5.20261210: since
		// then it forwards Sec-Fetch-Mode as sent, where undici used to add "cors" on the way. A
		// test that plays a navigation sets its own.
		const headers = new Headers(request.headers);
		if (!headers.has("sec-fetch-mode")) headers.set("sec-fetch-mode", "cors");
		const response = await mf.dispatchFetch(url, {
			method: request.method,
			headers: [...headers],
			body: request.body ? await request.arrayBuffer() : undefined,
			redirect: "manual",
		});
		const answered = new Headers();
		for (const [name, value] of response.headers) {
			if (name !== "set-cookie") answered.append(name, value);
		}
		for (const cookie of response.headers.getSetCookie()) answered.append("set-cookie", cookie);
		const empty = response.status === 204 || response.status === 304;
		return new Response(empty ? null : await response.arrayBuffer(), {
			status: response.status,
			headers: answered,
		});
	}

	return {
		/** A `fetch` that reaches the Worker directly. Redirects are returned, not followed. */
		fetch: (input: string | URL | Request, init?: RequestInit) => fetchIn(0, input, init),
		fetchIn,
		/**
		 * Sends a request whose body arrives as `body` hands it over, so that the Worker has begun
		 * on it before the last of it is there, as with a large upload over a slow line.
		 */
		async fetchStreamed(url: string, init: RequestInit, body: ReadableStream<Uint8Array>) {
			const response = await mf.dispatchFetch(url, {
				method: init.method,
				headers: [...new Headers(init.headers)],
				// The stream is the web's, which Miniflare's own request type doesn't name.
				body: body as unknown as string,
				duplex: "half",
				redirect: "manual",
			});
			return new Response(await response.arrayBuffer(), { status: response.status });
		},
		/** Sends a request to the last isolate from a caller that stops waiting after a moment. */
		fetchAndStopWaiting: (url: string, init: RequestInit) =>
			mf.dispatchFetch(`http://impatient.test/?to=${encodeURIComponent(url)}`, {
				method: init.method,
				headers: [...new Headers(init.headers)],
				body: init.body as string,
			}),
		/**
		 * Opens a WebSocket to the Worker. Its status is 101 and `socket` is open, accepted, when
		 * the Worker took the upgrade.
		 */
		async connect(url: string, headers: Record<string, string>) {
			const response = await mf.dispatchFetch(url, {
				headers: { ...headers, Upgrade: "websocket" },
			});
			const socket = response.webSocket;
			socket?.accept();
			return { status: response.status, socket };
		},
		/** URLs the Worker tried to fetch from outside. */
		outbound,
		/** Everything the Worker has logged so far, oldest first. */
		logs,
		/** Every email sent so far, oldest first. Email goes out after the response. */
		async emails(): Promise<SentEmail[]> {
			const response = await mf.dispatchFetch("http://outbox.test/");
			return (await response.json()) as SentEmail[];
		},
		/** The D1 database, for setting up state the app has no endpoint for. */
		db,
		/** What the Worker's clock reads now: real time, unless `clockScale` runs it faster. */
		async now(): Promise<number> {
			if (clockScale === 1) return Date.now();
			const response = await mf.dispatchFetch(`${origin}/__clock`);
			return (await response.json()) as number;
		},
		/** The bucket raw mail goes to, to see what is kept. */
		bucket,
		webhooksStorage: (name: string) =>
			mf.unsafeGetDurableObjectStorage("mail", "Webhooks", { name }),
		async triggerMailboxAlarm(name: string) {
			// Miniflare types this proxy as a Request. It forwards to the namespace in workerd.
			const namespace = (await mf.getDurableObjectNamespace("MAILBOX")) as unknown as {
				idFromName(name: string): unknown;
				get(id: unknown): { fetch(url: string): Promise<Response> };
			};
			await namespace.get(namespace.idFromName(name)).fetch("https://mailbox.test/alarm");
		},
		mailboxStorage: (name: string) => mf.unsafeGetDurableObjectStorage("mail", "Mailbox", { name }),
		audienceStorage: (name: string) =>
			mf.unsafeGetDurableObjectStorage("mail", "Audience", { name }),
		/** The Worker's `BETTER_AUTH_SECRET`, to check what it signs. */
		secret,
		/** Runs the Worker's Cron Trigger once, as Cloudflare would, in one copy of the Worker. */
		async runScheduled(isolate = 0) {
			const name = names[isolate];
			if (!name) throw new Error(`There are only ${names.length} isolates`);
			// Miniflare's Fetcher type leaves out the scheduled() workerd adds to every Worker stub.
			const worker = (await mf.getWorker(name)) as unknown as {
				scheduled(event: { cron: string; scheduledTime: Date }): Promise<unknown>;
			};
			await worker.scheduled({ cron: "29 3 * * *", scheduledTime: new Date() });
		},
		/** Hands a batch to the Worker's `queue()` handler, as Cloudflare Queues would. */
		async runQueue(queue: string, messages: QueuedMessage[]): Promise<QueueOutcome> {
			// As with scheduled(), Miniflare's Fetcher type leaves out what workerd adds.
			const worker = (await mf.getWorker(names[0])) as unknown as {
				queue(queue: string, messages: QueuedMessage[]): Promise<QueueOutcome>;
			};
			return worker.queue(queue, messages);
		},
		/**
		 * Delivers a message to the Worker's `email()` handler, as Cloudflare Email Routing would,
		 * and says whether the handler refused it, and why.
		 */
		async deliver(from: string, to: string, raw: string, isolate = 0) {
			const name = names[isolate];
			if (!name) throw new Error(`There are only ${names.length} isolates`);
			const host = isolate > 0 ? `${name}.test` : "localhost";
			const response = await mf.dispatchFetch(
				`http://${host}/cdn-cgi/local/email?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
				{ method: "POST", body: raw },
			);
			return { status: response.status, text: await response.text() };
		},
		/**
		 * Calls the app's Backup entrypoint as Gateweave Backup's Worker would, through its service
		 * binding: what the method returned, or the message of what it threw.
		 */
		async backup<T>(method: "objects" | "read", ...args: unknown[]) {
			const response = await mf.dispatchFetch(`http://backup.test/${method}`, {
				method: "POST",
				body: JSON.stringify(args),
			});
			return (await response.json()) as { result?: T; error?: string };
		},
		dispose: async () => {
			await mf.dispose();
			if (temporaryResources) {
				try {
					rmSync(temporaryResources, { recursive: true, force: true, maxRetries: 5 });
				} catch {
					// workerd may still hold a file on Windows; the system's temporary folder is cleared anyway.
				}
			}
		},
	};
}
