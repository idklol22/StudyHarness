/** T85 — the one hash-deduplicated reading-totals helper shared by subject, list and Today. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readingTotals, uniqueMaterialsByHash, type FileReading } from "../src/core/study/reading-totals.ts";
import type { Material } from "../src/core/study/model.ts";

const reading = (hash: string, pages: number, readPages: number, id = hash, subjectId = "s1"): FileReading => ({
	sha256: hash, subjectId, materialId: id, pages, readPages,
});

const material = (id: string, sha256: string, pageCount: number): Material => ({
	id, sha256, fileName: `${id}.pdf`, pageCount, bytes: 100,
	scope: { subjectId: "s1" }, addedAt: "2026-01-01T00:00:00Z",
});

describe("readingTotals", () => {
	it("is all zeros for an empty set under both policies", () => {
		const empty = { files: 0, pages: 0, readPages: 0, readPct: 0 };
		assert.deepEqual(readingTotals([]), empty);
		assert.deepEqual(readingTotals([], "first"), empty);
	});

	it("defaults to largest: max pages and max clamped reads may come from different copies", () => {
		const sha = "a".repeat(64);
		const copies = [reading(sha, 8, 8, "a1"), reading(sha, 10, 2, "a2")];
		assert.deepEqual(readingTotals(copies), { files: 1, pages: 10, readPages: 8, readPct: 80 });
		// The larger read count is clamped to its own copy before the max is taken.
		assert.deepEqual(readingTotals([reading(sha, 8, 3, "a1"), reading(sha, 10, 12, "a2")]), {
			files: 1, pages: 10, readPages: 10, readPct: 100,
		});
	});

	it("first keeps exactly the first reading in input order", () => {
		const sha = "a".repeat(64);
		const copies = [reading(sha, 10, 2, "a1"), reading(sha, 8, 6, "a2")];
		assert.deepEqual(readingTotals(copies, "first"), { files: 1, pages: 10, readPages: 2, readPct: 20 });
		assert.deepEqual(readingTotals([...copies].reverse(), "first"), { files: 1, pages: 8, readPages: 6, readPct: 75 });
		assert.deepEqual(readingTotals(copies, "largest"), { files: 1, pages: 10, readPages: 6, readPct: 60 });
	});

	it("clamps reads to 0..pages, rounding both, and floors missing / non-finite values", () => {
		assert.deepEqual(readingTotals([
			reading("a".repeat(64), 8, 999),
			reading("b".repeat(64), 4, -3),
			reading("c".repeat(64), 0, 5),
			reading("d".repeat(64), Number.NaN, Number.NaN),
			reading("e".repeat(64), 8.4, 2.6),
		]), { files: 5, pages: 20, readPages: 11, readPct: 55 });
	});

	it("counts distinct hashes once each and rounds the percentage", () => {
		assert.deepEqual(readingTotals([
			reading("a".repeat(64), 8, 3),
			reading("b".repeat(64), 20, 29),
			reading("c".repeat(64), 489, 300),
			reading("b".repeat(64), 20, 1),
		]), { files: 3, pages: 517, readPages: 323, readPct: 62 });
	});
});

describe("uniqueMaterialsByHash", () => {
	const sha = "a".repeat(64);

	it("defaults to largest and keeps ties in first-input order", () => {
		const small = material("a1", sha, 8);
		const large = material("a2", sha, 10);
		const other = material("b1", "b".repeat(64), 20);
		assert.deepEqual(uniqueMaterialsByHash([small, large, other]), [large, other]);
		assert.deepEqual(uniqueMaterialsByHash([large, small, other]), [large, other]);

		const tieA = material("a1", sha, 8);
		const tieB = material("a2", sha, 8);
		assert.deepEqual(uniqueMaterialsByHash([tieA, tieB]), [tieA]);
	});

	it("first keeps the first material in input order whatever its page count", () => {
		const small = material("a1", sha, 8);
		const large = material("a2", sha, 10);
		assert.deepEqual(uniqueMaterialsByHash([small, large], "first"), [small]);
		assert.deepEqual(uniqueMaterialsByHash([large, small], "first"), [large]);
	});
});
