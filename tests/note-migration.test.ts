/** T81: notebooks become Markdown TEXT materials. These tests inject every dependency — no data dir, no model. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { diagramText } from "../src/core/study/diagram.ts";
import { NAME_MAX, emptyLibrary, type Library, type Material, type StudyScope } from "../src/core/study/model.ts";
import { migrateNotes, migrationFileName, notebookToMarkdown, type NoteEntry, type NoteMigrationDeps } from "../src/core/study/note-migration.ts";
import { emptyNotebook, type Notebook } from "../src/core/study/notes.ts";

const frame = (id: string) => ({ id, x: 12, y: 34, w: 100, h: 20, version: 1, history: [{ at: 5, text: "First draft" }], createdAt: 7 });
const entry: NoteEntry = { id: "nb_1", title: "Week 1 notes", createdAt: "2026-01-02T03:04:05.000Z", scope: { subjectId: "s1" } };

function fullNotebook(): Notebook {
	return {
		version: 1,
		revision: 2,
		pages: [
			{
				id: "p1",
				elements: [
					{ ...frame("e1"), type: "heading", text: "Big idea" },
					{ ...frame("e2"), type: "text", text: "Body text" },
					{ ...frame("e3"), type: "bullets", items: ["one", "two"] },
					{ ...frame("e4"), type: "box", kind: "exam", title: "Remember", text: "This matters" },
					{ ...frame("e5"), type: "sticky", text: "Margin", tilt: 3 },
					{ ...frame("e6"), type: "steps", title: "Method", steps: ["First", "Then"] },
					{ ...frame("e7"), type: "figure", materialId: "mat1", page: 3, aspect: 1.5, marks: [{ kind: "circle", x: 0.5, y: 0.25 }], caption: "Diagram" },
					{ ...frame("e8"), type: "diagram", diagram: { kind: "flow", nodes: [{ id: "a", text: "Start" }, { id: "b", text: "End" }], edges: [{ from: "a", to: "b" }] } },
					{ ...frame("e9"), type: "math", latex: "E=mc^2", text: "Energy" },
				],
			},
			{ id: "p2", elements: [{ ...frame("e10"), type: "text", text: "Second page" }] },
		],
		learner: {
			p1: {
				stickies: [{ id: "ls1", x: 10, y: 20, text: "Ink sticky" }],
				strokes: [
					{ tool: "pen", color: "#000000", width: 2, points: [[1, 2], [3, 4]] },
					{ tool: "highlighter", color: "#ffff00", width: 8, points: [[5, 6], [7, 8], [9, 10]] },
				],
			},
			p2: { stickies: [], strokes: [{ tool: "pen", color: "#000000", width: 2, points: [[0, 0]] }] },
		},
		log: [{ at: 1, revision: 1, summary: "created" }, { at: 2, revision: 2, summary: "edited" }],
	};
}

interface HarnessOptions {
	scopes: StudyScope[];
	notebooks: Record<string, Array<{ id: string; title: string; createdAt: string }>>;
	books: Record<string, Notebook>;
	map?: Record<string, string>;
	/** Fail the add whose Markdown came from this notebook (its title contains this word). */
	failAddFor?: string;
	/** Pre-seed a material that the fake add will dedupe onto instead of creating. */
	seed?: (markdown: string, hash: string) => Material;
}

