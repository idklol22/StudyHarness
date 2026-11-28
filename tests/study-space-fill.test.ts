/** 02-T141 — pure empty-column pruning + strip fill maths (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	absorbEmptyColumns,
	FALLBACK_STRIP_WIDTH,
	fillStripWidths,
	widthFromPointer,
} from "../src/core/study-space/fill.ts";
import { columnTileIds, type Column } from "../src/core/study-space/layout.ts";

const col = (id: string, tileIds: string[], extra: Partial<Column> = {}): Column => ({
	id, width: "full", groups: tileIds.length ? [{ id: `g-${id}`, tabIds: tileIds, activeTabId: tileIds[0]! }] : [], split: 0.5, ...extra,
});

describe("absorbEmptyColumns", () => {
	it("hands an emptied middle column's pxWidth to its left neighbour (600+400+400 -> 1000+400)", () => {
		const input = [
			col("a", ["1"], { pxWidth: 600 }),
			col("b", [], { pxWidth: 400 }),
			col("c", ["2"], { pxWidth: 400 }),
		];
		const result = absorbEmptyColumns(input, ["b"]);
		assert.deepEqual(result.map((c) => [c.id, c.pxWidth]), [["a", 1000], ["c", 400]]);
		// input never mutated
		assert.equal(input.length, 3);
		assert.equal(input[0]!.pxWidth, 600);
		assert.equal(columnTileIds(input[1]!).length, 0);
	});

	it("an empty pivot with no left neighbour gives its width to the right", () => {
		const result = absorbEmptyColumns(
			[col("a", [], { pxWidth: 400 }), col("b", ["2"], { pxWidth: 300 })],
			[],
		);
		assert.deepEqual(result.map((c) => [c.id, c.pxWidth]), [["b", 700]]);
	});

	it("left wins ties; multiple empties all transfer", () => {
		const result = absorbEmptyColumns([
			col("a", ["1"], { pxWidth: 300 }),
			col("b", [], { pxWidth: 100 }),
			col("c", [], { pxWidth: 200 }),
			col("d", ["2"], { pxWidth: 400 }),
		], []);
		assert.deepEqual(result.map((c) => [c.id, c.pxWidth]), [["a", 600], ["d", 400]]);
	});

	it("preset-width empty columns just vanish without inventing a pxWidth", () => {
		const result = absorbEmptyColumns([
			col("a", ["1"]),
			col("b", []),
			col("c", ["2"]),
		], []);
		assert.deepEqual(result.map((c) => c.id), ["a", "c"]);
		assert.equal(result[0]!.pxWidth, undefined);
	});

	it("zero surviving columns keeps one full-width root column", () => {
		const result = absorbEmptyColumns([col("a", []), col("b", [])], []);
		assert.equal(result.length, 1);
		assert.equal(result[0]!.id, "col-1");
		assert.equal(result[0]!.width, "full");
		assert.deepEqual(columnTileIds(result[0]!), []);
	});

	it("never mutates the input array or its column objects", () => {
		const input = [col("a", ["1"], { pxWidth: 600 }), col("b", [], { pxWidth: 400 })];
		const snapshot = structuredClone(input);
		absorbEmptyColumns(input, []);
		assert.deepEqual(input, snapshot);
	});
});

describe("fillStripWidths", () => {
	it("one column fills the whole strip", () => {
		assert.deepEqual(fillStripWidths([col("a", ["1"])], 1200), [1200]);
		assert.deepEqual(fillStripWidths([col("a", ["1"])], 800, 12), [800]);
	});

	it("grows under-filled columns proportionally by pxWidth across three columns", () => {
		// targets 300/300/300 + 2*12 gaps = 936 < 1200; grow by ratio 1:1:1.
		const widths = fillStripWidths([
			col("a", ["1"], { pxWidth: 300 }),
			col("b", ["2"], { pxWidth: 300 }),
			col("c", ["3"], { pxWidth: 300 }),
		], 1200);
		assert.equal(widths.reduce((sum, w) => sum + w, 0) + 12 * 2, 1200);
		assert.deepEqual(widths, [392, 392, 392]);
		// Proportion check: all three equal within a pixel.
		assert.ok(Math.max(...widths) - Math.min(...widths) <= 1);
	});

	it("grows preset columns by their fractions when no pxWidth is set", () => {
		const widths = fillStripWidths([
			col("a", ["1"], { width: "third" }),
			col("b", ["2"], { width: "twothirds" }),
		], 1200);
		assert.equal(widths.reduce((sum, w) => sum + w, 0) + 12, 1200);
		// 1188 split 1:2 -> 396 / 792.
		assert.ok(Math.abs(widths[0]! - 396) < 1e-6);
		assert.ok(Math.abs(widths[1]! - 792) < 1e-6);
	});

	it("clamps every column to 240px when the strip is too narrow", () => {
		const widths = fillStripWidths([
			col("a", ["1"]), col("b", ["2"]), col("c", ["3"]),
		], 700);
		assert.deepEqual(widths, [240, 240, 240]);
	});

	it("keeps exact pxWidth for resized columns on overflow and splits the remainder by fraction", () => {
		// strip 1000, gap 12 -> available 988. exact a=700, b free(third).
		// a keeps 700; b gets the remainder 288 (>=240), no blank space.
		const widths = fillStripWidths([
			col("a", ["1"], { pxWidth: 700 }),
			col("b", ["2"], { width: "third" }),
		], 1000);
		assert.equal(widths[0], 700);
		assert.equal(widths[1], 288);
		assert.equal(widths.reduce((s, w) => s + w, 0) + 12, 1000);
	});

	it("falls back to FALLBACK_STRIP_WIDTH for a non-finite strip width", () => {
		assert.deepEqual(fillStripWidths([col("a", ["1"])], Number.NaN), [FALLBACK_STRIP_WIDTH]);
		assert.deepEqual(fillStripWidths([col("a", ["1"])], Number.POSITIVE_INFINITY), [FALLBACK_STRIP_WIDTH]);
	});

	it("returns an empty list for zero columns", () => {
		assert.deepEqual(fillStripWidths([], 1200), []);
	});
});

describe("widthFromPointer", () => {
	it("moves the divider by the pointer delta", () => {
		assert.deepEqual(widthFromPointer(500, 100, 160, 500), { width: 560, neighbourWidth: 440 });
	});

	it("clamps both the resized column and its neighbour to >=240", () => {
		const low = widthFromPointer(500, 100, -1000, 500);
		assert.equal(low.width, 240);
		assert.equal(low.neighbourWidth, 760);
		const high = widthFromPointer(500, 100, 1000, 500);
		assert.equal(high.width, 760);
		assert.equal(high.neighbourWidth, 240);
		assert.ok(low.neighbourWidth >= 240 && high.neighbourWidth >= 240);
	});

	it("tolerates non-finite input without producing NaN", () => {
		const result = widthFromPointer(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
		assert.ok(Number.isFinite(result.width) && result.width >= 240);
		assert.ok(Number.isFinite(result.neighbourWidth) && result.neighbourWidth >= 240);
	});
});
