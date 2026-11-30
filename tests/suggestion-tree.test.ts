/** 01-T164 — the pure tree/link/suggestion rules behind the inline ghost rows. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	acceptAllSuggestions, acceptSuggestion, addSuggestion, canSubtopicOf,
	dismissAllSuggestions, topicTreeRows,
} from "../src/core/study/ideas.ts";
import { addMaterial, createSubject, createTopic, emptyLibrary, materialsIn, topicsOf, type Library } from "../src/core/study/model.ts";
import { addLink, linkLabel, linksOf } from "../src/core/study/links.ts";

function fixture() {
	let lib = emptyLibrary();
	const alpha = createSubject(lib, "Alpha"); lib = alpha.library;
	const beta = createSubject(lib, "Beta"); lib = beta.library;
	const basics = createTopic(lib, alpha.subject.id, "Basics"); lib = basics.library;
	const cells = createTopic(lib, beta.subject.id, "Cells"); lib = cells.library;
	const file = addMaterial(lib, { sha256: "a".repeat(64), fileName: "notes.pdf", pageCount: 10, bytes: 1, scope: { subjectId: alpha.subject.id } }); lib = file.library;
	return { lib, alpha: alpha.subject.id, beta: beta.subject.id, basics: basics.topic, cells: cells.topic, file: file.material };
}

const suggested = (name: string, extra: Record<string, unknown> = {}) => ({
	name, pages: { from: 1, to: 10 }, summary: "", ideas: [], ...extra,
});

describe("topic tree rows", () => {
	it("places top-level topics by order, then that parent's ghosts by createdAt/id", () => {
		const f = fixture();
		let lib = f.lib;
		const second = createTopic(lib, f.alpha, "Advanced"); lib = second.library;
		const first = addSuggestion(lib, f.file.id, [suggested("At top", { summary: "top reason" })], "2026-02-01T00:00:00Z", "sg_top"); lib = first.library;
		const later = addMaterial(lib, { sha256: "b".repeat(64), fileName: "later.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } }); lib = later.library;
		const nested = addSuggestion(lib, later.material.id, [suggested("Under Basics", { parentTopicId: f.basics.id, summary: "nested reason" })], "2026-03-01T00:00:00Z", "sg_nested"); lib = nested.library;
		const rows = topicTreeRows(lib, f.alpha, lib.suggestions ?? []);
		assert.deepEqual(rows.filter((r) => r.kind === "topic").map((r) => r.name), ["Basics", "Advanced"]);
		assert.deepEqual(rows.filter((r) => r.kind === "ghost").map((r) => r.name), ["At top", "Under Basics"]);
		assert.equal(rows.findIndex((r) => r.name === "Under Basics") > rows.findIndex((r) => r.id === f.basics.id), true, "ghost comes after its parent topic");
		assert.equal(rows.find((r) => r.name === "Under Basics")?.parentId, f.basics.id);
		assert.equal(rows.find((r) => r.name === "At top")?.parentId, null);
		assert.equal(rows.find((r) => r.name === "Under Basics")?.reason, "nested reason");
		assert.equal(rows.find((r) => r.name === "At top")?.reason, "top reason");
		assert.equal((lib.suggestions ?? []).length, 2, "pill would count two suggestions");
		assert.equal(topicTreeRows(lib, f.beta, lib.suggestions ?? []).filter((r) => r.kind === "ghost").length, 0, "only this subject's suggestions appear");
	});

	it("caps depth at 3 and falls back to top level for an unresolved or foreign parent", () => {
		const f = fixture();
		let lib = f.lib;
		let parent = f.basics;
		for (let i = 1; i <= 4; i++) {
			const r = createTopic(lib, f.alpha, `Level ${i}`); lib = r.library;
			lib = { ...lib, topics: lib.topics.map((t) => (t.id === r.topic.id ? { ...t, parentId: parent.id } : t)) };
			parent = r.topic;
		}
		const m2 = addMaterial(lib, { sha256: "b".repeat(64), fileName: "b.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } }); lib = m2.library;
		const m3 = addMaterial(lib, { sha256: "c".repeat(64), fileName: "c.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } }); lib = m3.library;
		const m4 = addMaterial(lib, { sha256: "d".repeat(64), fileName: "d.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } }); lib = m4.library;
		lib = addSuggestion(lib, m2.material.id, [suggested("Deep", { parentTopicId: parent.id })], "2026-01-01", "g_deep").library;
		lib = addSuggestion(lib, m3.material.id, [suggested("Stale", { parentTopicId: "gone" })], "2026-01-02", "g_stale").library;
		lib = addSuggestion(lib, m4.material.id, [suggested("Foreign", { parentTopicId: f.cells.id })], "2026-01-03", "g_foreign").library;
		const rows = topicTreeRows(lib, f.alpha, lib.suggestions ?? []);
		assert.equal(rows.find((r) => r.name === "Deep")?.depth, 3, "depth is capped");
		assert.equal(rows.find((r) => r.name === "Stale")?.parentId, null);
		assert.equal(rows.find((r) => r.name === "Stale")?.depth, 0);
		assert.equal(rows.find((r) => r.name === "Foreign")?.parentId, null);
	});
});

describe("canSubtopicOf", () => {
	it("rejects self, descendants, deep parents and other subjects", () => {
		const f = fixture();
		let lib = f.lib;
		const child = createTopic(lib, f.alpha, "Child"); lib = child.library;
		lib = { ...lib, topics: lib.topics.map((t) => (t.id === child.topic.id ? { ...t, parentId: f.basics.id } : t)) };
		const grandchild = createTopic(lib, f.alpha, "Grandchild"); lib = grandchild.library;
		lib = { ...lib, topics: lib.topics.map((t) => (t.id === grandchild.topic.id ? { ...t, parentId: child.topic.id } : t)) };
		const fresh = createTopic(lib, f.alpha, "Fresh"); lib = fresh.library;
		assert.equal(canSubtopicOf(lib, fresh.topic.id, f.basics.id), true, "a shallow parent is fine");
		assert.equal(canSubtopicOf(lib, f.basics.id, f.basics.id), false, "not itself");
		assert.equal(canSubtopicOf(lib, f.basics.id, child.topic.id), false, "not its own descendant");
		assert.equal(canSubtopicOf(lib, fresh.topic.id, grandchild.topic.id), false, "parent depth must be under 2");
		assert.equal(canSubtopicOf(lib, fresh.topic.id, f.cells.id), false, "parent in another subject");
		assert.equal(canSubtopicOf(lib, fresh.topic.id, "missing"), false, "missing parent");
	});
});

describe("concept links", () => {
	it("labels known topics/ideas and omits unknown targets; dedupes identical pairs", () => {
		const f = fixture();
		let lib: Library = {
			...f.lib,
			subjects: f.lib.subjects.map((s) => (s.id === f.alpha ? { ...s, ideas: [{ id: "idea1", name: "Osmosis", summary: "", files: [], chats: [] }] } : s)),
		};
		lib = { ...lib, topics: lib.topics.map((t) => (t.id === f.cells.id ? { ...t, ideas: [{ id: "idea2", name: "Mitosis", summary: "", files: [], chats: [] }] } : t)) };
		assert.equal(linkLabel(lib, { kind: "topic", id: f.cells.id }), "same as Beta › Cells");
		assert.equal(linkLabel(lib, { kind: "idea", id: "idea2" }), "same as Beta › Cells › Mitosis");
		assert.equal(linkLabel(lib, { kind: "idea", id: "idea1" }), "same as Alpha › Osmosis");
		assert.equal(linkLabel(lib, { kind: "topic", id: "missing" }), null);
		assert.equal(linkLabel(lib, { kind: "idea", id: "missing" }), null);
		assert.equal(linkLabel(lib, { kind: "topic", id: f.cells.id }), "same as Beta › Cells", "the links module owns the same label");
		lib = addLink(lib, { kind: "topic", id: f.basics.id }, { kind: "topic", id: f.cells.id }, "same");
		lib = addLink(lib, { kind: "topic", id: f.cells.id }, { kind: "topic", id: f.basics.id }, "same");
		assert.equal(linksOf(lib, { kind: "topic", id: f.basics.id }).length, 1, "one link regardless of direction");
		assert.equal(linksOf(lib, { kind: "topic", id: f.cells.id })[0]?.relation, "same");
	});
});

describe("suggestions with a parent and a target", () => {
	it("addSuggestion keeps the optional fields", () => {
		const f = fixture();
		const r = addSuggestion(f.lib, f.file.id, [suggested("Subtopic", { parentTopicId: f.basics.id, linkTo: { kind: "topic", id: f.cells.id } })]);
		const kept = r.suggestion!.topics[0]!;
		assert.equal(kept.parentTopicId, f.basics.id);
		assert.deepEqual(kept.linkTo, { kind: "topic", id: f.cells.id });
	});

	it("accept creates a subtopic and one deduped same link while still moving the file and ideas", () => {
		const f = fixture();
		let lib = addSuggestion(f.lib, f.file.id, [suggested("Subtopic", {
			parentTopicId: f.basics.id,
			linkTo: { kind: "topic", id: f.cells.id },
			ideas: [{ name: "Mitosis", summary: "Divides." }],
		})], "2026-01-01", "s1").library;
		const accepted = acceptSuggestion(lib, "s1");
		lib = accepted.library;
		const created = lib.topics.find((t) => t.name === "Subtopic")!;
		assert.equal(created.parentId, f.basics.id, "accepted topic is a subtopic");
		assert.equal(linksOf(lib, { kind: "topic", id: created.id }).length, 1);
		assert.equal(linksOf(lib, { kind: "topic", id: created.id })[0]?.relation, "same");
		assert.equal(materialsIn(lib, { subjectId: f.alpha, topicId: created.id }).length, 1, "the file moved into the topic");
		assert.equal(materialsIn(lib, { subjectId: f.alpha }).length, 0);
		assert.equal(lib.topics.find((t) => t.id === created.id)?.ideas?.[0]?.name, "Mitosis");

		// An edit that reuses an existing topic still gets the link; a repeat link is a no-op.
		const m2 = addMaterial(lib, { sha256: "b".repeat(64), fileName: "b.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } });
		const s2 = addSuggestion(m2.library, m2.material.id, [suggested("Reuse", { linkTo: { kind: "topic", id: f.cells.id } })], "2026-01-02", "s2");
		const again = acceptSuggestion(s2.library, "s2", { 0: { topicId: created.id } });
		assert.equal(linksOf(again.library, { kind: "topic", id: created.id }).length, 1, "duplicate link dropped");
		assert.deepEqual(topicsOf(again.library, f.alpha).map((t) => t.name), ["Basics", "Subtopic"]);
	});

	it("a stale parent/target still accepts cleanly", () => {
		const f = fixture();
		const lib = addSuggestion(f.lib, f.file.id, [suggested("Fine", { parentTopicId: "gone", linkTo: { kind: "topic", id: "gone" } })], "2026-01-01", "s1").library;
		const r = acceptSuggestion(lib, "s1");
		const created = r.library.topics.find((t) => t.name === "Fine")!;
		assert.equal(created.parentId, undefined);
		assert.equal(r.library.links, undefined);
		assert.equal(materialsIn(r.library, { subjectId: f.alpha, topicId: created.id }).length, 1);
	});
});

describe("bulk actions", () => {
	function twoSuggestions() {
		const f = fixture();
		let lib = f.lib;
		const m2 = addMaterial(lib, { sha256: "b".repeat(64), fileName: "b.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.alpha } }); lib = m2.library;
		const m3 = addMaterial(lib, { sha256: "c".repeat(64), fileName: "c.pdf", pageCount: 4, bytes: 1, scope: { subjectId: f.beta } }); lib = m3.library;
		lib = addSuggestion(lib, f.file.id, [suggested("A topic")], "2026-01-01", "sa").library;
		lib = addSuggestion(lib, m2.material.id, [suggested("B topic")], "2026-01-02", "sb").library;
		lib = addSuggestion(lib, m3.material.id, [suggested("C topic")], "2026-01-03", "sc").library;
		return { ...f, lib };
	}

	it("accept-all is sequential and can be limited to a subject", () => {
		const f = twoSuggestions();
		const all = acceptAllSuggestions(f.lib);
		assert.equal(all.topics.length, 3);
		assert.equal((all.library.suggestions ?? []).length, 0);
		const scoped = acceptAllSuggestions(f.lib, f.alpha);
		assert.equal(scoped.topics.length, 2);
		assert.deepEqual((scoped.library.suggestions ?? []).map((s) => s.id), ["sc"]);
	});

	it("dismiss-all counts what it removed, with and without a subject", () => {
		const f = twoSuggestions();
		const all = dismissAllSuggestions(f.lib);
		assert.equal(all.count, 3);
		assert.equal((all.library.suggestions ?? []).length, 0);
		const scoped = dismissAllSuggestions(f.lib, f.beta);
		assert.equal(scoped.count, 1);
		assert.deepEqual((scoped.library.suggestions ?? []).map((s) => s.id), ["sa", "sb"]);
	});
});
