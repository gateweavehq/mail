import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { Directory, DirectoryDomain } from "#/lib/directory";
import type { Route } from "#/routes/$workspace/settings.domains";

const { getDirectory, hydration } = vi.hoisted(() => ({
	getDirectory: vi.fn(),
	hydration: { finished: false },
}));

vi.mock("#/lib/directory", async (importOriginal) => ({
	...(await importOriginal<typeof import("#/lib/directory")>()),
	getDirectory,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const router = await importOriginal<typeof import("@tanstack/react-router")>();
	return { ...router, useHydrated: () => router.useHydrated() || hydration.finished };
});

const time = Date.UTC(2026, 11, 4, 1, 30);
const domain: DirectoryDomain = {
	id: "email-service",
	name: "example.com",
	verifiedAt: time,
	proof: null,
	sendsWith: "cloudflare",
	receivesWith: "cloudflare",
	eventsAt: time,
	sendAttemptState: "succeeded",
	sendAttemptAt: time,
	sendAttemptError: null,
};
const directory: Directory = {
	domains: [
		domain,
		{
			...domain,
			id: "resend",
			name: "resend.example.com",
			sendsWith: "resend",
			receivesWith: "resend",
			sendAttemptState: null,
			sendAttemptAt: null,
		},
	],
	mailboxes: [],
	resendReceiving: { ready: true, receivedAt: time, trouble: "store_failed", troubleAt: time },
	keptDeliveryEvents: 0,
};

type DomainsData = typeof Route.types.loaderData;

async function loadPage(snapshot?: DomainsData) {
	const { Route } = await import("#/routes/$workspace/settings.domains");
	const { WorkspaceProvider } = await import("#/components/workspace/context");
	const root = createRootRoute();
	const path = "/$workspace/settings/domains";
	Object.assign(Route.options, { path, getParentRoute: () => root });
	if (snapshot !== undefined) Route.options.loader = async () => snapshot;
	const router = createRouter({
		routeTree: root.addChildren([Route]),
		history: createMemoryHistory({ initialEntries: ["/test/settings/domains"] }),
	});
	await router.load();
	const Page = Route.options.component;
	if (!Page) throw new Error("Missing Domains page");
	return {
		render: () =>
			renderToStaticMarkup(
				<RouterContextProvider router={router}>
					<WorkspaceProvider
						workspace={{
							id: "workspace",
							slug: "test",
							name: "Test workspace",
							role: "owner",
							userId: "owner",
							user: { id: "owner", name: "Owner", email: "owner@example.com", image: null },
							legal: undefined,
						}}
					>
						<Page />
					</WorkspaceProvider>
				</RouterContextProvider>,
			),
		data: router.state.matches.find((match) => match.routeId === path)?.loaderData,
	};
}

const nativeIntl = Intl;

function useRuntime(locale: string, timeZone: string) {
	// dates.ts constructs its formatters when each runtime imports it.
	vi.resetModules();
	vi.stubGlobal(
		"Intl",
		Object.create(nativeIntl, {
			DateTimeFormat: {
				value: new Proxy(nativeIntl.DateTimeFormat, {
					construct(Target, [locales, options]) {
						return new Target(locales ?? locale, { timeZone, ...options });
					},
				}),
			},
			RelativeTimeFormat: {
				value: new Proxy(nativeIntl.RelativeTimeFormat, {
					construct(Target, [locales, options]) {
						return new Target(locales ?? locale, options);
					},
				}),
			},
		}),
	);
}

afterEach(() => {
	hydration.finished = false;
	getDirectory.mockReset();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function expectRelativeLabels(html: string, when: string) {
	expect(html).toContain(`Email Service accepted this domain&#x27;s last send ${when}.`);
	expect(html).toContain(`Email Service&#x27;s delivery events last came ${when}.`);
	expect(html).toContain(`Resend&#x27;s delivery events last came ${when}.`);
}

function expectAbsoluteLabels(html: string, when: string) {
	expect(html).toContain(`Resend tries again for about a day. (${when})`);
	expect(html).toContain(`Mail last came through it ${when}.`);
}

it.each([
	["America/Los_Angeles", "Dec 3, 2026, 5:30 PM"],
	["Asia/Tokyo", "Dec 4, 2026, 10:30 AM"],
])(
	"keeps the initial Domains timestamps stable for a French browser in %s",
	async (zone, local) => {
		useRuntime("en-US", "UTC");
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(time + 59_999);
		getDirectory.mockResolvedValue(directory);
		const server = await loadPage();
		expect(getDirectory).toHaveBeenCalledWith({ data: "test" });
		const snapshot: DomainsData = JSON.parse(JSON.stringify(server.data));
		const initial = server.render();
		expectRelativeLabels(initial, "just now");
		expectAbsoluteLabels(initial, "Fri, Dec 4, 1:30 AM UTC");

		useRuntime("fr-FR", zone);
		vi.setSystemTime(time + 60_000);
		const browser = await loadPage(snapshot);
		const firstBrowserRender = browser.render();
		expectRelativeLabels(firstBrowserRender, "just now");
		expectAbsoluteLabels(firstBrowserRender, "Fri, Dec 4, 1:30 AM UTC");

		hydration.finished = true;
		const hydrated = browser.render();
		expectRelativeLabels(hydrated, "1 minute ago");
		expectAbsoluteLabels(hydrated, local);
	},
	// The first import of the page takes seconds on a busy machine.
	20_000,
);
