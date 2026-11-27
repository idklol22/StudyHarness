/**
 * 02-T135 — the global Study library index: pure incremental updates, the
 * per-hash summary cache, defensive JSON parsing and the Markdown rendering.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createSubject, createTopic, emptyLibrary, addMaterial, type Library } from "../src/core/study/model.ts";
import {
	emptyLibraryIndex,
	pageChunkSections,
	parseIndexJson,
	renderIndexMarkdown,
	updateLibraryIndex,
	type IndexSection,
	type IndexSummarise,
	type IndexCacheEntry,
	type IndexUpdateResult,
} from "../src/core/study/library-index.ts";
import { createStudyStore } from "../src/store/study.ts";
import { loadIndex, refreshIndex, writeIndex } from "../src/server/library-index.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const NOW = () => "2026-11-27T12:00:00.000Z";

interface FileInput { sha: string; name: string; pages: number; subject: string; topic?: string }

function libraryWith(files: FileInput[]): Library {
	let lib = emptyLibrary();
	const subjects = new Map<string, string>();
	for (const f of files) {
		let subjectId = subjects.get(f.subject);
		if (!subjectId) {
			const created = createSubject(lib, f.subject);
			lib = created.library;
			subjectId = created.subject.id;
			subjects.set(f.subject, subjectId);
		}
		let topicId: string | undefined;
		if (f.topic) {
			const topic = createTopic(lib, subjectId, f.topic);
			lib = topic.library;
			topicId = topic.topic.id;
		}
		lib = addMaterial(lib, {
			sha256: f.sha, fileName: f.name, pageCount: f.pages, bytes: 10,
			scope: { subjectId, ...(topicId ? { topicId } : {}) },
		}).library;
	}
	return lib;
}

function spy(canned: (title: string) => { summary: string; outline: IndexSection[] } = (title) => ({ summary: `Summary of ${title}`, outline: [] })) {
	const calls: Array<{ title: string; pages: number; headings: IndexSection[]; headText: string }> = [];
	const summarise: IndexSummarise = async (input) => {
		calls.push(input);
		return canned(input.title);
	};
	return { calls, summarise };
}

const noHeadings = () => [];

describe("updateLibraryIndex", () => {
	it("adds once, reuses the cached summary, re-summarises on a hash change and prunes on delete", async () => {
		let lib = libraryWith([{ sha: HASH_A, name: "lecture.pdf", pages: 30, subject: "Algorithms" }]);
		const { calls, summarise } = spy();

		const first = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		assert.equal(calls.length, 1, "one summariser call on first sight");
		assert.equal(first.summarised, 1);
		assert.equal(first.added, 1);
		assert.equal(first.index.subjects[0]!.files[0]!.summary, "Summary of lecture.pdf");
		assert.deepEqual(Object.keys(first.cache), [HASH_A]);
		assert.equal(first.cache[HASH_A]!.sha256, HASH_A);

		const second = await updateLibraryIndex(lib, first.cache, noHeadings, summarise, NOW);
		assert.equal(calls.length, 1, "identical second run makes no model call");
		assert.equal(second.summarised, 0);
		assert.equal(second.index.subjects[0]!.files[0]!.summary, first.index.subjects[0]!.files[0]!.summary);

		// Same material id, new content hash: the old hash is no longer live, so it is pruned.
		const changed: Library = { ...lib, materials: lib.materials.map((m) => ({ ...m, sha256: HASH_B })) };
		const third = await updateLibraryIndex(changed, second.cache, noHeadings, summarise, NOW);
		assert.equal(calls.length, 2, "exactly one re-summary for the new hash");
		assert.equal(third.summarised, 1);
		assert.equal(third.removed, 1);
		assert.deepEqual(Object.keys(third.cache), [HASH_B]);

		const removed: Library = { ...changed, materials: [] };
		const fourth = await updateLibraryIndex(removed, third.cache, noHeadings, summarise, NOW);
		assert.equal(calls.length, 2, "deletes never summarise");
		assert.equal(fourth.removed, 1);
		assert.deepEqual(fourth.index.subjects[0]!.files, []);
		assert.deepEqual(fourth.cache, {}, "the deleted hash is pruned");
	});

	it("counts a hash change as changed when compared with the previous library snapshot", async () => {
		let lib = libraryWith([{ sha: HASH_A, name: "lecture.pdf", pages: 30, subject: "Algorithms" }]);
		const { summarise } = spy();
		const first = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		assert.deepEqual(first.materialHashes, { [lib.materials[0]!.id]: HASH_A });

		const changed: Library = { ...lib, materials: lib.materials.map((m) => ({ ...m, sha256: HASH_B })) };
		const second = await updateLibraryIndex(changed, first.cache, noHeadings, summarise, NOW, undefined, lib);
		assert.equal(second.changed, 1, "the same material id now carries a different hash");
		assert.equal(second.added, 1);
		assert.equal(second.removed, 1);

		const unchanged = await updateLibraryIndex(changed, second.cache, noHeadings, summarise, NOW, undefined, changed);
		assert.equal(unchanged.changed, 0);
	});

	it("shares ONE cache entry for a hash used by two scopes, mirrored into both index entries", async () => {
		const lib = libraryWith([
			{ sha: HASH_A, name: "book.pdf", pages: 20, subject: "Math", topic: "Algebra" },
			{ sha: HASH_A, name: "book.pdf", pages: 20, subject: "Math", topic: "Geometry" },
		]);
		const { calls, summarise } = spy();
		const result = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		assert.equal(calls.length, 1, "one summary for one hash");
		assert.deepEqual(Object.keys(result.cache), [HASH_A]);
		const files = result.index.subjects.flatMap((s) => s.files);
		assert.equal(files.length, 2);
		assert.deepEqual(files.map((f) => f.summary), ["Summary of book.pdf", "Summary of book.pdf"]);
	});

	it("appears under each subject when the same hash is filed in two subjects", async () => {
		const lib = libraryWith([
			{ sha: HASH_A, name: "shared.pdf", pages: 8, subject: "Math" },
			{ sha: HASH_A, name: "shared.pdf", pages: 8, subject: "Physics" },
		]);
		const { calls, summarise } = spy();
		const result = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		assert.equal(calls.length, 1);
		assert.deepEqual(result.index.subjects.map((s) => s.name), ["Math", "Physics"]);
		assert.deepEqual(result.index.subjects.map((s) => s.files.length), [1, 1]);
	});

	it("uses injected headings in the outline and falls back to page chunks without them", async () => {
		const lib = libraryWith([{ sha: HASH_A, name: "notes.pdf", pages: 25, subject: "Physics" }]);
		const headings: IndexSection[] = [
			{ heading: "Kinematics", from: 1, to: 7 },
			{ heading: "Dynamics", from: 8, to: 25 },
		];
		const { calls, summarise } = spy();
		const withHeadings = await updateLibraryIndex(lib, {}, () => headings, summarise, NOW);
		assert.deepEqual(withHeadings.index.subjects[0]!.files[0]!.outline, headings);
		assert.deepEqual(calls[0]!.headings, headings, "headings reach the summariser");

		const fallback = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		assert.deepEqual(fallback.index.subjects[0]!.files[0]!.outline, pageChunkSections(25));
		assert.deepEqual(fallback.index.subjects[0]!.files[0]!.outline, [
			{ heading: "Pages 1–10", from: 1, to: 10 },
			{ heading: "Pages 11–20", from: 11, to: 20 },
			{ heading: "Pages 21–25", from: 21, to: 25 },
		]);
	});

	it("passes at most ~1200 chars of stored text to the summariser", async () => {
		const lib = libraryWith([{ sha: HASH_A, name: "long.md", pages: 4, subject: "Text" }]);
		const { calls, summarise } = spy();
		await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW, () => "x".repeat(5000));
		assert.equal(calls[0]!.headText.length, 1200);
	});

	it("isolates a summariser failure: other files survive and the cache is not poisoned", async () => {
		const lib = libraryWith([
			{ sha: HASH_A, name: "bad.pdf", pages: 5, subject: "One" },
			{ sha: HASH_B, name: "good.pdf", pages: 5, subject: "Two" },
		]);
		const summarise: IndexSummarise = async ({ title }) => {
			if (title === "bad.pdf") throw new Error("model unavailable");
			return { summary: `Summary of ${title}`, outline: [] };
		};
		const result = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		const files = result.index.subjects.flatMap((s) => s.files);
		assert.equal(files.find((f) => f.title === "bad.pdf")!.summary, "");
		assert.equal(files.find((f) => f.title === "good.pdf")!.summary, "Summary of good.pdf");
		assert.deepEqual(Object.keys(result.cache), [HASH_B], "the failed hash is not cached");
		assert.ok(files.find((f) => f.title === "bad.pdf")!.outline.length > 0, "it still has a page-chunk outline");

		const retry = await updateLibraryIndex(lib, result.cache, noHeadings, summarise, NOW);
		assert.equal(retry.index.subjects.flatMap((s) => s.files).find((f) => f.sha256 === HASH_A)!.summary, "");
	});

	it("clamps non-finite page counts and empty titles without emitting NaN", async () => {
		const { subject } = createSubject(emptyLibrary(), "Edge");
		const lib: Library = {
			...emptyLibrary(),
			subjects: [subject],
			materials: [{
				id: "mat_edge", sha256: HASH_A, fileName: "", pageCount: Number.NaN,
				bytes: 1, scope: { subjectId: subject.id }, addedAt: NOW(),
			}],
		};
		const { summarise } = spy();
		const result = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		const file = result.index.subjects[0]!.files[0]!;
		assert.equal(file.title, "Untitled file");
		assert.equal(file.pages, 1);
		assert.deepEqual(file.outline, [{ heading: "Pages 1–1", from: 1, to: 1 }]);
		assert.ok(!JSON.stringify(result).includes("NaN"));
	});

	it("does not mutate its inputs", async () => {
		const lib = libraryWith([{ sha: HASH_A, name: "a.pdf", pages: 3, subject: "S" }]);
		const cache: Record<string, IndexCacheEntry> = {
			[HASH_B]: { summary: "gone", outline: [], sha256: HASH_B },
		};
		const snapshot = JSON.stringify({ lib, cache });
		const { summarise } = spy();
		await updateLibraryIndex(lib, cache, noHeadings, summarise, NOW);
		assert.equal(JSON.stringify({ lib, cache }), snapshot);
	});
});

describe("renderIndexMarkdown", () => {
	it("renders one subject heading and one file line per subject/file, with indented outline ranges", async () => {
		const lib = libraryWith([
			{ sha: HASH_A, name: "a.pdf", pages: 12, subject: "Math" },
			{ sha: HASH_B, name: "b.pdf", pages: 4, subject: "Physics" },
		]);
		const { summarise } = spy();
		const { index } = await updateLibraryIndex(lib, {}, noHeadings, summarise, NOW);
		const md = renderIndexMarkdown(index);
		assert.ok(md.startsWith("# Study library"));
		assert.equal(md.match(/^## /gm)!.length, 2);
		assert.equal(md.match(/^- mat_/gm)!.length, 2);
		assert.ok(md.includes("  - Pages 1–10"), "fallback heading prints the range once, without a duplicate suffix");
		assert.ok(!md.includes("  - Pages 1–10 — pages 1–10"), "no duplicated range in fallback lines");
		assert.ok(md.includes(`- ${lib.materials[0]!.id} — a.pdf — 12 pp — Summary of a.pdf`));
	});

	it("renders a valid header for an empty library", () => {
		const md = renderIndexMarkdown(emptyLibraryIndex(NOW()));
		assert.ok(md.startsWith("# Study library"));
		assert.ok(md.includes("No files yet."));
	});
});

describe("parseIndexJson", () => {
	it("returns null for bad JSON, wrong version and missing arrays", () => {
		assert.equal(parseIndexJson("not json"), null);
		assert.equal(parseIndexJson("null"), null);
		assert.equal(parseIndexJson(JSON.stringify({ version: 2, subjects: [] })), null);
		assert.equal(parseIndexJson(JSON.stringify({ version: 1 })), null);
		assert.equal(parseIndexJson(JSON.stringify({ version: 1, subjects: {}, generatedAt: "now" })), null);
		assert.equal(parseIndexJson(JSON.stringify({ version: 1, subjects: [{ id: "s", name: "S" }], generatedAt: "now" })), null);
	});

	it("round-trips a valid index stably", () => {
		const index = {
			version: 1 as const,
			generatedAt: NOW(),
			subjects: [{
				id: "sub_1", name: "Math", files: [{
					id: "mat_1", title: "Book", pages: 100, sha256: HASH_A,
					summary: "A summary.",
					outline: [{ heading: "Chapter 1", from: 1, to: 50 }],
				}],
			}],
		};
		assert.deepEqual(parseIndexJson(JSON.stringify(index)), index);
	});
});

describe("server adapter (no model call)", () => {
	it("treats corrupt index.json as empty and writes both files atomically", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-index-"));
		try {
			const store = createStudyStore(root);
			fs.writeFileSync(store.indexFile(), "{ truncated", "utf8");
			const loaded = loadIndex(store);
			assert.deepEqual(loaded.index, emptyLibraryIndex(""));
			assert.deepEqual(loaded.cache, {});

			const result: IndexUpdateResult = {
				index: { version: 1 as const, generatedAt: NOW(), subjects: [] },
				cache: {}, materialHashes: {}, added: 0, changed: 0, removed: 0, summarised: 0,
			};
			writeIndex(store, result);
			assert.ok(fs.existsSync(store.indexFile()));
			assert.ok(fs.existsSync(store.indexFile("md")));
			assert.ok(fs.readFileSync(store.indexFile("md"), "utf8").startsWith("# Study library"));
			assert.deepEqual(loadIndex(store).index, result.index);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("refreshIndex is injectable and never needs a model when the hash is cached", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-index-"));
		try {
			const store = createStudyStore(root);
			const lib = libraryWith([{ sha: HASH_A, name: "a.pdf", pages: 9, subject: "S" }]);
			const cache: Record<string, IndexCacheEntry> = { [HASH_A]: { summary: "Cached", outline: [], sha256: HASH_A } };
			writeIndex(store, {
				index: { ...emptyLibraryIndex(NOW()), subjects: [] },
				cache, materialHashes: { [lib.materials[0]!.id]: HASH_A }, added: 0, changed: 0, removed: 0, summarised: 0,
			});
			let called = false;
			const result = await refreshIndex(lib, {
				store,
				summarise: async () => { called = true; return { summary: "new", outline: [] }; },
			}, NOW);
			assert.equal(called, false);
			assert.equal(result.index.subjects[0]!.files[0]!.summary, "Cached");
			assert.deepEqual(loadIndex(store).previous, { [lib.materials[0]!.id]: HASH_A }, "the material snapshot round-trips through index.json");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