function harness(options: HarnessOptions) {
	const library: Library = emptyLibrary();
	library.subjects = [{ id: "s1", name: "Subject", createdAt: "2026-01-01T00:00:00Z", context: "" }];
	library.topics = [{ id: "t1", subjectId: "s1", name: "Topic", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00Z", context: "" }];
	let next = 1;
	const requests: Array<{ bytes: Buffer; fileName: string; scope: StudyScope }> = [];
	const adds: Array<{ bytes: Buffer; fileName: string; scope: StudyScope }> = [];
	const metas: Array<{ id: string; meta: Material["meta"] }> = [];
	const sameScope = (a: StudyScope, b: StudyScope) => a.subjectId === b.subjectId && a.topicId === b.topicId;
	const deps: NoteMigrationDeps = {
		library,
		scopes: options.scopes,
		listNotebooks: (scope) => options.notebooks[scope.topicId ?? scope.subjectId] ?? [],
		readNotebook: (_scope, id) => options.books[id] ?? emptyNotebook(),
		map: options.map ?? {},
		addMaterial: async (input) => {
			requests.push(input);
			if (options.failAddFor && input.fileName.includes(options.failAddFor)) throw new Error("disk is full");
			const hash = createHash("sha256").update(input.bytes).digest("hex");
			const existing = library.materials.find((m) => m.sha256 === hash && sameScope(m.scope, input.scope));
			if (existing) return { material: existing, created: false };
			const material: Material = { id: `m${next++}`, sha256: hash, fileName: input.fileName, pageCount: 1, bytes: input.bytes.length, scope: input.scope, addedAt: "2026-01-01T00:00:00Z", kind: "text" };
			library.materials.push(material);
			adds.push(input);
			return { material, created: true };
		},
		materialOf: (id) => library.materials.find((m) => m.id === id),
		setMeta: (id, meta) => {
			const material = library.materials.find((m) => m.id === id);
			if (material) material.meta = meta;
			metas.push({ id, meta });
		},
	};
	if (options.seed) {
		const markdown = notebookToMarkdown(entry, options.books.nb_1 ?? fullNotebook());
		const material = options.seed(markdown, createHash("sha256").update(Buffer.from(markdown, "utf8")).digest("hex"));
		library.materials.push(material);
	}
	return { deps, library, requests, adds, metas };
}

describe("notebookToMarkdown", () => {
	it("renders every block kind, page order, learner ink, and a raw JSON appendix that round-trips", () => {
		const book = fullNotebook();
		const md = notebookToMarkdown(entry, book);
		assert.ok(md.startsWith("# Week 1 notes\n\nCreated 2026-01-02T03:04:05.000Z\n\n## Page 1\n\n"));
		for (const line of [
			"### Big idea", "Body text", "- one\n- two", "> **exam: Remember** — This matters",
			"*Margin note: Margin*", "1. First\n2. Then", "![Diagram](/api/study/pages/mat1/3)",
			"- mark circle at (0.5,0.25)", `Diagram: ${diagramText({ kind: "flow", nodes: [{ id: "a", text: "Start" }, { id: "b", text: "End" }], edges: [{ from: "a", to: "b" }] })}`,
			"$$E=mc^2$$\nEnergy", "### Learner ink", "- Sticky at (10,20): Ink sticky",
			"- pen stroke (2 points)", "- highlighter stroke (3 points)",
			"## Page 2\n\nSecond page", "- pen stroke (1 points)",
		]) assert.ok(md.includes(line), `missing: ${line}`);
		const p1 = md.indexOf("## Page 1"), p2 = md.indexOf("## Page 2"), rawAt = md.indexOf("## Original notebook (raw)");
		assert.ok(p1 < p2 && p2 < rawAt, "pages keep their order before the appendix");
		const fence = "````json\n";
		const raw = md.slice(md.indexOf(fence) + fence.length, md.lastIndexOf("\n````"));
		assert.deepEqual(JSON.parse(raw), book);
		assert.ok(md.trimEnd().endsWith("````"));
	});

	it("omits the Learner ink heading when both layers are empty", () => {
		const book = fullNotebook();
		book.learner = {};
		const md = notebookToMarkdown(entry, book);
		assert.ok(!md.includes("### Learner ink"));
		assert.ok(md.includes("- mark circle at (0.5,0.25)"), "figure marks are not learner ink");
	});
});

describe("migrationFileName", () => {
	it("uses the created date and sanitizes separators, line breaks and control characters", () => {
		const name = migrationFileName({ title: "a/b\\c\nd\u0001e", createdAt: "2026-03-04T05:06:07Z" }, []);
		assert.equal(name, "2026-03-04 a b c d e.md");
	});

	it("caps the whole name at NAME_MAX by slicing the stem", () => {
		const name = migrationFileName({ title: "x".repeat(300), createdAt: "2026-03-04T00:00:00Z" }, []);
		assert.ok(name.length <= NAME_MAX);
		assert.ok(name.endsWith(".md"));
		assert.ok(name.startsWith("2026-03-04 "));
	});

	it("suffixes collisions case-insensitively with (2), (3)…", () => {
		const note = { title: "Same", createdAt: "2026-03-04T00:00:00Z" };
		assert.equal(migrationFileName(note, ["2026-03-04 Same.md"]), "2026-03-04 Same (2).md");
		assert.equal(migrationFileName(note, ["2026-03-04 SAME.MD", "2026-03-04 Same (2).md"]), "2026-03-04 Same (3).md");
		const long = { ...note, title: "x".repeat(300) };
		const second = migrationFileName(long, [migrationFileName(long, [])]);
		assert.ok(second.length <= NAME_MAX);
		assert.ok(second.endsWith(" (2).md"));
	});
});

describe("migrateNotes", () => {
	const scopes: StudyScope[] = [{ subjectId: "s1" }, { subjectId: "s1", topicId: "t1" }];
	const notebooks = {
		s1: [{ id: "nb_s", title: "Subject class", createdAt: "2026-01-02T00:00:00Z" }],
		t1: [{ id: "nb_t", title: "Topic class", createdAt: "2026-01-03T00:00:00Z" }],
	};
	const books = { nb_s: fullNotebook(), nb_t: fullNotebook() };

	it("migrates every scope once with text materials, then makes no writes on a second run", async () => {
		const h = harness({ scopes, notebooks, books });
		const first = await migrateNotes(h.deps);
		assert.deepEqual(first.failed, []);
		assert.equal(first.created, 2);
		assert.equal(first.skipped, 0);
		assert.deepEqual(first.map, { nb_s: "m1", nb_t: "m2" });
		assert.deepEqual(h.adds.map((a) => a.scope), [{ subjectId: "s1" }, { subjectId: "s1", topicId: "t1" }]);
		assert.deepEqual(h.adds.map((a) => a.fileName), ["2026-01-02 Subject class.md", "2026-01-03 Topic class.md"]);
		assert.equal(h.library.materials.length, 2);
		for (const material of h.library.materials) {
			assert.equal(material.kind, "text");
			assert.equal(material.bytes, h.adds.find((a) => a.fileName === material.fileName)!.bytes.length);
			assert.equal(material.meta?.source, "notes");
			assert.equal(material.meta?.date, material.fileName.slice(0, 10));
		}
		assert.equal(h.library.version, 1);
		assert.deepEqual(h.metas.map((m) => m.meta), [
			{ source: "notes", notebookId: "nb_s", kind: "other", date: "2026-01-02", title: "Subject class" },
			{ source: "notes", notebookId: "nb_t", kind: "other", date: "2026-01-03", title: "Topic class" },
		]);

		const second = await migrateNotes({ ...h.deps, map: first.map });
		assert.equal(second.created, 0);
		assert.equal(second.skipped, 2);
		assert.deepEqual(second.map, first.map);
		assert.equal(h.adds.length, 2, "no second add");
		assert.equal(h.metas.length, 2, "no second meta write");
	});

	it("re-adds a deleted material, ignores a bad map, and skips empty notebooks", async () => {
		const h = harness({ scopes, notebooks, books });
		const first = await migrateNotes(h.deps);
		h.library.materials.shift(); // the subject note's material is gone, but the map still points at it
		const restored = await migrateNotes({ ...h.deps, map: first.map });
		assert.equal(restored.created, 1);
		assert.equal(restored.skipped, 1);
		assert.notEqual(restored.map.nb_s, first.map.nb_s);
		assert.equal(restored.map.nb_t, first.map.nb_t);

		const fresh = harness({ scopes, notebooks, books });
		const bad = await migrateNotes({ ...fresh.deps, map: { nb_s: 42 as unknown as string, nb_t: "missing" } });
		assert.equal(bad.created, 2, "a hand-edited map is ignored");
		assert.deepEqual(bad.map, { nb_s: "m1", nb_t: "m2" });
		assert.equal(h.adds.length, 3, "the restored run added only the missing material");

		const empty = harness({ scopes, notebooks: { s1: [{ id: "nb_empty", title: "Empty", createdAt: "2026-01-04T00:00:00Z" }] }, books: { nb_empty: emptyNotebook() } });
		const result = await migrateNotes(empty.deps);
		assert.equal(result.skipped, 1);
		assert.equal(result.created, 0);
		assert.deepEqual(result.map, {});
		assert.equal(empty.adds.length, 0);
	});

	it("does not restamp a deduped material that is not a note", async () => {
		const markdown = notebookToMarkdown(entry, fullNotebook());
		const hash = createHash("sha256").update(Buffer.from(markdown, "utf8")).digest("hex");
		const h = harness({
			scopes: [{ subjectId: "s1" }],
			notebooks: { s1: [{ id: entry.id, title: entry.title, createdAt: entry.createdAt }] },
			books: { [entry.id]: fullNotebook() },
			seed: () => ({ id: "seeded", sha256: hash, fileName: "2026-01-02 Week 1 notes.md", pageCount: 1, bytes: Buffer.byteLength(markdown), scope: { subjectId: "s1" }, addedAt: "2026-01-01T00:00:00Z", kind: "text", meta: { source: "planner", finished: true } }),
		});
		const result = await migrateNotes(h.deps);
		assert.equal(result.created, 0);
		assert.equal(result.map.nb_1, "seeded");
		assert.equal(h.metas.length, 0);
	});

	it("dedupes identical notebooks in one scope to one material but maps both", async () => {
		const h = harness({
			scopes: [{ subjectId: "s1" }],
			notebooks: { s1: [
				{ id: "nb_a", title: "Same", createdAt: "2026-01-02T00:00:00Z" },
				{ id: "nb_b", title: "Same", createdAt: "2026-01-02T00:00:00Z" },
			] },
			books: { nb_a: fullNotebook(), nb_b: fullNotebook() },
		});
		const result = await migrateNotes(h.deps);
		assert.equal(result.created, 1);
		assert.equal(h.library.materials.length, 1);
		assert.equal(result.map.nb_a, result.map.nb_b);
		assert.deepEqual(h.requests.map((a) => a.fileName), ["2026-01-02 Same.md", "2026-01-02 Same (2).md"]);
	});

	it("reports a failed notebook and keeps migrating the others", async () => {
		const h = harness({
			scopes,
			notebooks: { s1: [{ id: "nb_bad", title: "bad disk", createdAt: "2026-01-02T00:00:00Z" }], t1: notebooks.t1 },
			books: { nb_bad: fullNotebook(), nb_t: fullNotebook() },
			failAddFor: "bad disk",
		});
		const result = await migrateNotes(h.deps);
		assert.deepEqual(result.failed, ["nb_bad"]);
		assert.equal(result.created, 1);
		assert.deepEqual(result.map, { nb_t: "m1" });
		assert.equal(h.adds.length, 1);
	});
});
