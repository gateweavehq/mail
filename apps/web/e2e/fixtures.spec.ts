import { expect, mismatches, newBrowserContext, refused, test } from "./fixtures";

test("what goes wrong in a second browser is seen too", async ({ browser }) => {
	const context = await newBrowserContext(browser);
	const page = await context.newPage();
	await page.setContent(`<script>
		console.error("Refused by the Content Security Policy");
		setTimeout(() => { throw new Error("Minified React error #418; visit") });
	</script>`);
	await expect.poll(() => [refused.length, mismatches.length]).toEqual([1, 1]);
	await context.close();
	// They were made here, so they do not count against this test.
	refused.length = 0;
	mismatches.length = 0;
});
