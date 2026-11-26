/**
 * T88 — the subject page's left column. Static render of the PURE layout
 * component (classic-JSX shim as in app-rail.test.tsx; no router, no browser).
 * What's pinned here is the geometry that keeps both Pick up rows painted:
 * a 280px floor on the map, a shrink-0 progress wrapper after it in the DOM,
 * and the unchanged 440px / gap-3 / max-lg column rules.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubjectPageLeftColumn } from "../components/study/subject-page-layout.tsx";

function render() {
	const html = renderToStaticMarkup(
		<SubjectPageLeftColumn
			map={<div data-testid="map-child" />}
			progress={<><div data-testid="pick-file" /><div data-testid="pick-chat" /></>}
		/>,
	);
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	return { html, doc, column: doc.querySelector('[data-testid="subject-left-column"]')! };
}

const cls = (el: Element) => el.getAttribute("class") ?? "";

describe("T88 subject page left column", () => {
	it("gives the map a 280px floor instead of min-h-0", () => {
		const { doc } = render();
		const map = doc.querySelector('[data-testid="subject-map-card"]')!;
		assert.match(cls(map), /min-h-\[280px\]/);
		assert.match(cls(map), /flex-1/);
		assert.match(cls(map), /overflow-hidden/);
		assert.doesNotMatch(cls(map), /min-h-0/);
		assert.match(cls(map), /max-lg:h-\[320px\]/, "narrow screens keep the fixed map height");
		assert.match(cls(map), /max-lg:flex-none/);
		assert.ok(doc.querySelector('[data-testid="subject-map-card"] [data-testid="map-child"]'), "the map is painted inside the card");
	});

	it("keeps both pick-up rows after the map, with a non-clipping progress wrapper", () => {
		const { html, doc } = render();
		const map = doc.querySelector('[data-testid="subject-map-card"]')!;
		const progress = doc.querySelector('[data-testid="subject-progress-card"]')!;
		assert.match(cls(progress), /shrink-0/);
		assert.doesNotMatch(cls(progress), /overflow-hidden/);
		assert.ok(
			html.indexOf('data-testid="subject-map-card"') < html.indexOf('data-testid="subject-progress-card"'),
			"the progress wrapper follows the map in DOM order",
		);
		assert.ok(doc.querySelector('[data-testid="pick-file"]'), "the file row is in the markup");
		assert.ok(doc.querySelector('[data-testid="pick-chat"]'), "the chat row is in the markup");
	});

	it("keeps the 440px column, its 12px gap and the full-width narrow variant", () => {
		const { column } = render();
		assert.match(cls(column), /w-\[440px\]/);
		assert.match(cls(column), /gap-3/);
		assert.match(cls(column), /max-lg:w-full/);
	});

	it("wires the layout into subject-page.tsx without the old inline wrapper", () => {
		const source = readFileSync(new URL("../components/study/subject-page.tsx", import.meta.url), "utf8");
		assert.match(source, /import \{ SubjectPageLeftColumn \} from "\.\/subject-page-layout";/);
		assert.match(source, /<SubjectPageLeftColumn\s/);
		assert.match(source, /map=\{/);
		assert.match(source, /progress=\{<SubjectProgressCard totals=\{totals\} pick=\{pick\} \/>\}/);
		assert.doesNotMatch(source, /w-\[440px\] min-w-0 shrink-0/);
		assert.match(source, /overflow-y-auto/, "the page still scrolls instead of clipping");
	});
});
