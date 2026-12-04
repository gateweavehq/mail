import { ExportError, MAX_SOURCE_RESPONSE_BYTES } from "./source.mjs";

const sourcePath = /^\/api\/v1\/mailboxes(?:\/|$)/;

const fail = (code) => {
	throw new ExportError(code);
};
export function sourceOrigin(raw) {
	let url;
	try {
		url = new URL(raw);
	} catch {
		fail("ORIGIN_INVALID");
	}
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.pathname !== "/" ||
		url.search ||
		url.hash ||
		url.origin !== raw.replace(/\/$/, "")
	)
		fail("ORIGIN_INVALID");
	return url.origin;
}

export function cdpEndpoint(raw) {
	let url;
	try {
		url = new URL(raw);
	} catch {
		fail("CDP_INVALID");
	}
	if (
		url.protocol !== "http:" ||
		!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
		!url.port ||
		url.pathname !== "/" ||
		url.search ||
		url.hash ||
		url.username ||
		url.password
	)
		fail("CDP_INVALID");
	return url;
}

function safeWebSocket(raw, endpoint) {
	let url;
	try {
		url = new URL(raw);
	} catch {
		fail("CDP_INVALID");
	}
	if (
		url.protocol !== "ws:" ||
		url.hostname !== endpoint.hostname ||
		url.port !== endpoint.port ||
		!url.pathname.startsWith("/devtools/page/") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		fail("CDP_INVALID");
	return url.href;
}

// Evaluated inside the operator's existing source tab, with no imported browser state.
export async function fetchPage(origin, path, mode, maxBytes) {
	const insideMailboxApi = /^\/api\/v1\/mailboxes(?:\/|$)/;
	if (location.origin !== origin) return { ok: false };
	const target = new URL(path, origin);
	if (target.origin !== origin || target.hash || !insideMailboxApi.test(target.pathname))
		return { ok: false };
	try {
		const response = await fetch(target.href, {
			method: "GET",
			credentials: "same-origin",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.timeout(20000),
		});
		if (response.status !== 200 || new URL(response.url).origin !== origin) return { ok: false };
		if (mode === "json" && !response.headers.get("content-type")?.includes("application/json"))
			return { ok: false };
		if (
			mode === "bytes" &&
			(response.headers.has("content-range") ||
				!/^attachment(?:;|$)/i.test(response.headers.get("content-disposition")?.trim() ?? ""))
		)
			return { ok: false };
		const reader = response.body?.getReader();
		if (!reader) return { ok: false };
		const chunks = [];
		let length = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			length += value.length;
			if (length > maxBytes) {
				await reader.cancel();
				return { ok: false };
			}
			let binary = "";
			for (let start = 0; start < value.length; start += 8192) {
				binary += String.fromCharCode(...value.subarray(start, start + 8192));
			}
			chunks.push(btoa(binary));
		}
		return { ok: true, chunks };
	} catch {
		return { ok: false };
	}
}

export async function browserSession(originInput, endpointInput) {
	const origin = sourceOrigin(originInput);
	const endpoint = cdpEndpoint(endpointInput);
	let tabs;
	try {
		const response = await fetch(new URL("/json/list", endpoint), {
			signal: AbortSignal.timeout(5000),
			redirect: "error",
		});
		if (!response.ok) fail("CDP_UNAVAILABLE");
		tabs = await response.json();
	} catch {
		fail("CDP_UNAVAILABLE");
	}
	if (!Array.isArray(tabs)) fail("CDP_INVALID");
	const matches = tabs.filter((tab) => {
		try {
			return tab.type === "page" && new URL(tab.url).origin === origin;
		} catch {
			return false;
		}
	});
	if (matches.length !== 1) fail("TAB_AMBIGUOUS");
	const wsUrl = safeWebSocket(matches[0].webSocketDebuggerUrl, endpoint);
	const socket = new WebSocket(wsUrl);
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new ExportError("CDP_UNAVAILABLE")), 5000);
		socket.addEventListener(
			"open",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
		socket.addEventListener(
			"error",
			() => {
				clearTimeout(timer);
				reject(new ExportError("CDP_UNAVAILABLE"));
			},
			{ once: true },
		);
	});
	let sequence = 0;
	const evaluate = (expression) =>
		new Promise((resolve, reject) => {
			const id = ++sequence;
			const timer = setTimeout(() => {
				socket.removeEventListener("message", onMessage);
				reject(new ExportError("SOURCE_TIMEOUT"));
			}, 30000);
			function onMessage(event) {
				let value;
				try {
					value = JSON.parse(event.data);
				} catch {
					return;
				}
				if (value.id !== id) return;
				clearTimeout(timer);
				socket.removeEventListener("message", onMessage);
				if (value.error || value.result?.exceptionDetails || !value.result?.result?.value)
					reject(new ExportError("SOURCE_READ_FAILED"));
				else resolve(value.result.result.value);
			}
			socket.addEventListener("message", onMessage);
			socket.send(
				JSON.stringify({
					id,
					method: "Runtime.evaluate",
					params: { expression, awaitPromise: true, returnByValue: true },
				}),
			);
		});
	return {
		evaluate,
		close() {
			socket.close();
		},
	};
}

export async function browserRead(originInput, endpointInput) {
	const origin = sourceOrigin(originInput);
	const session = await browserSession(origin, endpointInput);
	return {
		async read(path, mode) {
			if (!sourcePath.test(path.split("?")[0]) || !["json", "bytes"].includes(mode))
				fail("PATH_INVALID");
			const args = [origin, path, mode, MAX_SOURCE_RESPONSE_BYTES].map((value) =>
				JSON.stringify(value),
			);
			const expression = `(${fetchPage.toString()})(${args.join(",")})`;
			const result = await session.evaluate(expression);
			if (!result.ok || !Array.isArray(result.chunks)) fail("SOURCE_READ_FAILED");
			const bytes = Buffer.concat(result.chunks.map((chunk) => Buffer.from(chunk, "base64")));
			if (bytes.length > MAX_SOURCE_RESPONSE_BYTES) fail("SIZE_LIMIT");
			if (mode === "bytes") return bytes;
			try {
				return JSON.parse(bytes.toString("utf8"));
			} catch {
				fail("SOURCE_READ_FAILED");
			}
		},
		close() {
			session.close();
		},
	};
}
