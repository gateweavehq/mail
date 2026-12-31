#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { browserRead, cdpEndpoint, sourceOrigin } from "./browser.mjs";
import { browserDestination, importArchive } from "./destination.mjs";
import {
	encryptArchive,
	MAX_ENVELOPE_BYTES,
	publishExclusive,
	verifyEnvelope,
} from "./envelope.mjs";
import { guidedExport } from "./guided.mjs";
import { verifyRouting } from "./routing.mjs";
import { ExportError, readSource, validateManifest } from "./source.mjs";

function options(args) {
	const result = new Map();
	for (let i = 0; i < args.length; i += 2) {
		if (
			!args[i]?.startsWith("--") ||
			!args[i + 1] ||
			args[i + 1].startsWith("--") ||
			result.has(args[i])
		)
			throw new ExportError("OPTIONS_INVALID");
		result.set(args[i], args[i + 1]);
	}
	return result;
}
function exactKeys(opts, required) {
	if (opts.size !== required.length || required.some((key) => !opts.has(key)))
		throw new ExportError("OPTIONS_INVALID");
}
async function readInput(path, maxBytes) {
	const chunks = [];
	let bytes = 0;
	for await (const chunk of createReadStream(path)) {
		bytes += chunk.length;
		if (bytes > maxBytes) throw new ExportError("SIZE_LIMIT");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function main() {
	const [command, ...args] = process.argv.slice(2);
	const opts = options(args);
	if (command === "verify-routing") {
		const keys = ["--before", "--after", "--plan"];
		exactKeys(opts, keys);
		const [before, after, plan] = await Promise.all(
			keys.map(async (key) => JSON.parse(await readInput(opts.get(key), 1024 * 1024))),
		);
		process.stdout.write(`${JSON.stringify(verifyRouting(before, after, plan))}\n`);
		return;
	}
	if (command === "verify") {
		exactKeys(opts, ["--input", "--private-key"]);
		const [envelope, privatePem] = await Promise.all([
			readInput(opts.get("--input"), MAX_ENVELOPE_BYTES),
			readInput(opts.get("--private-key"), 64 * 1024),
		]);
		const counts = verifyEnvelope(JSON.parse(envelope), privatePem);
		process.stdout.write(`${JSON.stringify({ state: "verified", ...counts })}\n`);
		return;
	}
	if (command === "plan-import" || command === "apply-import") {
		exactKeys(opts, ["--origin", "--cdp", "--input", "--private-key", "--target"]);
		const origin = sourceOrigin(opts.get("--origin"));
		cdpEndpoint(opts.get("--cdp"));
		const [envelope, privatePem, target] = await Promise.all([
			readInput(opts.get("--input"), MAX_ENVELOPE_BYTES),
			readInput(opts.get("--private-key"), 64 * 1024),
			readInput(opts.get("--target"), 1024 * 1024),
		]);
		const targetManifest = JSON.parse(target);
		const browser = await browserDestination(origin, opts.get("--cdp"), targetManifest);
		try {
			const result = await importArchive(
				browser.request,
				JSON.parse(envelope),
				privatePem,
				targetManifest,
				command === "apply-import",
			);
			process.stdout.write(`${JSON.stringify(result)}\n`);
		} finally {
			browser.close();
		}
		return;
	}
	if (command === "export" && !opts.has("--cdp")) {
		const known = ["--origin", "--manifest", "--public-key", "--output"];
		if ([...opts.keys()].some((key) => !known.includes(key)))
			throw new ExportError("OPTIONS_INVALID");
		await guidedExport(opts, readInput);
		return;
	}
	if (command !== "preflight" && command !== "export") throw new ExportError("OPTIONS_INVALID");
	const keys = ["--origin", "--manifest", "--cdp"];
	if (command === "export") keys.push("--public-key", "--output");
	exactKeys(opts, keys);
	const origin = sourceOrigin(opts.get("--origin"));
	cdpEndpoint(opts.get("--cdp"));
	const manifest = JSON.parse(await readInput(opts.get("--manifest"), 1024 * 1024));
	validateManifest(manifest);
	const pem = command === "export" ? await readInput(opts.get("--public-key"), 64 * 1024) : null;
	const browser = await browserRead(origin, opts.get("--cdp"));
	try {
		const { archive, counts } = await readSource(browser.read, manifest, {
			includeContents: command === "export",
		});
		if (command === "preflight") {
			const { mailboxes, folders, messages } = counts;
			process.stdout.write(
				`${JSON.stringify({ state: "authorized_source_matched", mailboxes, folders, messages })}\n`,
			);
			return;
		}
		await publishExclusive(opts.get("--output"), encryptArchive(archive, pem));
		process.stdout.write(`${JSON.stringify({ state: "encrypted_archive_created", ...counts })}\n`);
	} finally {
		browser.close();
	}
}
main().catch((error) => {
	const code = error instanceof ExportError ? error.code : "FAILED";
	process.stderr.write(`${JSON.stringify({ state: "failed", code, ...(error?.receipt ?? {}) })}\n`);
	process.exitCode = 1;
});
