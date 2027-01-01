import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const legal = vi.hoisted(() => ({ links: undefined as { notice?: string } | undefined }));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate: vi.fn() }),
	useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
		select({ matches: [{ loaderData: legal.links }] }),
}));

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

it("names whoever runs this server, where the deployment has a legal notice", () => {
	legal.links = { notice: "https://legal.test/notice" };
	const html = render(new Error("Mailbox not found"));
	legal.links = undefined;
	expect(html).toContain('href="https://legal.test/notice"');
	expect(html).toContain("Reach whoever runs this server");
	expect(render(new Error("Mailbox not found"))).not.toContain("Reach whoever");
});

it("says where to turn after a reset link that may not arrive", async () => {
	const { ResetSent } = await import("./reset-sent");
	const html = renderToStaticMarkup(
		<ResetSent
			sentTo="ada@example.org"
			legal={{ notice: "https://legal.test/notice" }}
			back={null}
		/>,
	);
	expect(html).toContain("Nothing arrived?");
	expect(html).toContain('href="https://legal.test/notice"');
});

it("says who turns on sending for a domain, with the way to them, in a sent message's notice", async () => {
	const { said } = await import("./mail/sent-status");
	const status = { state: "refused", code: "E_SENDER_NOT_VERIFIED", detail: null } as never;
	expect(said(status, String, true)).toContain("Whoever runs this server turns on Email Sending");
	expect(said(status, String)).toContain("An admin can turn on Email Sending");
});
