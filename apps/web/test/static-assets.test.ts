import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveConfig } from "vite";
import { describe, expect, it } from "vitest";

const clientDir = resolve(import.meta.dirname, "../dist/client");
const publicAssetsDir = resolve(import.meta.dirname, "../public/assets");

describe("immutable static assets", () => {
	it("scopes the long cache lifetime to content-fingerprinted build assets", () => {
		const headers = readFileSync(join(clientDir, "_headers"), "utf8");
		expect(headers).toBe("/assets/*\n  Cache-Control: public, max-age=31556952, immutable\n");

		const entries = readdirSync(join(clientDir, "assets"), { withFileTypes: true });
		// The immutable rule covers the whole assets directory, so every file in it has to be named by
		// its content. A nested or unversioned file would otherwise become stale after a deploy.
		expect(entries.length).toBeGreaterThan(0);
		expect(entries.every((entry) => entry.isFile())).toBe(true);
		const unfingerprinted = entries
			.map((entry) => entry.name)
			.filter((name) => !/-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(name));
		expect(unfingerprinted).toEqual([]);

		// The name check alone cannot tell a hash from an ordinary word ("site-manifest.json" passes it).
		// Vite only hashes what it bundles; anything under public/assets is copied as is, so nothing may
		// be placed there.
		const copiedVerbatim = existsSync(publicAssetsDir)
			? readdirSync(publicAssetsDir, { recursive: true })
			: [];
		expect(copiedVerbatim).toEqual([]);
	});

	it("keeps a content hash in every output name the client and worker builds can produce", async () => {
		// A file name alone cannot prove a hash ("inter-latin-wght-normal.woff2" looks like one), so
		// check the naming patterns: each must be left to Vite's hashed default or contain [hash].
		const webDir = resolve(import.meta.dirname, "..");
		const config = await resolveConfig({ root: webDir, logLevel: "silent" }, "build", "production");
		// Every environment counts: the Worker ("ssr") build also writes its assets into
		// dist/client/assets. Vite 8 reads rolldownOptions and keeps rollupOptions as an alias.
		const builds = [
			config.build,
			...Object.values(config.environments).map((environment) => environment.build),
		];
		const outputs = [
			...builds.flatMap((build) => [build.rollupOptions?.output, build.rolldownOptions?.output]),
			config.worker.rollupOptions?.output,
			config.worker.rolldownOptions?.output,
		].flatMap((output) => (Array.isArray(output) ? output : output ? [output] : []));
		const unhashed = outputs.flatMap((output) =>
			(["assetFileNames", "entryFileNames", "chunkFileNames"] as const)
				.filter((key) => {
					const pattern = output[key];
					return (
						pattern !== undefined && (typeof pattern !== "string" || !pattern.includes("[hash]"))
					);
				})
				.map((key) => `${key}: ${String(output[key])}`),
		);
		expect(unhashed).toEqual([]);
	});
});
