import { Link, useRouterState } from "@tanstack/react-router";
import {
	ArrowLeftRight,
	ChevronDown,
	FileText,
	Inbox,
	LogOut,
	Menu,
	Scale,
	Settings,
	Shield,
	UserPlus,
	UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { MemberAvatar } from "#/components/members/member-avatar";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { AwaitingBadge } from "#/components/workspace/awaiting-badge";
import { authClient } from "#/lib/auth-client";
import { dropAllKeptDrafts } from "#/lib/kept-draft";
import { legalEntries } from "#/lib/legal";
import { type Inbox as InboxEntry, UNREAD_SHOWN } from "#/lib/mailbox";
import { clearPendingInvitations } from "#/lib/pending-invitation";
import { loadAfresh } from "#/lib/session-end";
import { firstCharacter } from "#/lib/slug";
import { toastError } from "#/lib/toast-error";
import { cn } from "#/lib/utils";
import { isAdminRole, useMyRole, useWorkspace } from "./context";

export function AppShell({ children, inboxes }: { children: ReactNode; inboxes: InboxEntry[] }) {
	const { name } = useWorkspace();
	const [menuOpen, setMenuOpen] = useState(false);
	const menuRef = useRef<HTMLElement>(null);
	const openButtonRef = useRef<HTMLButtonElement>(null);
	const contentRef = useRef<HTMLElement>(null);
	const pathname = useRouterState({ select: (state) => state.location.pathname });

	// On small screens the sidebar is an overlay; close it once the user has gone somewhere.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on navigation by design.
	useEffect(() => setMenuOpen(false), [pathname]);

	// As a dialog would: the open menu takes the focus, Escape closes it, and closing gives the
	// focus back to the button, rather than leaving it on a link that is now out of sight.
	useEffect(() => {
		if (!menuOpen) return;
		const menu = menuRef.current;
		// The menu's visibility is still turning on when this runs, and a hidden element takes no
		// focus: it is tried again each frame until it lands, for about half a second at most.
		let frame = 0;
		let tries = 0;
		const focusFirst = () => {
			menu?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
			if (!menu?.contains(document.activeElement) && tries++ < 30) {
				frame = requestAnimationFrame(focusFirst);
			}
		};
		frame = requestAnimationFrame(focusFirst);
		const openButton = openButtonRef.current;
		const onKeyDown = (event: KeyboardEvent) => {
			// A menu or a dialog opened from it closes first, and says so.
			if (event.key === "Escape" && !event.defaultPrevented) setMenuOpen(false);
		};
		document.addEventListener("keydown", onKeyDown);
		// Wide enough for the sidebar to stand beside the page, it is no overlay to close.
		const wide = window.matchMedia("(min-width: 48rem)");
		const onWide = (event: MediaQueryListEvent) => event.matches && setMenuOpen(false);
		wide.addEventListener("change", onWide);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("keydown", onKeyDown);
			wide.removeEventListener("change", onWide);
			if (menu?.contains(document.activeElement) || document.activeElement === document.body) {
				openButton?.focus();
			}
		};
	}, [menuOpen]);

	return (
		<div className="flex h-dvh overflow-hidden">
			{/* Shown once it has the focus. On a phone the closed menu is out of the way already. */}
			<button
				type="button"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:bg-background focus:px-3 focus:py-2 focus:text-sm max-md:hidden"
				onClick={() => contentRef.current?.focus()}
			>
				Skip to content
			</button>
			{menuOpen && (
				<button
					type="button"
					aria-label="Close menu"
					className="fixed inset-0 z-30 bg-black/40 md:hidden"
					onClick={() => setMenuOpen(false)}
				/>
			)}
			<aside
				id="workspace-menu"
				ref={menuRef}
				onFocus={() => {
					// A menu in here that was still closing gives the focus to its button after this one has
					// closed, while that is sliding out of sight, where the focus would be lost.
					if (!menuOpen && openButtonRef.current?.offsetParent) openButtonRef.current.focus();
				}}
				className={cn(
					"fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r bg-background transition-[translate,visibility] md:static md:w-60 md:translate-x-0",
					// Out of sight it is also out of reach of the keyboard and a screen reader.
					menuOpen ? "translate-x-0" : "-translate-x-full max-md:invisible",
				)}
			>
				<Sidebar inboxes={inboxes} />
			</aside>
			{/* Behind the open menu, the page is out of reach, as behind a dialog. */}
			<div className="flex min-w-0 flex-1 flex-col" inert={menuOpen || undefined}>
				<div className="flex h-12 shrink-0 items-center gap-2 border-b px-2 md:hidden">
					<Button
						ref={openButtonRef}
						variant="ghost"
						size="icon"
						aria-label="Open menu"
						aria-expanded={menuOpen}
						aria-controls="workspace-menu"
						onClick={() => setMenuOpen(true)}
					>
						<Menu />
					</Button>
					<span className="truncate text-sm font-medium">{name}</span>
				</div>
				<main
					ref={contentRef}
					id="content"
					tabIndex={-1}
					className="min-h-0 flex-1 overflow-y-auto outline-none"
				>
					{children}
				</main>
			</div>
		</div>
	);
}

