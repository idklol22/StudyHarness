/** Packaged utility process regression: page renders died with "Path2D is not defined" / "createElement". */
import assert from "node:assert/strict";
import path from "node:path";
import { it } from "node:test";
import { pdfPageCount, renderPdfPages } from "../src/server/pdf-pages.ts";

const fixture = path.resolve("tests/fixtures/sample-3page.pdf");

it("installs canvas globals itself so renders do not depend on pdfjs's polyfill", async () => {
	const g = globalThis as Record<string, unknown>;
	delete g.Path2D; delete g.DOMMatrix;
	assert.equal(await pdfPageCount(fixture), 3);
	assert.equal(typeof g.Path2D, "function");
	assert.equal(typeof g.DOMMatrix, "function");
	const [page] = await renderPdfPages(fixture, { pages: [1], dpi: 60 });
	assert.equal(page?.mimeType, "image/jpeg");
});
