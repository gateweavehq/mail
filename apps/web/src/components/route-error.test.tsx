import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));

const { RouteError } = await import("./route-error");
const render = (error: Error) =>
	renderToStaticMarkup(<RouteError error={error} reset={() => {}} info={{ componentStack: "" }} />);

it("asks for a reload, not a retry, when the page's code went away in a release", () => {
	const html = render(new TypeError("Importing a module script failed."));
	expect(html).toContain("Reload the page");
	expect(html).not.toContain("Try again");
});

it("keeps Try again for any other failure", () => {
	const html = render(new Error("Mailbox not found"));
	expect(html).toContain("Try again");
	expect(html).toContain("Mailbox not found");
});
