import { expect, it } from "vitest";
import { startMail } from "./mail-worker";

const origin = "https://mail.test";
const session = `${origin}/api/auth/get-session`;

it("answers after a request that was cancelled while Better Auth set itself up", async () => {
	const mail = await startMail(origin, { slowAuthSetup: true });
	try {
		const first = await mail.fetchAndStopWaiting(session, { method: "GET" });
		expect(first.status).toBe(504);
		// It was the setup's own question to D1 that the cancelled request was waiting for.
		expect(mail.logs.map(({ message }) => message)).toContain("auth setup waits for D1");

		for (const _ of [1, 2]) {
			const next = await mail.fetch(session);
			expect(next.status).toBe(200);
			expect(await next.json()).toBeNull();
		}
	} finally {
		await mail.dispose();
	}
});
