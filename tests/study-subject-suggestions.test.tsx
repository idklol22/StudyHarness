/** Suggested topics must be visible on the subject page, not only on a topic page's FilesTable. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SuggestionsCard } from "../components/study/suggestions-card.tsx";
import type { Library } from "../src/core/index.ts";

const lib = {
	version: 1,
	subjects: [{ id: "s1", name: "Bio", createdAt: "2026-01-01", context: "" }],
	topics: [],
	materials: [{ id: "m1", sha256: "x", fileName: "bio.pdf", pageCount: 4, bytes: 1, scope: { subjectId: "s1" }, addedAt: "2026-01-01" }],
	suggestions: [{ id: "g1", materialId: "m1", createdAt: "2026-01-01", topics: [{ name: "Cell division", pages: { from: 1, to: 4 }, summary: "mitosis", ideas: [{ name: "Mitosis", summary: "" }] }] }],
} as unknown as Library;

describe("suggested topics on the subject page", () => {
	it("SuggestionsCard shows the proposed topic for the subject", () => {
		const html = renderToStaticMarkup(<SuggestionsCard library={lib} subjectId="s1" act={async () => {}} />);
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		assert.ok(doc.querySelector('[data-testid="suggestions-card"]'));
		assert.equal(doc.querySelectorAll('[data-testid="suggestion"]').length, 1);
		assert.match(html, /Cell division/);
	});

	it("the subject page renders the card on the Files tab", () => {
		const src = readFileSync(new URL("../components/study/subject-page.tsx", import.meta.url), "utf8");
		assert.match(src, /<SuggestionsCard library=\{library\} subjectId=\{subjectId\}/);
	});
});
