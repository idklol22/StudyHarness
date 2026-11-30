import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acceptSuggestion, addSuggestion } from "../src/core/study/ideas.ts";
import { addMaterial, createSubject, createTopic, emptyLibrary, removeMaterial, type Library } from "../src/core/study/model.ts";
import { bulkApplyTags, citationSuffix, readMaterialTags, roleLabel, tagsOf } from "../src/core/study/material-role.ts";
import { becameCurrent, coverageOf, provenanceNote, topicsForFocus } from "../src/core/study/topic-provenance.ts";
import { batchNotesInstruction, mergeBatchSuggestions } from "../src/core/study/batch.ts";

const h = (c: string) => c.repeat(64);
function setup() {
	let lib: Library = emptyLibrary();
	const s = createSubject(lib, "Algorithms"); lib = s.library;
	const t = createTopic(lib, s.subject.id, "Graphs"); lib = t.library;
	return { lib, sid: s.subject.id, tid: t.topic.id };
}
const add = (lib: Library, sha: string, scope: { subjectId: string; topicId?: string }, tags?: Parameters<typeof addMaterial>[1]["tags"]) =>
	addMaterial(lib, { sha256: h(sha), fileName: `${sha}.pdf`, pageCount: 10, bytes: 1, scope, ...(tags ? { tags } : {}) });

describe("material role and tags", () => {
	it("old materials read as core without errors", () => {
		const { lib, sid } = setup();
		const m = add(lib, "a", { subjectId: sid }).material;
		assert.equal(m.role, undefined);
		assert.deepEqual(tagsOf(m), { role: "core" });
		assert.equal(roleLabel(tagsOf(m)), "Core");
		assert.equal(citationSuffix(tagsOf(m)), "");
	});
	it("stores role, source, year, kind, batch and note", () => {
		const { lib, sid } = setup();
		const m = add(lib, "a", { subjectId: sid }, { role: "reference", sourceLabel: "Past year 2024", year: 2024, kind: "past paper", batchId: "b1", note: " unit 4 dropped " }).material;
		assert.deepEqual(tagsOf(m), { role: "reference", sourceLabel: "Past year 2024", year: 2024, kind: "past paper", batchId: "b1", note: "unit 4 dropped" });
		assert.equal(roleLabel(tagsOf(m)), "Reference · Past year 2024");
		assert.equal(citationSuffix(tagsOf(m)), "(Past year 2024)");
		assert.throws(() => readMaterialTags({ role: "other" }));
		assert.throws(() => readMaterialTags({ year: 12 }));
	});
	it("bulk edit changes only the named files", () => {
		const { lib, sid } = setup();
		let l = add(lib, "a", { subjectId: sid }).library;
		l = add(l, "b", { subjectId: sid }).library;
		const b = l.materials[1];
		const next = bulkApplyTags(l, [l.materials[0]!.id], { role: "reference", sourceLabel: "Textbook" });
		assert.equal(tagsOf(next.materials[0]!).role, "reference");
		assert.equal(next.materials[1], b);
	});
});

describe("topic coverage", () => {
	it("reference-only becomes current when a core file is added; removal and role changes recompute", () => {
		const { lib, sid, tid } = setup();
		const ref = add(lib, "a", { subjectId: sid, topicId: tid }, { role: "reference", sourceLabel: "Past year 2024" });
		assert.equal(coverageOf(ref.library, tid), "reference-only");
		assert.match(provenanceNote(ref.library, tid), /Past year 2024/);
		assert.equal(topicsForFocus(ref.library, sid, true).length, 0);
		assert.equal(topicsForFocus(ref.library, sid, false).length, 1);
		const core = add(ref.library, "b", { subjectId: sid, topicId: tid }, { role: "core" });
		assert.equal(coverageOf(core.library, tid), "mixed");
		assert.ok(becameCurrent(ref.library, core.library, tid));
		const back = removeMaterial(core.library, core.material.id).library;
		assert.equal(coverageOf(back, tid), "reference-only");
		const retag = bulkApplyTags(ref.library, [ref.material.id], { role: "core" });
		assert.equal(coverageOf(retag, tid), "core");
		assert.ok(becameCurrent(ref.library, retag, tid));
		assert.equal(coverageOf(emptyLibrary(), "none"), "core");
	});
	it("a parent topic is covered by its subtopics' files", () => {
		const { lib, sid, tid } = setup();
		const sub = createTopic(lib, sid, "BFS", tid);
		const m = add(sub.library, "a", { subjectId: sid, topicId: sub.topic.id }, { role: "reference" });
		assert.equal(coverageOf(m.library, tid), "reference-only");
	});
});

