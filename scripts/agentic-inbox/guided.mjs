// `export` without --cdp: ask for what the export needs and read the source with the person's own
// Cloudflare Access sign-in token, so no DevTools port is opened.
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { lstat, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { sourceOrigin } from "./browser.mjs";
import { encryptArchive, publishExclusive } from "./envelope.mjs";
import { ExportError, MAX_SOURCE_RESPONSE_BYTES, readSource, validateManifest } from "./source.mjs";

const fail = (code) => {
	throw new ExportError(code);
};
const DEFAULT_OUTPUT = "./agentic-inbox-export.enc.json";
const sourcePath = /^\/api\/v1\/mailboxes(?:\/|$)/;

// Questions go to stderr, so that stdout stays the one result line. Nothing typed or pasted for a
// hidden question is written back.
function prompter(input = process.stdin, output = process.stderr) {
	let hidden = false;
	const echo = new Writable({
		write(chunk, encoding, done) {
			if (!hidden) output.write(chunk, encoding);
			done();
		},
	});
	const lines = createInterface({ input, output: echo, terminal: Boolean(input.isTTY) });
	const answers = lines[Symbol.asyncIterator]();
	lines.setPrompt("");
	return {
		say(text) {
			output.write(`${text}\n`);
		},
		async ask(question, { secret = false } = {}) {
			output.write(`${question}: `);
			hidden = secret;
			const { value, done } = await answers.next();
			hidden = false;
			if (secret || !input.isTTY || done) output.write("\n");
			if (done) fail("INPUT_ENDED");
			return value.trim();
		},
		close() {
			lines.close();
		},
	};
}

function accessToken(answer) {
	const token = answer.replace(/^CF_Authorization=/, "").replace(/;$/, "");
	if (token.length > 16 * 1024 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) fail("TOKEN_INVALID");
	return token;
}

// The same reads and the same checks on each answer as the browser path: GET only, this origin
// only, no redirect followed, so the token goes nowhere else.
function tokenRead(origin, token) {
	return async (path, mode) => {
		const target = new URL(path, origin);
		if (target.origin !== origin || target.hash || !sourcePath.test(target.pathname))
			fail("PATH_INVALID");
		const chunks = [];
		let length = 0;
		try {
			const response = await fetch(target.href, {
				method: "GET",
				headers: { "cf-access-token": token },
				redirect: "manual",
				signal: AbortSignal.timeout(20000),
			});
			if ([301, 302, 303, 307, 401, 403].includes(response.status)) fail("SIGN_IN_FAILED");
			const type = response.headers.get("content-type") ?? "";
			const disposition = response.headers.get("content-disposition")?.trim() ?? "";
			if (
				response.status !== 200 ||
				(mode === "json" && !type.includes("application/json")) ||
				(mode === "bytes" &&
					(response.headers.has("content-range") || !/^attachment(?:;|$)/i.test(disposition)))
			)
				fail("SOURCE_READ_FAILED");
			for await (const chunk of response.body) {
				length += chunk.length;
				if (length > MAX_SOURCE_RESPONSE_BYTES) fail("SIZE_LIMIT");
				chunks.push(chunk);
			}
			const bytes = Buffer.concat(chunks);
			return mode === "bytes" ? bytes : JSON.parse(bytes.toString("utf8"));
		} catch (error) {
			if (error instanceof ExportError) throw error;
			fail("SOURCE_READ_FAILED");
		}
	};
}

// Every mailbox the source lists, shown to the person, who confirms before any mail is read.
async function confirmedManifest(read, prompt) {
	const list = await read("/api/v1/mailboxes", "json");
	if (!Array.isArray(list)) fail("SOURCE_MISMATCH");
	const manifest = { mailboxes: list.map((row) => ({ id: row?.id, email: row?.email })) };
	validateManifest(manifest);
	prompt.say("\nThe old inbox has these mailboxes:");
	// Control characters from the source must not reach the terminal.
	for (const { email } of manifest.mailboxes) prompt.say(`  ${email.replace(/\p{Cc}/gu, "?")}`);
	const answer = await prompt.ask("Export all of them? Type y to continue");
	if (answer.toLowerCase() !== "y") fail("NOT_CONFIRMED");
	return manifest;
}

async function mustNotExist(path) {
	try {
		await lstat(path);
	} catch (error) {
		if (error?.code === "ENOENT") return;
		fail("OUTPUT_FAILED");
	}
	fail("OUTPUT_EXISTS");
}

export async function guidedExport(opts, readInput) {
	const prompt = prompter();
	try {
		const origin = sourceOrigin(
			opts.get("--origin") ??
				(
					await prompt.ask(
						"Address of your old inbox, as your browser shows it (https://mail.example.com)",
					)
				).replace(/\/$/, ""),
		);
		let manifest;
		if (opts.has("--manifest")) {
			manifest = JSON.parse(await readInput(opts.get("--manifest"), 1024 * 1024));
			validateManifest(manifest);
		}
		prompt.say(`
The export needs your sign-in token. Sign in to ${origin} in your usual browser, then either:
  - open the developer tools (F12), then Application (Firefox: Storage), then Cookies,
    and copy the value of CF_Authorization; or
  - with cloudflared installed, run in a second terminal:
      cloudflared access login ${origin}
      cloudflared access token -app=${origin}
The token opens your inbox until the sign-in ends. Give it to nobody.`);
		const read = tokenRead(
			origin,
			accessToken(await prompt.ask("Paste the token (it stays hidden)", { secret: true })),
		);
		manifest ??= await confirmedManifest(read, prompt);

		let publicPem = null;
		const publicPath =
			opts.get("--public-key") ??
			(await prompt.ask("Your RSA public key file (press Enter to make a new key pair)"));
		if (publicPath) {
			publicPem = await readInput(publicPath, 64 * 1024);
			try {
				createPublicKey(publicPem);
			} catch {
				fail("PUBLIC_KEY_INVALID");
			}
		}
		const output =
			opts.get("--output") ??
			((await prompt.ask(`Export file to write (press Enter for ${DEFAULT_OUTPUT})`)) ||
				DEFAULT_OUTPUT);
		const keyPath = publicPem ? null : `${output}.private-key.pem`;
		await mustNotExist(output);
		if (keyPath) await mustNotExist(keyPath);

		prompt.say("\nReading the old inbox. Nothing in it is changed.");
		const { archive, counts } = await readSource(read, manifest, { includeContents: true });
		let privatePem;
		if (keyPath) {
			({ publicKey: publicPem, privateKey: privatePem } = generateKeyPairSync("rsa", {
				modulusLength: 3072,
				publicKeyEncoding: { type: "spki", format: "pem" },
				privateKeyEncoding: { type: "pkcs8", format: "pem" },
			}));
		}
		const envelope = encryptArchive(archive, publicPem);
		if (keyPath) {
			try {
				await writeFile(keyPath, privatePem, { flag: "wx", mode: 0o600 });
			} catch {
				fail("OUTPUT_FAILED");
			}
		}
		try {
			await publishExclusive(output, envelope);
		} catch (error) {
			if (keyPath) await unlink(keyPath).catch(() => {});
			throw error;
		}
		prompt.say(`
Export file: ${output}
${keyPath ? `Private key: ${keyPath}\nWhoever has both files can read the mail. Store them apart.\n` : ""}In Gateweave Mail, open Settings, then Import mail, and choose the export file and the private key.`);
		process.stdout.write(`${JSON.stringify({ state: "encrypted_archive_created", ...counts })}\n`);
	} finally {
		prompt.close();
	}
}
