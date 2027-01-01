import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AwaitingBadge } from "./awaiting-badge";

describe("the sidebar's count of mail waiting for approval", () => {
	it("says how many wait, also to a screen reader", () => {
		const html = renderToStaticMarkup(<AwaitingBadge count={3} />);
		expect(html).toContain(", waiting for approval: ");
		expect(html).toContain(">3<");
		expect(html).toContain('title="3 messages wait for approval"');
	});

	it("caps what it shows, as the unread count does", () => {
		expect(renderToStaticMarkup(<AwaitingBadge count={250} />)).toContain("99+");
	});

	it("shows nothing when none wait or the count is unknown", () => {
		expect(renderToStaticMarkup(<AwaitingBadge count={0} />)).toBe("");
		expect(renderToStaticMarkup(<AwaitingBadge count={null} />)).toBe("");
	});
});
