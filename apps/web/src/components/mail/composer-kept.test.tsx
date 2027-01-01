import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftKey, dropAllKeptDrafts, readKeptDraft } from "#/lib/kept-draft";
import { Composer } from "./composer";

function memory() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key),
		key: (index: number) => [...values.keys()][index] ?? null,
		get length() {
			return values.size;
		},
	};
}

const open = () =>
	renderToStaticMarkup(
		<Composer
			workspace="acme"
			mailbox="box_1"
			senders={["team@acme.example"]}
			draft={{ to: [], cc: [], subject: "", text: "", from: "team@acme.example" }}
			onSent={() => {}}
			onCancel={() => {}}
		/>,
	);

afterEach(() => vi.unstubAllGlobals());

describe("a message being written when the page is loaded again", () => {
	it("comes back with what was typed and names the files to add again", () => {
		const store = memory();
		store.setItem(
			draftKey("acme", "box_1", null),
			JSON.stringify({
				draftId: "draft-1",
				from: "team@acme.example",
				to: "ada@example.com",
				cc: "",
				subject: "Quarterly figures",
				text: "The numbers are attached.",
				files: ["figures.pdf"],
				locked: false,
			}),
		);
		vi.stubGlobal("sessionStorage", store);
		const html = open();
		expect(html).toContain("ada@example.com");
		expect(html).toContain("Quarterly figures");
		expect(html).toContain("The numbers are attached.");
		expect(html).toContain("these files were not kept: figures.pdf");
	});

	it("that may have gone stays unchangeable, under the same draft id, until Send again says", () => {
		const store = memory();
		const key = draftKey("acme", "box_1", null);
		store.setItem(
			key,
			JSON.stringify({
				draftId: "draft-2",
				from: "team@acme.example",
				to: "ada@example.com",
				cc: "",
				subject: "Hello",
				text: "Hi",
				files: [],
				locked: true,
			}),
		);
		vi.stubGlobal("sessionStorage", store);
		expect(open()).toContain("Press Send again to find out: it won&#x27;t go twice.");
		expect(readKeptDraft(key, store)?.draftId).toBe("draft-2");
	});

	it("is gone from the tab after sign-out", () => {
		const store = memory();
		store.setItem(draftKey("acme", "box_1", null), JSON.stringify({ draftId: "d", text: "x" }));
		store.setItem("other", "kept");
		dropAllKeptDrafts(store);
		expect(store.length).toBe(1);
		expect(store.getItem("other")).toBe("kept");
	});
});
