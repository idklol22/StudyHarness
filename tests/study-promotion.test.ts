/**
 * 02-T161 — idea → subtopic promotion: pure rules, the service's notes/cards copies, redirects,
 * suggestion parents and the map's child clusters. node:test via tsx, pure where possible.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	addMaterial, createSubject, createTopic, emptyLibrary, materialsIn,
	topicOf, topicsOf, type Library,
} from "../src/core/study/model.ts";
import { acceptSuggestion, addSuggestion, ideasOf, mergeIdeas, setIdeas } from "../src/core/study/ideas.ts";
import { ideaTargetHref, promoteIdea, resolveIdeaTarget } from "../src/core/study/promotion.ts";
import { topicDepth } from "../src/core/study/topic-tree.ts";
import { buildStudyMap } from "../src/core/study/map.ts";
import { layoutStudyMap } from "../src/core/study/map-layout.ts";
import { knowledgeGraph } from "../src/core/study/knowledge-graph.ts";
import { createStudyService, type StudyPdf } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

function counter(prefix = "new") {
	let n = 0;
	return () => `${prefix}_${++n}`;
}

function withIdea() {
	let lib = emptyLibrary();
	const s = createSubject(lib, "OS"); lib = s.library;
	const p = createTopic(lib, s.subject.id, "Scheduling"); lib = p.library;
	const m = addMaterial(lib, {
		sha256: "a".repeat(64), fileName: "sched.pdf", pageCount: 20, bytes: 10,
		scope: { subjectId: s.subject.id, topicId: p.topic.id },
	}); lib = m.library;
	lib = setIdeas(lib, { subjectId: s.subject.id, topicId: p.topic.id }, mergeIdeas([], [
		{ name: "Round robin", summary: "Each process gets a quantum.", file: { materialId: m.material.id, pages: "3-5" }, chat: "c1" },
	], counter("idea")));
	return { lib, subjectId: s.subject.id, parent: p.topic, material: m.material, idea: ideasOf(lib, { subjectId: s.subject.id, topicId: p.topic.id })[0]! };
}

describe("promoteIdea (pure)", () => {
	it("copies the idea with a fresh id, re-scopes its file (pages kept), removes it, redirects the old id", () => {
		const f = withIdea();
		const r = promoteIdea(f.lib, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter());
		const child = topicOf(r.library, r.topic.id)!;
		assert.equal(child.name, "Round robin");
		assert.equal(child.promotedFrom, f.idea.id);
		assert.equal(child.parentId, f.parent.id);
		assert.equal(topicDepth(r.library, child.id), 2);
		const copy = ideasOf(r.library, { subjectId: f.subjectId, topicId: child.id })[0]!;
		assert.notEqual(copy.id, f.idea.id);
		assert.equal(copy.name, f.idea.name);
		assert.equal(copy.summary, f.idea.summary);
		assert.deepEqual(copy.chats, ["c1"]);
		assert.deepEqual(copy.files, [{ materialId: f.material.id, pages: "3-5" }]);
		assert.equal(ideasOf(r.library, { subjectId: f.subjectId, topicId: f.parent.id }).length, 0);
		assert.deepEqual(materialsIn(r.library, { subjectId: f.subjectId, topicId: child.id }).map((m) => m.id), [f.material.id]);
		assert.equal(materialsIn(r.library, { subjectId: f.subjectId, topicId: f.parent.id }).length, 0);
		assert.equal(r.library.materials[0]!.pages, undefined, "the file's own page range survives");
		assert.equal(r.library.ideaRedirects?.[f.idea.id], child.id);
		assert.deepEqual(r.movedMaterialIds, [f.material.id]);
		assert.equal(resolveIdeaTarget(r.library, f.idea.id).kind, "topic");
		assert.equal((resolveIdeaTarget(r.library, f.idea.id) as { id: string }).id, child.id);
		assert.deepEqual(resolveIdeaTarget(f.lib, f.idea.id), { kind: "idea", id: f.idea.id });
		assert.deepEqual(resolveIdeaTarget(f.lib, "unknown"), { kind: "idea", id: "unknown" });
	});

	it("resolves a redirected idea id to its topic page; unknown ids stay plain", () => {
		const f = withIdea();
		const r = promoteIdea(f.lib, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter());
		assert.equal(ideaTargetHref(r.library, f.idea.id), `/subjects/${f.subjectId}/${r.topic.id}`);
		assert.equal(ideaTargetHref(r.library, "unknown"), undefined, "an unknown id has no topic destination");
		assert.equal(ideaTargetHref(f.lib, f.idea.id), undefined, "a non-redirected idea stays on its card");
	});

	it("refuses subject-wide ideas, depth-4 promotion and same-name siblings", () => {
		const f = withIdea();
		const subjectWide = setIdeas(f.lib, { subjectId: f.subjectId }, mergeIdeas([], [{ name: "Wide" }], counter("wide")));
		const wideId = ideasOf(subjectWide, { subjectId: f.subjectId })[0]!.id;
		assert.throws(() => promoteIdea(subjectWide, { subjectId: f.subjectId, topicId: f.parent.id }, wideId, counter()), /Choose a topic idea/);

		let deep = createTopic(f.lib, f.subjectId, "Paging", f.parent.id).library;
		deep = createTopic(deep, f.subjectId, "TLB", topicsOf(deep, f.subjectId).find((t) => t.name === "Paging")!.id).library;
		const tlb = topicsOf(deep, f.subjectId).find((t) => t.name === "TLB")!;
		deep = setIdeas(deep, { subjectId: f.subjectId, topicId: tlb.id }, mergeIdeas([], [{ name: "Deep idea" }], counter("idea")));
		const deepId = ideasOf(deep, { subjectId: f.subjectId, topicId: tlb.id })[0]!.id;
		assert.throws(() => promoteIdea(deep, { subjectId: f.subjectId, topicId: tlb.id }, deepId, counter()), /at most 3 levels/);

		let clash = createTopic(f.lib, f.subjectId, "Round robin", f.parent.id).library;
		assert.throws(() => promoteIdea(clash, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter()), /already exists/);
		clash = createTopic(f.lib, f.subjectId, "ROUND ROBIN", f.parent.id).library;
		assert.throws(() => promoteIdea(clash, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter()), /already exists/);
	});

	it("is idempotent: a second attempt returns the redirect target without duplicating", () => {
		const f = withIdea();
		const first = promoteIdea(f.lib, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter());
		const second = promoteIdea(first.library, { subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id, counter());
		assert.equal(second.topic.id, first.topic.id);
		assert.equal(second.library, first.library);
		assert.equal(second.movedMaterialIds.length, 0);
		assert.equal(topicsOf(second.library, f.subjectId).length, 2);
	});
});

describe("promoteIdeaToSubtopic (service)", () => {
	it("copies notes/cards into the child scope, re-labels copied cards, and keeps the parent's copies", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-promote-")); roots.push(root);
		const store = createStudyStore(root);
		const pdf: StudyPdf = { async pageCount() { return 4; }, async texts() { return []; }, async render() { return []; } };
		const svc = createStudyService(store, pdf);
		const f = withIdea();
		store.writeLibrary(f.lib);
		store.writeDoc("notes", `index_${f.parent.id}`, [{ id: "nb1", title: "Notes" }]);
		store.writeDoc("notes", "nb1", { version: 1, pages: [] });
		store.writeDoc("cards", f.parent.id, { version: 1, cards: [{ id: "card1", group: f.parent.name, q: "q", a: "a" }] });

		const topic = svc.promoteIdeaToSubtopic({ subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id);
		assert.equal(topic.name, "Round robin");
		const lib = store.readLibrary();
		assert.equal(lib.ideaRedirects?.[f.idea.id], topic.id);
		assert.deepEqual(store.readDoc<Array<{ id: string }>>("notes", `index_${topic.id}`, []), [{ id: "nb1", title: "Notes" }]);
		assert.equal(store.readDoc("notes", "nb1", null) !== null, true, "the notebook is reachable from both scopes");
		assert.deepEqual(store.readDoc<Array<{ id: string }>>("notes", `index_${f.parent.id}`, []), [{ id: "nb1", title: "Notes" }], "parent keeps its notes");
		const copiedCards = store.readDoc<{ cards: Array<{ id: string; group: string }> }>("cards", topic.id, { cards: [] });
		assert.deepEqual(copiedCards.cards.map((c) => c.group), ["Round robin"]);
		assert.equal(store.readDoc<{ cards: Array<{ id: string }> }>("cards", f.parent.id, { cards: [] }).cards.length, 1, "parent keeps its cards");

		// A second call reports the redirect instead of writing a duplicate subtree.
		const again = svc.promoteIdeaToSubtopic({ subjectId: f.subjectId, topicId: f.parent.id }, f.idea.id);
		assert.equal(again.id, topic.id);
		assert.equal(store.readLibrary().topics.length, lib.topics.length);
	});
});

describe("suggestions with a parent topic", () => {
	it("accepts a suggestion under a valid parent and falls back to top level for stale or depth-3 ids", () => {
		const f = withIdea();
		let lib = createTopic(f.lib, f.subjectId, "Algorithms").library;
		const parent = topicsOf(lib, f.subjectId).find((t) => t.name === "Algorithms")!;
		const m = addMaterial(lib, { sha256: "b".repeat(64), fileName: "dp.pdf", pageCount: 10, bytes: 1, scope: { subjectId: f.subjectId } });
		lib = m.library;
		const added = addSuggestion(lib, m.material.id, [{ name: "Dynamic programming", parentTopicId: parent.id, pages: { from: 1, to: 10 }, summary: "", ideas: [] }]);
		assert.equal(added.suggestion!.topics[0]!.parentTopicId, parent.id);
		const accepted = acceptSuggestion(added.library, added.suggestion!.id);
		const child = topicOf(accepted.library, accepted.topics[0]!.topicId)!;
		assert.equal(child.parentId, parent.id);

		const stale = addSuggestion(f.lib, f.material.id, [{ name: "Orphans", parentTopicId: "top_missing", pages: { from: 1, to: 2 }, summary: "", ideas: [] }]);
		assert.equal(stale.suggestion!.topics[0]!.parentTopicId, undefined, "a stale parent is dropped on the way in");
		let deepLib = createTopic(f.lib, f.subjectId, "Deep", f.parent.id).library;
		const mid = topicsOf(deepLib, f.subjectId).find((t) => t.name === "Deep")!;
		deepLib = createTopic(deepLib, f.subjectId, "Deeper", mid.id).library;
		const deepParent = topicsOf(deepLib, f.subjectId).find((t) => t.name === "Deeper")!;
		const tooDeep = addSuggestion(deepLib, f.material.id, [{ name: "Too deep", parentTopicId: deepParent.id, pages: { from: 1, to: 2 }, summary: "", ideas: [] }]);
		assert.equal(tooDeep.suggestion!.topics[0]!.parentTopicId, undefined, "a depth-3 parent is refused");

		const dm = addMaterial(lib, { sha256: "c".repeat(64), fileName: "x.pdf", pageCount: 5, bytes: 1, scope: { subjectId: f.subjectId } });
		const editLib = addSuggestion(dm.library, dm.material.id, [{ name: "Edited", pages: { from: 1, to: 5 }, summary: "", ideas: [] }]).library;
		const editSuggestion = editLib.suggestions![0]!;
		const edited = acceptSuggestion(editLib, editSuggestion.id, { 0: { name: "Edited", parentTopicId: parent.id } });
		assert.equal(topicOf(edited.library, edited.topics[0]!.topicId)!.parentId, parent.id, "edit.parentTopicId is used");
	});
});

describe("map child clusters", () => {
	it("places a subtopic near its parent with an edge, keeps nodes apart, and sets the 3D parent", () => {
		const f = withIdea();
		let lib = createTopic(f.lib, f.subjectId, "Paging", f.parent.id).library;
		const child = topicsOf(lib, f.subjectId).find((t) => t.name === "Paging")!;
		lib = setIdeas(lib, { subjectId: f.subjectId, topicId: child.id }, mergeIdeas([], [{ name: "TLB" }], counter("idea")));
		const map = buildStudyMap({ library: lib, chats: [] });
		const subject = map.subjects[0]!;
		assert.equal(subject.topics.find((t) => t.id === child.id)!.parentId, f.parent.id);
		const layout = layoutStudyMap(map);
		const parentNode = layout.nodes.find((n) => n.id === f.parent.id)!;
		const childNode = layout.nodes.find((n) => n.id === child.id)!;
		assert.equal(childNode.kind, "topic");
		assert.equal(childNode.r, 12);
		assert.equal(parentNode.r, 18);
		const d = Math.hypot(childNode.x - parentNode.x, childNode.y - parentNode.y);
		assert.ok(Math.abs(d - 44) < 1e-6, `subtopic sits on a 44px ring around its parent (got ${d})`);
		assert.ok(layout.edges.some((e) => e.from === f.parent.id && e.to === child.id), "there is a parent → child edge");
		for (const n of layout.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x <= layout.w && n.y <= layout.h, "everything fits");
		for (let i = 0; i < layout.nodes.length; i++) for (let j = i + 1; j < layout.nodes.length; j++) {
			const a = layout.nodes[i]!, b = layout.nodes[j]!;
			assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - 1e-6, `${a.label} and ${b.label} do not overlap`);
		}
		const graph = knowledgeGraph(map);
		assert.equal(graph.parents[child.id], f.parent.id);
		assert.ok(graph.edges.some((e) => e.from === f.parent.id && e.to === child.id));
		assert.equal(graph.parents[f.parent.id], undefined, "no cyclic parent entry");
	});

	it("keeps three sibling subtopics apart (review 02-T161 #6)", () => {
		const f = withIdea();
		let lib = f.lib;
		const childIds: string[] = [];
		for (const name of ["Alpha", "Beta", "Gamma"]) {
			lib = createTopic(lib, f.subjectId, name, f.parent.id).library;
			childIds.push(topicsOf(lib, f.subjectId).find((t) => t.name === name)!.id);
		}
		const layout = layoutStudyMap(buildStudyMap({ library: lib, chats: [] }));
		const node = (id: string) => layout.nodes.find((n) => n.id === id)!;
		const parent = node(f.parent.id);
		for (const id of childIds) {
			const child = node(id);
			assert.equal(child.kind, "topic");
			assert.equal(child.r, 12);
			assert.ok(Math.hypot(child.x - parent.x, child.y - parent.y) >= 24, `${child.label} clears its parent`);
		}
		for (let i = 0; i < childIds.length; i++) for (let j = i + 1; j < childIds.length; j++) {
			const a = node(childIds[i]!), b = node(childIds[j]!);
			assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r + 12 - 1e-6, `${a.label} and ${b.label} keep a 12px gap`);
		}
		for (const n of layout.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x <= layout.w && n.y <= layout.h, "everything fits");
	});

	it("never writes a cyclic parents entry for a two-node parent cycle (review #9)", () => {
		const s = createSubject(emptyLibrary(), "Cycle");
		let lib = s.library;
		const a = createTopic(lib, s.subject.id, "A"); lib = a.library;
		const b = createTopic(lib, s.subject.id, "B", a.topic.id); lib = b.library;
		// Corrupt the library into a two-node cycle: A's parent is B, B's parent is A.
		lib = { ...lib, topics: lib.topics.map((t) => (t.id === a.topic.id ? { ...t, parentId: b.topic.id } : t)) };
		const graph = knowledgeGraph(buildStudyMap({ library: lib, chats: [] }));
		assert.equal(graph.parents[a.topic.id], undefined);
		assert.equal(graph.parents[b.topic.id], undefined);
		assert.ok(!graph.edges.some((e) => [e.from, e.to].sort().join() === [a.topic.id, b.topic.id].sort().join()), "no edge closes the cycle");
	});
});
