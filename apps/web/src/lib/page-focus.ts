import type { AnyRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

// A page that changes without a full load says nothing to a screen reader, and what was pressed is
// often gone with the old one. The heading of the new page then takes the focus: it is read out,
// and Tab goes on from there.

/** Gives a heading the focus, without scrolling to it. Says whether it took it. */
export function focusHeading(heading: HTMLElement | null | undefined): boolean {
	if (!heading) return false;
	if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
	heading.focus({ preventScroll: true });
	return document.activeElement === heading;
}

const headings = () => [...document.querySelectorAll<HTMLElement>("main h1")];

/** The heading that says what is new: a page within another, as in Settings, may have only an h2. */
const newHeading = (before: Map<HTMLElement, string | null>) =>
	headings().findLast((heading) => before.get(heading) !== heading.textContent) ??
	document.querySelector<HTMLElement>("main h2") ??
	headings().at(-1);

/** Moves the focus to each page the reader goes to. The first one, a full load, is the browser's. */
export function focusEachPage(router: AnyRouter): void {
	if (typeof document === "undefined") return;
	let before = new Map<HTMLElement, string | null>();
	let pressed: Element | null = null;
	let frame = 0;
	router.subscribe("onBeforeLoad", () => {
		before = new Map(headings().map((heading) => [heading, heading.textContent]));
		pressed = document.activeElement;
	});
	router.subscribe("onRendered", ({ fromLocation, pathChanged, hrefChanged }) => {
		if (!fromLocation || !hrefChanged) return;
		const active = document.activeElement;
		const lost = !active || active === document.body;
		// A search or another page of the same list keeps the focus where it is, if it is anywhere.
		if (!pathChanged && !lost) return;
		// A field the new page put the focus in itself.
		if (!lost && active !== pressed && active.closest("main")) return;
		cancelAnimationFrame(frame);
		// The phone's menu may still be closing, and the page behind it takes no focus until then.
		let tries = 0;
		const move = () => {
			// An open dialog keeps the focus, and gives it back itself.
			if (document.querySelector('[role="dialog"]')) return;
			if (!focusHeading(newHeading(before)) && tries++ < 30) frame = requestAnimationFrame(move);
		};
		move();
	});
}

/** The heading last shown, and where: a step may be drawn anew rather than changed in place. */
let shown: { path: string; title: string } | null = null;

/**
 * For the heading of a page that goes from one step to the next at one address: it takes the focus
 * when its words change and what was pressed went with the step before.
 */
export function useStepHeading(title: string) {
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		const before = shown;
		shown = { path: window.location.pathname, title };
		if (before?.path !== shown.path || before.title === title) return;
		const active = document.activeElement;
		if (!active || active === document.body) focusHeading(heading.current);
	}, [title]);
	return heading;
}
