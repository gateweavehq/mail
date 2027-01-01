import type { ComponentProps, ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

// What a new customer reads and can press on the first pages.

const here = { role: "owner", from: [] as string[], states: [] as [unknown, unknown][] };
const router = { invalidate: vi.fn() };
const pressed: Record<string, () => unknown> = {};

// A page's first state can be set by its start value: the confirmation sent, the form on sign-up.
vi.mock("react", async (original) => {
	const react = await original<typeof import("react")>();
	return {
		...react,
		useState: (initial: unknown) => {
			const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
			const other = here.states.find(([from]) => from === value);
			return react.useState(other ? other[1] : value);
		},
	};
});
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		...options,
		useParams: () => ({ mailbox: "m1" }),
		useSearch: () => ({}),
		useLoaderData: () => ({ name: "Support", from: here.from, threads: [], email: true }),
	}),
	Link: ({ children }: ComponentProps<"a">) => <a href="/link">{children}</a>,
	redirect: vi.fn(),
	useHydrated: () => true,
	useNavigate: () => vi.fn(),
	useRouter: () => router,
}));
vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ slug: "acme" }),
	useMyRole: () => here.role,
	isAdminRole: (role: string) => role !== "member",
}));
vi.mock("#/components/ui/button", () => ({
	Button: ({ children, onClick }: ComponentProps<"button">) => {
		pressed[String(children)] = onClick as unknown as () => unknown;
		return <button type="button">{children}</button>;
	},
}));
vi.mock("#/components/mail/composer", () => ({ Composer: () => null }));
vi.mock("#/lib/mailbox", () => ({ MAX_QUERY_SENT: 200 }));
vi.mock("#/lib/auth-client", () => ({ authClient: {}, inAuthorizationFlow: () => false }));
vi.mock("#/lib/session", () => ({}));

beforeEach(() => {
	Object.assign(here, { role: "owner", from: [], states: [] });
});

const page = (route: unknown) => {
	const Page = (route as { component: ComponentType }).component;
	return renderToStaticMarkup(<Page />);
};
const mailbox = async () =>
	page((await import("../routes/$workspace/mailboxes.$mailbox.index")).Route);

it("says a mailbox without an address can get no mail, and who adds one", async () => {
	expect(await mailbox()).toContain("no working address yet");
	expect(await mailbox()).toContain("Settings, Mailboxes");
	here.role = "member";
	expect(await mailbox()).toContain("An owner or admin can add one");
});

it("reads the list again at a press", async () => {
	here.from = ["hello@example.com"];
	const html = await mailbox();
	expect(html).toContain("No mail yet.");
	await pressed["Check for new mail"]?.();
	expect(router.invalidate).toHaveBeenCalledOnce();
});

it("keeps a button to send the confirmation again", async () => {
	here.states = [
		["idle", "sent"],
		[false, true],
	];
	const { VerifyEmailButton } = await import("./verify-email");
	const html = renderToStaticMarkup(<VerifyEmailButton email="a@example.com" />);
	expect(html).toContain("Sent.");
	expect(html).toContain("Send again");
});

it("says how long a new password is before it is sent", async () => {
	here.states = [["sign-in", "sign-up"]];
	expect(page((await import("../routes/login")).Route)).toContain("At least 8 characters");
});