describe("batch merge", () => {
	const topic = (name: string, from: number, to: number, ideas: string[] = []) => ({ name, pages: { from, to }, summary: `${name} summary`, ideas: ideas.map((n) => ({ name: n, summary: "" })) });
	it("5 overlapping files give one deduped set; reference-only topics are flagged", () => {
		const files = ["a", "b", "c", "d"].map((id, i) => ({ materialId: id, role: "core" as const, topics: [topic("Graphs", 1 + i, 5 + i, ["BFS"]), topic("graphs!", 1, 2, ["bfs", "DFS"])] }));
		files.push({ materialId: "e", role: "reference" as never, topics: [topic("Dynamic Programming", 1, 3), topic("Graphs", 9, 12)] });
		const merged = mergeBatchSuggestions(files, "b1", [{ id: "t1", name: "Graphs" }]);
		assert.deepEqual(merged.materialIds, ["a", "b", "c", "d", "e"]);
		assert.equal(merged.topics.length, 2);
		const graphs = merged.topics.find((t) => t.name === "Graphs")!;
		assert.equal(graphs.topicId, "t1");
		assert.deepEqual(graphs.pages, { from: 1, to: 12 });
		assert.deepEqual(graphs.ideas.map((i) => i.name), ["BFS", "DFS"]);
		assert.equal(graphs.referenceOnly, undefined);
		assert.equal(merged.topics.find((t) => t.name === "Dynamic Programming")!.referenceOnly, true);
	});
	it("a reference-proposed topic is accepted and is reference-only", () => {
		const { lib, sid } = setup();
		const m = add(lib, "a", { subjectId: sid }, { role: "reference", sourceLabel: "Past year 2024", batchId: "b1", note: "2024 paper" });
		const merged = mergeBatchSuggestions([{ materialId: m.material.id, role: "reference", topics: [topic("Sorting", 1, 4)] }], "b1");
		const r = addSuggestion(m.library, m.material.id, merged.topics, undefined, "sug1", { batchId: "b1", materialIds: merged.materialIds });
		assert.equal(r.suggestion!.batchId, "b1");
		assert.equal(r.suggestion!.topics[0]!.referenceOnly, true);
		const acc = acceptSuggestion(r.library, "sug1");
		assert.equal(coverageOf(acc.library, acc.topics[0]!.topicId), "reference-only");
		assert.equal(tagsOf(acc.library.materials.find((x) => x.scope.topicId === acc.topics[0]!.topicId)!).role, "reference");
	});
	it("batch notes appear once per batch", () => {
		const { lib, sid } = setup();
		let l = add(lib, "a", { subjectId: sid }, { batchId: "b1", note: "2025 lecture PDFs" }).library;
		l = add(l, "b", { subjectId: sid }, { batchId: "b1", note: "2025 lecture PDFs" }).library;
		const text = batchNotesInstruction(l)!;
		assert.equal(text.split("\n").length, 2);
		assert.match(text, /2025 lecture PDFs/);
		assert.equal(batchNotesInstruction(l, { mode: "syllabus", year: 1999 }), undefined);
	});
});

describe("batch suggestion accept", () => {
	it("files every file of the batch, not just the first", () => {
		const f = setup();
		const a = add(f.lib, "a", { subjectId: f.sid }); const b = add(a.library, "b", { subjectId: f.sid }); const c = add(b.library, "c", { subjectId: f.sid });
		const topics = [{ name: "Trees", pages: { from: 1, to: 5 }, summary: "", ideas: [] }];
		const { library, suggestion } = addSuggestion(c.library, a.material.id, topics, undefined, undefined, { batchId: "b1", materialIds: [a.material.id, b.material.id, c.material.id] });
		const r = acceptSuggestion(library, suggestion!.id);
		const tid = r.topics[0]!.topicId;
		for (const sha of ["a", "b", "c"]) assert.equal(r.library.materials.find((m) => m.sha256 === h(sha))!.scope.topicId, tid);
	});
});