const navLink =
	"flex h-8 items-center gap-2 rounded-md px-2 text-sm text-foreground/80 hover:bg-accent hover:text-foreground";
const activeNavLink = "bg-accent font-medium text-foreground";

function Sidebar({ inboxes }: { inboxes: InboxEntry[] }) {
	const { slug, user } = useWorkspace();

	return (
		<>
			<div className="p-2">
				<WorkspaceMenu />
			</div>
			<nav aria-label="Workspace" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2">
				{inboxes.length > 0 ? (
					<ul aria-label="Mailboxes" className="space-y-0.5">
						{inboxes.map((inbox) => (
							<li key={inbox.id}>
								<Link
									to="/$workspace/mailboxes/$mailbox"
									params={{ workspace: slug, mailbox: inbox.id }}
									className={navLink}
									activeProps={{ className: activeNavLink }}
								>
									<Inbox className="size-4 shrink-0" />
									<span className={cn("min-w-0 flex-1 truncate", inbox.unread && "font-semibold")}>
										{inbox.name}
									</span>
									{inbox.unread ? (
										<span className="shrink-0 text-xs tabular-nums">
											<span className="sr-only">, unread: </span>
											{inbox.unread > UNREAD_SHOWN ? `${UNREAD_SHOWN}+` : inbox.unread}
										</span>
									) : null}
									<AwaitingBadge count={inbox.awaiting} />
								</Link>
							</li>
						))}
					</ul>
				) : (
					<Link
						to="/$workspace"
						params={{ workspace: slug }}
						activeOptions={{ exact: true }}
						className={navLink}
						activeProps={{ className: activeNavLink }}
					>
						<Inbox className="size-4" />
						Mail
					</Link>
				)}
				<Link
					to="/$workspace/settings"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<Settings className="size-4" />
					Settings
				</Link>
			</nav>
			<div className="flex items-center gap-2 border-t p-3">
				<MemberAvatar member={user} className="size-6" />
				<p className="min-w-0 flex-1 truncate text-sm">{user.name}</p>
			</div>
		</>
	);
}

const LEGAL_ICONS = { notice: Scale, privacy: Shield, terms: FileText };

function WorkspaceMenu() {
	const { name, slug, legal } = useWorkspace();
	const legalPages = legalEntries(legal);
	const admin = isAdminRole(useMyRole());
	async function signOut() {
		// A sign-out that failed leaves the session open: say so, and clear nothing.
		const result = await authClient.signOut();
		if (result.error) {
			toastError("Could not sign out", { description: result.error.message });
			return;
		}
		// Workspace copies and invitation handoffs are per person; leave neither on a shared browser.
		clearPendingInvitations();
		dropAllKeptDrafts();
		// A full load: the pages this person opened are not kept for whoever signs in next.
		loadAfresh("/login");
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-accent"
				>
					<span className="flex size-5 items-center justify-center rounded bg-primary text-[11px] text-primary-foreground">
						{firstCharacter(name).toUpperCase()}
					</span>
					<span className="truncate">{name}</span>
					<ChevronDown className="ml-auto size-4 text-muted-foreground" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-56">
				<DropdownMenuLabel className="truncate text-xs text-muted-foreground">
					{name}
				</DropdownMenuLabel>
				{admin && (
					<DropdownMenuItem asChild>
						<Link
							to="/$workspace/settings/members"
							params={{ workspace: slug }}
							search={{ invite: true }}
						>
							<UserPlus />
							Invite people
						</Link>
					</DropdownMenuItem>
				)}
				<DropdownMenuItem asChild>
					<Link to="/$workspace/settings" params={{ workspace: slug }}>
						<Settings />
						Settings
					</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link to="/">
						<ArrowLeftRight />
						Switch workspace
					</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link to="/settings/account">
						<UserRound />
						Your account
					</Link>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				{legalPages.map(({ kind, label, href }) => {
					const Icon = LEGAL_ICONS[kind];
					return (
						<DropdownMenuItem key={kind} asChild>
							<a href={href} target="_blank" rel="noreferrer">
								<Icon />
								{label}
							</a>
						</DropdownMenuItem>
					);
				})}
				{legalPages.length > 0 && <DropdownMenuSeparator />}
				<DropdownMenuItem onSelect={() => void signOut()}>
					<LogOut />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
