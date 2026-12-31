import { describe, expect, it } from "vitest";
import { goneMail } from "./gone-mail";

describe("what becomes of mail to an address that is gone", () => {
	it("is refused only where the domain can refuse it", () => {
		expect(goneMail(["cloudflare"])).toBe("is refused from then on");
		expect(goneMail(["resend"])).not.toContain("refused");
		expect(goneMail(["resend"])).toContain("the sender is not told");
		expect(goneMail(["cloudflare", "resend"])).toContain("refused from then on, or");
		expect(goneMail(["cloudflare", null])).toBe("no longer reaches this workspace");
	});
});
