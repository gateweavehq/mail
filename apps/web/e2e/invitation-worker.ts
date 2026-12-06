import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { startMail } from "../test/mail-worker";

const clientDir = resolve(import.meta.dirname, "../dist/client");
const types = new Map([
	[".css", "text/css"],
	[".js", "text/javascript"],
	[".png", "image/png"],
	[".svg", "image/svg+xml"],
	[".woff2", "font/woff2"],
]);

async function assets() {
	const files = new Map<string, { file: string; type: string }>();
	for (const directory of ["", "assets/"]) {
		for (const entry of await readdir(resolve(clientDir, directory), { withFileTypes: true })) {
			const type = types.get(extname(entry.name));
			if (!entry.isFile() || !type) continue;
			const path = directory + entry.name;
			files.set(`/${path}`, { file: resolve(clientDir, path), type });
		}
	}
	return files;
}

export interface InvitationWorker {
	mail: Awaited<ReturnType<typeof startMail>>;
	origin: string;
}

/** Gives a browser the built Worker and its client assets at one local origin. */
export async function withInvitationWorker(
	options: Parameters<typeof startMail>[1],
	use: (fixture: InvitationWorker) => Promise<void>,
) {
	const files = await assets();
	const server = createServer();
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing loopback listener");
		const origin = `http://127.0.0.1:${address.port}`;
		const mail = await startMail(origin, options);
		try {
			server.on("request", (request, response) => {
				void serve(request, response).catch(() => {
					if (response.headersSent) response.destroy();
					else response.writeHead(500).end();
				});
			});
			await use({ mail, origin });
		} finally {
			server.close();
			server.closeAllConnections();
			await mail.dispose();
		}

		async function serve(request: IncomingMessage, response: ServerResponse) {
			const url = new URL(request.url ?? "/", origin);
			if (url.origin !== origin) {
				response.writeHead(400).end();
				return;
			}
			const asset = files.get(url.pathname);
			const method = request.method ?? "GET";
			if (asset && (method === "GET" || method === "HEAD")) {
				const bytes = method === "HEAD" ? undefined : await readFile(asset.file);
				response.writeHead(200, { "content-type": asset.type }).end(bytes);
				return;
			}

			const headers = new Headers();
			for (const [name, values] of Object.entries(request.headersDistinct)) {
				for (const value of values ?? []) headers.append(name, value);
			}
			const result = await mail.fetch(url, {
				method,
				headers,
				body: method === "GET" || method === "HEAD" ? undefined : await buffer(request),
			});
			const outgoing = Object.fromEntries(result.headers);
			delete outgoing["set-cookie"];
			const bytes = Buffer.from(await result.arrayBuffer());
			for (const [name, value] of Object.entries(outgoing)) response.setHeader(name, value);
			const cookies = result.headers.getSetCookie();
			if (cookies.length) response.setHeader("set-cookie", cookies);
			response.writeHead(result.status).end(bytes);
		}
	} finally {
		if (server.listening) server.close();
	}
}
