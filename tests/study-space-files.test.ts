/** 01-T124 — the pure Workspace Files helpers (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyLibrary, type Library, type Material } from "../src/core/index.ts";
import {
	fileKindOf,
	filterFiles,
	groupFilesBySubject,
	pageCountLabel,
	type FileEntry,
	type FileGroup,
} from "../src/core/study-space/files.ts";

const hash = (letter: string) => letter.repeat(64);

const material = (
	id: string,
	letter: string,
	fileName: string,
	pageCount: number,
	scope: { subjectId: string; topicId?: string },
	extra: Partial<Material> = {},
): Material => ({
	id,
	sha256: hash(letter),
	fileName,
	pageCount,
	bytes: 100,
	scope,
	addedAt: "2026-01-01T00:00:00Z",
	...extra,
});

function library(): Library {
	return {
		version: 1,
		subjects: [
			{ id: "s1", name: "Algebra", createdAt: "2026-01-01T00:00:00Z", context: "", color: 205 },
			{ id: "s2", name: "Biology", createdAt: "2026-01-01T00:00:00Z", context: "" },
		],
		topics: [
			{ id: "t1", subjectId: "s1", name: "Groups", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00Z", context: "" },
			{ id: "t2", subjectId: "s1", name: "Rings", parentId: null, order: 1, createdAt: "2026-01-01T00:00:00Z", context: "" },
			{ id: "t3", subjectId: "s2", name: "Cells", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00Z", context: "" },
		],
		materials: [
			// The same hash under a topic and subject-wide: one row, largest count wins.
			material("m1", "a", "Zeta.pdf", 42, { subjectId: "s1" }),
			material("m2", "a", "Alpha.pdf", 10, { subjectId: "s1", topicId: "t1" }),
			// A real "(1)" bracket survives materialTitle, and zero pages are kept.
			material("m3", "b", "13 (1).pdf", 0, { subjectId: "s1", topicId: "t2" }, { meta: { title: "13 (1)" } }),
			material("m4", "c", "Cell.pdf", 68, { subjectId: "s2", topicId: "t3" }),
		],
	};
}

describe("groupFilesBySubject", () => {
	it("dedupes a hash shared by topics, preserves page counts and keeps subject order", () => {
		const groups = groupFilesBySubject(library());
		assert.deepEqual(groups.map((g) => g.subjectId), ["s1", "s2"]);
		assert.deepEqual(groups.map((g) => g.name), ["Algebra", "Biology"]);
		assert.equal(groups[0]!.color, 205);
		assert.equal("color" in groups[1]!, false, "no colour is invented for a subject without one");

		const algebra = groups[0]!.files;
		assert.deepEqual(algebra.map((f) => f.title), ["13 (1)", "Zeta.pdf"], "numeric-aware title sort");
		assert.deepEqual(algebra.map((f) => f.pageCount), [0, 42]);
		assert.deepEqual(algebra.map((f) => f.id), ["m3", "m1"], "the shared hash appears once, as the largest copy");
		assert.deepEqual(algebra.map((f) => f.subjectId), ["s1", "s1"]);
		assert.deepEqual(groups[1]!.files.map((f) => f.pageCount), [68]);
	});

	it("returns [] for an empty library and keeps an empty subject as an empty folder", () => {
		assert.deepEqual(groupFilesBySubject(emptyLibrary()), []);
		const lib = library();
		lib.subjects.push({ id: "s3", name: "Idle", createdAt: "2026-01-01T00:00:00Z", context: "" });
		const groups = groupFilesBySubject(lib);
		assert.deepEqual(groups.map((g) => g.subjectId), ["s1", "s2", "s3"]);
		assert.deepEqual(groups[2]!.files, []);
	});
});

describe("filterFiles", () => {
	const groups = groupFilesBySubject(library());

	it("returns every group for an empty or blank query", () => {
		assert.deepEqual(filterFiles(groups, ""), groups);
		assert.deepEqual(filterFiles(groups, "   "), groups);
	});

	it("matches subject names and file titles case-insensitively", () => {
		const bySubject = filterFiles(groups, "BIOLOGY");
		assert.deepEqual(bySubject.map((g) => g.subjectId), ["s2"]);
		assert.equal(bySubject[0]!.files.length, 1, "a subject-name hit keeps all its files");

		const byFile = filterFiles(groups, "zeta");
		assert.deepEqual(byFile.map((g) => g.subjectId), ["s1"]);
		assert.deepEqual(byFile[0]!.files.map((f) => f.title), ["Zeta.pdf"]);
		assert.deepEqual(filterFiles(groups, "13 (1)")[0]!.files.map((f) => f.id), ["m3"]);
		assert.deepEqual(filterFiles(groups, "nothing-matches"), []);
	});

	it("never mutates its input", () => {
		const before = JSON.stringify(groups);
		const filtered: FileGroup[] = filterFiles(groups, "zeta");
		assert.equal(JSON.stringify(groups), before);
		assert.notEqual(filtered, groups);
		assert.notEqual(filtered[0]!.files, groups[0]!.files);
	});
});

describe("fileKindOf / pageCountLabel", () => {
	it("classifies pdf, text note, slides meta and generated source", () => {
		assert.equal(fileKindOf(material("p", "a", "Paper.pdf", 4, { subjectId: "s1" })), "pdf");
		assert.equal(fileKindOf(material("n", "b", "notes.md", 2, { subjectId: "s1" }, { kind: "text" })), "note");
		assert.equal(fileKindOf(material("s", "c", "Deck.pdf", 30, { subjectId: "s1" }, { meta: { kind: "slides" } })), "slides");
		assert.equal(fileKindOf(material("g", "d", "Plan.pdf", 1, { subjectId: "s1" }, { meta: { source: "planner" } })), "generated");
		assert.equal(fileKindOf(material("pg", "e", "Week 1 notes.md", 1, { subjectId: "s1" }, { kind: "text", meta: { source: "planner", finished: true } })), "generated", "Planner notes are generated even though kind is text");
	});

	it("labels real page counts and shows an em dash for zero", () => {
		const entry = (pageCount: number): FileEntry => ({
			id: "x", subjectId: "s1", title: "x", kind: "pdf", pageCount,
		});
		assert.equal(pageCountLabel(entry(68)), "68 pp.");
		assert.equal(pageCountLabel(entry(0)), "—");
		assert.equal(pageCountLabel(entry(-4)), "—");
		assert.equal(pageCountLabel(entry(Number.NaN)), "—");
	});
});
