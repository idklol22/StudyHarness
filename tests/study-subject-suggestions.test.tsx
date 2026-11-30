/** Suggested topics now live as quiet inline ghosts in the sidebar tree, not as a card on the page. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { groupChats, type ChatLike } from "../components/study/group-chats.ts";
import { SubjectPanelView, subjectRows } from "../components/study/subject-panel.tsx";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";

function fixture(): { lib: Library; subjectId: string } {
	let lib = emptyLibrary();
	const s = createSubject(lib, "Bio"); lib = s.library;
	const topic = createTopic(lib, s.subject.id, "Cells"); lib = topic.library;
	lib = {
		...lib,
		materials: [{ id: "m1", sha256: "x", fileName: "bio.pdf", pageCount: 4, bytes: 1, scope: { subjectId: s.subject.id }, addedAt: "2026-01-01" }],
		suggestions: [{ id: "g1", materialId: "m1", createdAt: "2026-01-01", topics: [{ name: "Cell division", pages: { from: 1, to: 4 }, summary: "mitosis", ideas: [{ name: "Mitosis", summary: "" }] }] }],
	};
	return { lib, subjectId: s.subject.id };
}

describe("suggested topics on the subject page", () => {
	it("the sidebar panel shows the proposed topic as an inline ghost, not a card", () => {
		const { lib, subjectId } = fixture();
		const rows = subjectRows(lib, groupChats<ChatLike>(lib, []));
		const html = renderToStaticMarkup(
			<SubjectPanelView
				rows={rows}
				library={lib}
				expanded={new Set([subjectId])}
				pathname={`/subjects/${subjectId}`}
				adding=""
				onToggle={() => {}}
				onAddSubject={() => {}}
				onAddTopic={() => {}}
				onNewChat={() => {}}
				onCancelAdd={() => {}}
				onCreateSubject={() => {}}
				onCreateTopic={() => {}}
				onChanged={() => {}}
			/>,
		);
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		assert.equal(doc.querySelector('[data-testid="suggestions-card"]'), null);
		assert.equal(doc.querySelectorAll('[data-testid="ghost-row"]').length, 1);
		assert.equal(doc.querySelector('[data-testid="suggestions-pill"]')?.textContent, "1 suggestion");
		assert.match(html, /Cell division/);
		assert.equal(doc.querySelector('[data-testid="ghost-row"]')?.getAttribute("title"), "mitosis");
	});

	it("the subject page no longer renders the SuggestionsCard", () => {
		const src = readFileSync(new URL("../components/study/subject-page.tsx", import.meta.url), "utf8");
		assert.doesNotMatch(src, /<SuggestionsCard/);
		assert.doesNotMatch(src, /from "\.\/suggestions-card"/);
	});
});
