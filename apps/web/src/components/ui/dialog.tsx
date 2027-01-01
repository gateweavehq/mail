// Adapted from shadcn/ui (https://ui.shadcn.com): MIT License, Copyright (c) 2023 shadcn.
// The license's full text is in THIRD_PARTY_NOTICES.md at the root of this repository.
import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "#/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
	React.ComponentRef<typeof DialogPrimitive.Overlay>,
	React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
	<DialogPrimitive.Overlay
		ref={ref}
		className={cn(
			"fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
			className,
		)}
		{...props}
	/>
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/**
 * A dialog's box, centred in the window. It is never taller than the window, less a margin, and
 * scrolls within itself past that: centred and taller, its title and its buttons would be out of
 * reach on a short window, with nothing to scroll. Menus and popovers inside it open in their own
 * portal, so the scrolling box does not clip them.
 */
export const DIALOG_CONTENT_CLASS =
	"fixed left-[50%] top-[50%] z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-lg";

/** What had the focus when a dialog opened, and the section of the page it is in. */
interface Opener {
	element: Element | null;
	section: Element | null;
}

const openerAt = (element: Element | null): Opener => ({
	element,
	section: element?.closest("section") ?? null,
});

/** Whether the focus can go back there: the page itself has it only when nothing else does. */
const isThere = ({ element }: Opener) =>
	element instanceof HTMLElement && element !== document.body && element.isConnected;

/**
 * Inside an open dialog, notes what opened it. Chosen in a menu, a dialog opens while the menu is
 * closing: what had the focus is the menu's item, which goes, or nothing. The menu then gives the
 * focus to its own button, and the dialog takes it back at once, so that button is the opener.
 */
function NoteOpener({ opener }: { opener: React.RefObject<Opener | null> }) {
	// While rendering: a field with `autoFocus` has the focus before any effect or event.
	const [first] = React.useState(() => openerAt(document.activeElement));
	React.useEffect(() => {
		opener.current = first;
		const note = (to: EventTarget | null) => {
			if (opener.current && isThere(opener.current)) return;
			if (to instanceof Element && !to.closest('[role="dialog"]')) opener.current = openerAt(to);
		};
		const onFocusIn = (event: FocusEvent) => note(event.target);
		// Taken back while it is leaving, the focus never arrives: where it was going is said here.
		const onFocusOut = (event: FocusEvent) => note(event.relatedTarget);
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("focusout", onFocusOut);
		return () => {
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("focusout", onFocusOut);
		};
	}, [first, opener]);
	return null;
}

/**
 * Where the focus goes when a dialog closes. Radix gives it back only to a `DialogTrigger`, and the
 * dialogs here are opened by state, so it would fall to the top of the page. It goes back to what
 * opened the dialog; when that is gone, as after a row was deleted, or takes no focus, to the
 * heading of its section, and without one to the page's.
 */
function returnFocus(opener: Opener | null): void {
	// A page that moved it itself, such as to a search field after a row was removed, keeps it there.
	if (!document.activeElement || document.activeElement === document.body) {
		if (opener && isThere(opener)) (opener.element as HTMLElement).focus();
		if (!opener || document.activeElement !== opener.element) focusHeading(opener);
	}
	const now = openerAt(document.activeElement);
	// In another dialog that is still open, that dialog gives the focus back when it closes.
	if (isThere(now) && !now.element?.closest('[role="dialog"], [role="alertdialog"]')) {
		followIfItGoes(now);
	}
}

/**
 * A list is often read again only once its dialog has closed, so the row with the button goes a
 * moment after the focus went back to it. Watched until the focus goes elsewhere, or for a while.
 * A menu that was still closing gives the focus to its button after the dialog did: then that
 * button is watched.
 */
function followIfItGoes(first: Opener): void {
	let opener = first;
	// Kept, as the wait can outlive the page: a test's page is gone once its file ends.
	const page = document;
	const stop = () => {
		observer.disconnect();
		clearTimeout(timer);
		page.removeEventListener("focusin", onFocusIn);
	};
	const onFocusIn = ({ target }: FocusEvent) => {
		if (target === opener.element) return;
		if (target instanceof Element && target.matches('[aria-haspopup="menu"]')) {
			opener = openerAt(target);
		} else stop();
	};
	const observer = new MutationObserver(() => {
		if (opener.element?.isConnected) return;
		stop();
		if (!document.activeElement || document.activeElement === document.body) focusHeading(opener);
	});
	const timer = setTimeout(stop, 10_000);
	page.addEventListener("focusin", onFocusIn);
	observer.observe(page.body, { childList: true, subtree: true });
}

function focusHeading(opener: Opener | null): void {
	const heading =
		(opener?.section?.isConnected && opener.section.querySelector<HTMLElement>("h1, h2, h3")) ||
		document.querySelector<HTMLElement>("main h1") ||
		document.querySelector<HTMLElement>("h1");
	if (!heading) return;
	if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
	// Without scrolling: whoever deleted the last row of a long list keeps their place on the page.
	heading.focus({ preventScroll: true });
}

const DialogContent = React.forwardRef<
	React.ComponentRef<typeof DialogPrimitive.Content>,
	React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, onCloseAutoFocus, ...props }, ref) => {
	const opener = React.useRef<Opener | null>(null);
	return (
		<DialogPortal>
			<DialogOverlay />
			<DialogPrimitive.Content
				ref={ref}
				className={cn(DIALOG_CONTENT_CLASS, className)}
				onCloseAutoFocus={(event) => {
					onCloseAutoFocus?.(event);
					// A dialog that places the focus itself has said so.
					if (event.defaultPrevented) return;
					event.preventDefault();
					returnFocus(opener.current);
				}}
				{...props}
			>
				<NoteOpener opener={opener} />
				{children}
				<DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground">
					<X className="h-4 w-4" />
					<span className="sr-only">Close</span>
				</DialogPrimitive.Close>
			</DialogPrimitive.Content>
		</DialogPortal>
	);
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
	return (
		<div
			className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)}
			{...props}
		/>
	);
}

function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
	return (
		<div
			className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)}
			{...props}
		/>
	);
}

const DialogTitle = React.forwardRef<
	React.ComponentRef<typeof DialogPrimitive.Title>,
	React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
	<DialogPrimitive.Title
		ref={ref}
		className={cn("text-lg font-semibold leading-none tracking-tight", className)}
		{...props}
	/>
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
	React.ComponentRef<typeof DialogPrimitive.Description>,
	React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
	<DialogPrimitive.Description
		ref={ref}
		className={cn("text-sm text-muted-foreground", className)}
		{...props}
	/>
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogOverlay,
	DialogPortal,
	DialogTitle,
	DialogTrigger,
};
