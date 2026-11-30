/** T185 part 3: retrieval under "Syllabus only", the instruction lines and the chat focus chip (linkedom, static render). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { FocusChip, spokenFocus } from "../components/study/focus-chip.tsx";
import { studyTools, type StudyToolPorts } from "../src/agent/tools/study.ts";
import { rankSections, buildIndexHeader, viewFromT135Index, type LibraryIndexView } from "../src/core/library-index.ts";
import { addMaterial, createSubject, emptyLibrary, type ChatPlacement } from "../src/core/study/model.ts";
import { studyInstructions } from "../src/core/study/doctrine.ts";
import { tagsOf } from "../src/core/study/material-role.ts";

function fixture() {
	let lib = emptyLibrary();
	const s = createSubject(lib, "Algo"); lib = s.library;
	const core = addMaterial(lib, { sha256: "a".repeat(64), fileName: "lectures.pdf", pageCount: 5, bytes: 1, scope: { subjectId: s.subject.id } }); lib = core.library;
	const ref = addMaterial(lib, { sha256: "b".repeat(64), fileName: "paper.pdf", pageCount: 5, bytes: 1, scope: { subjectId: s.subject.id }, tags: { role: "reference", sourceLabel: "Past year 2024", year: 2024, note: "last year's paper" } }); lib = ref.library;
	const sec = [{ heading: "Heaps", pages: { from: 1, to: 2 } }];
	const index: LibraryIndexView = { subjects: [{ id: s.subject.id, name: "Algo", files: [
		{ id: ref.material.id, subjectId: s.subject.id, title: "paper", pages: 5, summary: "heaps exam", outline: sec, ...tagsOf(ref.material) },
		{ id: core.material.id, subjectId: s.subject.id, title: "lectures", pages: 5, summary: "heaps lecture", outline: sec },
	] }] };
	return { lib, index, subjectId: s.subject.id };
}
const tool = (f: ReturnType<typeof fixture>, placement: ChatPlacement) => studyTools({
	library: () => f.lib, placement: () => placement, libraryIndex: () => f.index, findInLibrary: (q: string) => rankSections(f.index, q),
} as unknown as StudyToolPorts, "plain").find_in_library!;
const text = (r: { content?: Array<{ text?: string }> }) => r.content?.map((c) => c.text).join("") ?? "";

describe("find_in_library under a study focus", () => {
	it("Syllabus only drops reference hits; default cites them after core", async () => {
		const f = fixture();
		const syl = await tool(f, { subjectId: f.subjectId, startMode: "scratch", focus: { mode: "syllabus" } }).execute("1", { query: "heaps" });
		assert.doesNotMatch(text(syl as never), /paper/);
		assert.match(text(syl as never), /lectures/);
		const def = text(await tool(f, { subjectId: f.subjectId, startMode: "scratch" }).execute("2", { query: "heaps" }) as never);
		assert.ok(def.indexOf("lectures") < def.indexOf("paper"));
		assert.match(def, /paper \(Past year 2024\)/);
	});
	it("instructions and index entries carry focus, role and note", () => {
		const f = fixture();
		const p: ChatPlacement = { subjectId: f.subjectId, startMode: "scratch", focus: { mode: "syllabus" } };
		const out = studyInstructions({ library: f.lib, placement: p, kind: "teach", mode: "plain" });
		assert.match(out, /SYLLABUS ONLY/);
		assert.doesNotMatch(out, /paper\.pdf/);
		assert.match(buildIndexHeader(f.index, [], "heaps"), /paper \[Reference · Past year 2024\].*\(note: last year's paper\)/);
		assert.equal(viewFromT135Index({ subjects: [] } as never).subjects.length, 0);
	});
});

describe("chat focus chip", () => {
	const place: ChatPlacement = { subjectId: "s", startMode: "scratch", focus: { mode: "syllabus" } };
	it("shows the persisted focus and no spinner", () => {
		const { document } = parseHTML(`<body>${renderToStaticMarkup(<FocusChip chatId="c1" placement={place} />)}</body>`);
		const chip = document.querySelector("[data-testid=chat-focus-chip]")!;
		assert.equal(chip.textContent, "Syllabus only");
		assert.equal(chip.getAttribute("data-mode"), "syllabus");
		assert.equal(document.querySelector("[role=progressbar], .animate-spin"), null);
	});
	it("default placement reads as include-reference; messages parse to a one-line confirmation", () => {
		const { document } = parseHTML(`<body>${renderToStaticMarkup(<FocusChip chatId="c1" placement={{ subjectId: "s", startMode: "scratch" }} />)}</body>`);
		assert.equal(document.querySelector("[data-testid=chat-focus-chip]")!.textContent, "Include reference when useful");
		assert.match(spokenFocus("I have less time, just my syllabus")!.confirmation, /syllabus/);
		assert.equal(spokenFocus("what is a heap?"), null);
	});
});
