import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addMaterial, createSubject, emptyLibrary, type Library } from "../src/core/study/model.ts";
import { applyFocus, focusConfirmation, focusInstruction, nextFocus, parseFocus, readFocus } from "../src/core/study/chat-filter.ts";

describe("study focus intent parser", () => {
	const mode = (s: string) => parseFocus(s)?.mode;
	it("syllabus phrases", () => {
		for (const s of ["I have less time, just teach me what matters", "only what's relevant please", "only my syllabus", "just the main slides", "don't use past year papers", "Do not use previous year material", "ignore other universities' material"]) assert.equal(mode(s), "syllabus", s);
	});
	it("year narrows to that year", () => assert.deepEqual(parseFocus("only 2025 lectures"), { mode: "syllabus", year: 2025 }));
	it("include and everything", () => {
		assert.equal(mode("include past papers for practice"), "include-reference");
		assert.equal(mode("use everything I've uploaded"), "everything");
	});
	it("unrelated messages change nothing", () => {
		for (const s of ["what is a heap?", "explain BFS vs DFS", "", "quiz me on chapter 2"]) assert.equal(parseFocus(s), null, s);
	});
	it("confirmation, toggle, defaults", () => {
		assert.match(focusConfirmation({ mode: "syllabus" }), /core material only/);
		assert.equal(nextFocus(undefined).mode, "syllabus");
		assert.deepEqual(readFocus("junk"), { mode: "include-reference" });
		assert.equal(focusInstruction(undefined), "");
	});
});

describe("retrieval under a focus", () => {
	function setup() {
		let l: Library = emptyLibrary();
		const s = createSubject(l, "Algo"); l = s.library;
		const add = (c: string, tags?: Parameters<typeof addMaterial>[1]["tags"]) => {
			const r = addMaterial(l, { sha256: c.repeat(64), fileName: `${c}.pdf`, pageCount: 5, bytes: 1, scope: { subjectId: s.subject.id }, ...(tags ? { tags } : {}) });
			l = r.library;
			return r.material.id;
		};
		return { l: () => l, ref: add("a", { role: "reference", sourceLabel: "Past year 2024", year: 2024 }), core: add("b", { role: "core", year: 2025 }), old: add("c") };
	}
	it("syllabus only excludes reference; default lists core first and cites reference; everything keeps order", () => {
		const { l, ref, core, old } = setup();
		const hits = [{ fileId: ref }, { fileId: core }, { fileId: old }];
		assert.deepEqual(applyFocus(l(), hits, { mode: "syllabus" }).map((h) => h.fileId), [core, old]);
		const def = applyFocus(l(), hits, undefined);
		assert.deepEqual(def.map((h) => h.fileId), [core, old, ref]);
		assert.equal(def[2]!.cite, "(Past year 2024)");
		assert.equal(def[0]!.cite, "");
		assert.deepEqual(applyFocus(l(), hits, { mode: "everything" }).map((h) => h.fileId), [ref, core, old]);
		assert.deepEqual(applyFocus(l(), hits, { mode: "syllabus", year: 2025 }).map((h) => h.fileId), [core]);
	});
});
