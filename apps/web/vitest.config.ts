import { defineConfig } from "vitest/config";
import MailSequencer from "./test/sequencer.js";

export default defineConfig({
	test: {
		sequence: { sequencer: MailSequencer },
		// Worker tests spend much of their time waiting for workerd alarms and faked remote
		// services, so the CPU count alone leaves most of the suite's parallelism unused.
		maxWorkers: 12,
		projects: [
			{
				// The app's pure logic, in Node. The Cloudflare and TanStack Start plugins from
				// vite.config.ts are deliberately left out.
				resolve: { tsconfigPaths: true },
				test: { name: "unit", include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"] },
			},
			{
				// The built Worker in workerd (see test/mail-worker.ts). Building takes a while.
				test: {
					name: "worker",
					include: ["test/**/*.test.ts"],
					globalSetup: ["./test/global-setup.ts"],
					testTimeout: 30_000,
					hookTimeout: 60_000,
				},
			},
		],
	},
});
