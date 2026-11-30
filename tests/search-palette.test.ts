import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	PALETTE_MAX_PER_SECTION,
	buildPaletteCorpus,
	flattenPalette,
	groupPaletteResults,
	movePaletteCursor,
	paletteActions,
	type PaletteCorpus,
} from "../src/core/search-palette.ts";
import type { Library, Material } from "../src/core/study/model.ts";

function material(id: string, fileName: string, extra: Partial<Material> = {}): Material {
	return {
		id,
		sha256: "a".repeat(64),
		fileName,
		pageCount: 100,
		bytes: 10,
		scope: { subjectId: "sub1" },
		addedAt: "2026-01-01T00:00:00Z",
		...extra,
	};
}

function library(over: Partial<Library> = {}): Library {
	return {
		version: 1,
		subjects: [{ id: "sub1", name: "Physics", createdAt: "", context: "" }],
		topics: [],
		materials: [],
		...over,
	};
}

describe("groupPaletteResults — ranking", () => {
	it("an exact-name file beats a buried idea hit, and Do stays last", () => {
		const corpus = buildPaletteCorpus(
			library({
				materials: [material("m1", "Semaphores.pdf")],
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "",
					ideas: [{ id: "idea1", name: "Notes on the use of semaphores in concurrent systems", summary: "locks", files: [{ materialId: "m1" }], chats: [] }] }],
			}),
			[],
			"semaphores",
		);
		const results = groupPaletteResults("semaphores", corpus);
		assert.equal(results.files[0]?.title, "Semaphores.pdf");
		assert.equal(results.ideas[0]?.id, "idea1");
		const flat = flattenPalette(results);
		assert.equal(flat[0]?.kind, "file");
		assert.equal(flat.at(-1)?.kind, "action");
	});

	it("every token must match some field", () => {
		const corpus = buildPaletteCorpus(
			library({ materials: [material("m1", "Semaphores.pdf"), material("m2", "Semaphores in concurrent systems.pdf")] }),
			[],
			"semaphores concurrent",
		);
		const results = groupPaletteResults("semaphores concurrent", corpus);
		assert.deepEqual(results.files.map((h) => h.id), ["m2"]);
	});

	it("is case-insensitive", () => {
		const corpus = buildPaletteCorpus(library({ materials: [material("m1", "semaphores.pdf")] }), [], "SeMaPhOrEs");
		assert.equal(groupPaletteResults("SeMaPhOrEs", corpus).files[0]?.id, "m1");
	});

	it("stable-sorts equal scores and caps each section at six", () => {
		const materials = Array.from({ length: 8 }, (_, i) => material(`m${i}`, "Same.pdf"));
		const corpus = buildPaletteCorpus(library({ materials }), [], "same");
		const results = groupPaletteResults("same", corpus);
		assert.equal(PALETTE_MAX_PER_SECTION, 6);
		assert.deepEqual(results.files.map((h) => h.id), ["m0", "m1", "m2", "m3", "m4", "m5"]);
	});

	it("returns nothing for empty or whitespace-only queries", () => {
		const corpus = buildPaletteCorpus(library({ materials: [material("m1", "Semaphores.pdf")] }), [], "semaphores");
		for (const q of ["", "   ", "\t\n"]) {
			const results = groupPaletteResults(q, corpus);
			assert.deepEqual(results, { files: [], ideas: [], chats: [], subjects: [], do: [] });
			assert.deepEqual(flattenPalette(results), []);
		}
		assert.deepEqual(paletteActions("  \t "), []);
	});
});

describe("paletteActions — exact Do rows", () => {
	it("uses the exact labels, prompts and fallback map href", () => {
		assert.deepEqual(paletteActions("semaphores"), [
			{ kind: "action", id: "ask", title: "Ask: semaphores", prompt: "semaphores" },
			{ kind: "action", id: "test", title: "Test me on semaphores", prompt: "Test me on semaphores. Subjective questions, one at a time." },
			{ kind: "action", id: "map", title: "Show semaphores in the map", href: "/subjects?q=semaphores" },
		]);
	});

	it("encodes the query and jumps to an idea node when one ranked idea exists", () => {
		assert.equal(paletteActions("a b & c")[2]?.href, "/subjects?q=a%20b%20%26%20c");
		const corpus = buildPaletteCorpus(
			library({
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "",
					ideas: [{ id: "idea1", name: "Semaphores", summary: "", files: [{ materialId: "m1" }], chats: [] }] }],
				materials: [material("m1", "notes.pdf")],
			}),
			[],
			"semaphores",
		);
		assert.equal(groupPaletteResults("semaphores", corpus).do[2]?.href, "/subjects?node=idea1");
	});
});

describe("cursor", () => {
	it("flattens Files, Ideas, Chats, Do in order", () => {
		const corpus: PaletteCorpus = {
			files: [{ kind: "file", id: "f", title: "file hit", subtitle: "", href: "", page: 1 }],
			ideas: [{ kind: "idea", id: "i", title: "idea hit", subtitle: "", href: "", page: 1 }],
			chats: [{ kind: "chat", id: "c", title: "chat hit", subtitle: "", href: "", page: 1 }],
			subjects: [],
		};
		const flat = flattenPalette(groupPaletteResults("hit", corpus));
		assert.deepEqual(flat.map((row) => row.kind), ["file", "idea", "chat", "action", "action", "action"]);
	});

	it("wraps both ways and returns -1 with no rows", () => {
		assert.equal(movePaletteCursor([], 0, 1), -1);
		const rows = [0, 1, 2];
		assert.equal(movePaletteCursor(rows, 2, 1), 0);
		assert.equal(movePaletteCursor(rows, 0, -1), 2);
		assert.equal(movePaletteCursor(rows, -1, 1), 0);
		assert.equal(movePaletteCursor(rows, -1, -1), 2);
		assert.equal(movePaletteCursor(rows, 1, 0), 1);
	});
});

