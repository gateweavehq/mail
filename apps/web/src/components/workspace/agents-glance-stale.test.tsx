import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MISSED_LOOKS, StaleFigures } from "./agents-glance";

it("says the figures may be out of date once the looks keep failing, and not before (WEB-366)", () => {
	expect(renderToStaticMarkup(<StaleFigures missed={MISSED_LOOKS - 1} />)).toBe("");
	const html = renderToStaticMarkup(<StaleFigures missed={MISSED_LOOKS} />);
	expect(html).toContain("These figures may be out of date. Reload the page for the latest.");
	expect(html).toContain("Reload");
});
