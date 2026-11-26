/**
 * T77 — the pure per-subject file-total helpers. No IO, no React: the numbers
 * in a subjects-overview row are just a hash-deduplicated sum of PDF files and
 * their (clamped) read pages. Text files are virtual pages and never counted.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatSubjectFileMeta, subjectFileTotals, type MaterialProgress } from "../src/core/study/overview.ts";
import { progressTotals } from "../src/core/study/subject-view.ts";
import type { Material } from "../src/core/study/model.ts";

const pdf = (id: string, sha256: string, pageCount: number, extra: Partial<Material> = {}): Material => ({
	id,
	sha256,
	fileName: `${id}.pdf`,
	pageCount,
	bytes: 100,
	scope: { subjectId: "s" },
	addedAt: "2026-01-01T00:00:00.000Z",
	...extra,
});

const progress = (id: string, pageCount: number, readPages: number): MaterialProgress => ({
	id, pageCount, readPages, notedPages: 0,
});

describe("subjectFileTotals", () => {
	it("counts a sha256 placed in two topics once, keeping the largest pages and clamped reads", () => {
		const files = [
			pdf("a1", "a".repeat(64), 8, { scope: { subjectId: "s", topicId: "t1" } }),
			pdf("a2", "a".repeat(64), 10, { scope: { subjectId: "s", topicId: "t2" } }),
		];
		const rows = [progress("a1", 8, 3), progress("a2", 10, 12)];
		assert.deepEqual(subjectFileTotals(files, rows), { files: 1, pages: 10, readPages: 10 });

		// The kept pages and the kept read count come from different copies.
		assert.deepEqual(subjectFileTotals(files, [progress("a1", 8, 8), progress("a2", 10, 2)]), {
			files: 1, pages: 10, readPages: 8,
		});
	});

	it("excludes kind:'text' materials (virtual pages, not PDFs)", () => {
		const files = [
			pdf("a1", "a".repeat(64), 8),
			pdf("t1", "b".repeat(64), 5, { kind: "text" }),
		];
		const rows = [progress("a1", 8, 2), progress("t1", 5, 5)];
		assert.deepEqual(subjectFileTotals(files, rows), { files: 1, pages: 8, readPages: 2 });
	});

	it("clamps read pages to the file and floors negative / non-finite values", () => {
		const files = [pdf("a1", "a".repeat(64), 8), pdf("a2", "b".repeat(64), 4)];
		const rows = [progress("a1", 8, 999), progress("a2", 4, -3), progress("missing", 4, 7)];
		assert.deepEqual(subjectFileTotals(files, rows), { files: 2, pages: 12, readPages: 8 });
	});

	it("is empty for no files and treats missing progress as zero read", () => {
		assert.deepEqual(subjectFileTotals([], []), { files: 0, pages: 0, readPages: 0 });
		assert.deepEqual(subjectFileTotals([pdf("a1", "a".repeat(64), 8)], []), {
			files: 1, pages: 8, readPages: 0,
		});
	});

	it("sums distinct files across topics", () => {
		const files = [
			pdf("a1", "a".repeat(64), 8),
			pdf("b1", "b".repeat(64), 20),
			pdf("c1", "c".repeat(64), 489),
		];
		const rows = [progress("a1", 8, 3), progress("b1", 20, 29), progress("c1", 489, 309)];
		assert.deepEqual(subjectFileTotals(files, rows), { files: 3, pages: 517, readPages: 332 });
	});

	it("agrees exactly with the subject page's progressTotals for the same files and rows", () => {
		const files = [
			pdf("a1", "a".repeat(64), 8, { scope: { subjectId: "s", topicId: "t1" } }),
			pdf("a2", "a".repeat(64), 10, { scope: { subjectId: "s", topicId: "t2" } }),
			pdf("b1", "b".repeat(64), 20),
			pdf("c1", "c".repeat(64), 489),
			pdf("t1", "d".repeat(64), 5, { kind: "text" }),
		];
		const rows = [
			progress("a1", 8, 8), progress("a1", 8, 1), progress("a2", 10, 2),
			progress("b1", 20, 29), progress("c1", 489, 304), progress("t1", 5, 5),
		];
		const listed = subjectFileTotals(files, rows);
		assert.deepEqual(listed, { files: 3, pages: 519, readPages: 332 });
		assert.deepEqual(
			{
				pages: listed.pages,
				readPages: listed.readPages,
				readPct: Math.round((listed.readPages / listed.pages) * 100),
			},
			progressTotals(files, rows),
		);
	});
});

describe("formatSubjectFileMeta", () => {
	it("uses the empty, singular and plural wordings", () => {
		assert.equal(formatSubjectFileMeta({ files: 0, pages: 0, readPages: 0 }), "No files yet");
		assert.equal(formatSubjectFileMeta({ files: 1, pages: 8, readPages: 3 }), "1 file, 3 of 8 pages read");
		assert.equal(
			formatSubjectFileMeta({ files: 20, pages: 517, readPages: 332 }),
			"20 files, 332 of 517 pages read",
		);
	});
});