describe("buildPaletteCorpus — pages, skips and immutability", () => {
	it("resolves idea pages '5-11' to 5 and unknown ranges to 1", () => {
		const corpus = buildPaletteCorpus(
			library({
				materials: [material("m1", "notes.pdf")],
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "", ideas: [
					{ id: "i1", name: "Semaphores", summary: "", files: [{ materialId: "m1", pages: "5-11" }], chats: [] },
					{ id: "i2", name: "Monitors", summary: "", files: [{ materialId: "m1", pages: "not-a-range" }], chats: [] },
				] }],
			}),
			[],
			"semaphores",
		);
		const first = corpus.ideas.find((hit) => hit.id === "i1");
		const second = corpus.ideas.find((hit) => hit.id === "i2");
		assert.equal(first?.page, 5);
		assert.equal(first?.subtitle, "notes.pdf · p.5");
		assert.match(first?.href ?? "", /\?page=5$/);
		assert.equal(second?.page, 1);
		assert.match(second?.href ?? "", /\?page=1$/);
	});

	it("uses a fuzzy-matching linked idea's first page for a file hit", () => {
		const corpus = buildPaletteCorpus(
			library({
				materials: [material("m1", "notes.pdf")],
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "", ideas: [
					{ id: "i1", name: "Semaphores", summary: "the dining philosophers", files: [{ materialId: "m1", pages: "7-9" }], chats: [] },
				] }],
			}),
			[],
			"semaphores",
		);
		assert.equal(corpus.files[0]?.page, 7);
		assert.match(corpus.files[0]?.href ?? "", /\?page=7$/);
		// With a non-matching query the same file opens at page 1.
		assert.equal(buildPaletteCorpus(
			library({
				materials: [material("m1", "notes.pdf")],
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "", ideas: [
					{ id: "i1", name: "Semaphores", summary: "", files: [{ materialId: "m1", pages: "7-9" }], chats: [] },
				] }],
			}),
			[],
			"photosynthesis",
		).files[0]?.page, 1);
	});

	it("skips unknown refs, deleted files and chats without titles; dedupes materials", () => {
		const corpus = buildPaletteCorpus(
			library({
				materials: [material("m1", "notes.pdf"), material("m1", "notes.pdf")],
				topics: [{ id: "t1", subjectId: "sub1", name: "Concurrency", parentId: null, order: 0, createdAt: "", context: "", ideas: [
					{ id: "i1", name: "Ghost", summary: "", files: [{ materialId: "deleted" }], chats: [] },
				] }],
			}),
			[{ id: "c1", title: "A chat" }, { id: "c2", title: "" }, { title: "No id" }],
			"notes",
		);
		assert.equal(corpus.files.length, 1);
		assert.equal(corpus.ideas.length, 0);
		assert.deepEqual(corpus.chats.map((c) => c.href), ["/chat/c1"]);
	});

	it("never mutates the corpus it ranks", () => {
		const corpus = buildPaletteCorpus(library({ materials: [material("m1", "notes.pdf")] }), [], "notes");
		const before = JSON.stringify(corpus);
		Object.freeze(corpus.files);
		Object.freeze(corpus.ideas);
		Object.freeze(corpus.chats);
		Object.freeze(corpus.subjects);
		groupPaletteResults("notes", corpus);
		flattenPalette(groupPaletteResults("notes", corpus));
		assert.equal(JSON.stringify(corpus), before);
	});
});

describe("01-T184 — Subjects palette section", () => {
	const subjectsLib = () => library({
		subjects: [
			{ id: "sub1", name: "Physics", createdAt: "", context: "", instructor: "Prof. Élise" },
			{ id: "sub2", name: "Mathematics", createdAt: "", context: "" },
		],
		topics: [{ id: "t1", subjectId: "sub2", name: "Calculus", parentId: null, order: 0, createdAt: "", context: "" }],
	});

	it("subjects are a ranked section with an instructor subtitle", () => {
		const corpus = buildPaletteCorpus(subjectsLib(), [], "elise");
		const sections = groupPaletteResults("elise", corpus);
		assert.deepEqual(sections.subjects.map((h) => [h.kind, h.id, h.subtitle]), [["subject", "sub1", "Instructor: Prof. Élise"]]);
		assert.equal(sections.subjects[0]?.href, "/subjects/sub1?q=elise");
		const flat = flattenPalette(sections);
		assert.equal(flat[flat.length - 1]?.kind, "action", "Subjects come before Do");
		assert.ok(flat.findIndex((r) => r.kind === "subject") < flat.findIndex((r) => r.kind === "action"));
	});

	it("accent-insensitive word-prefix match on name, instructor and topics", () => {
		assert.deepEqual(groupPaletteResults("mat", buildPaletteCorpus(subjectsLib(), [], "mat")).subjects.map((h) => h.id), ["sub2"]);
		assert.deepEqual(groupPaletteResults("calc", buildPaletteCorpus(subjectsLib(), [], "calc")).subjects.map((h) => h.id), ["sub2"]);
	});
});
