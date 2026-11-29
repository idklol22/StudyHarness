/** 02-T141 — pure empty-column pruning + strip fill maths (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	absorbEmptyColumns,
	FALLBACK_STRIP_WIDTH,
	fillStripWidths,
	widthFromFreePointer,
	widthFromLeftPointer,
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

	it("respects dragged pxWidths exactly instead of growing to fill the strip", () => {
		// FIX QRESIZE: once a divider has been dragged, pxWidth is authoritative.
		const widths = fillStripWidths([
			col("a", ["1"], { pxWidth: 300 }),
			col("b", ["2"], { pxWidth: 300 }),
			col("c", ["3"], { pxWidth: 300 }),
		], 1200);
		assert.deepEqual(widths, [300, 300, 300]);
	});

	it("a dragged lone column keeps its exact width", () => {
		assert.deepEqual(fillStripWidths([col("a", ["1"], { pxWidth: 500 })], 1200), [500]);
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

	it("five half-width columns on a 1200px strip keep their natural widths and scroll", () => {
		// available = 1200 - 4*12 = 1152; each half takes 576, totalling
		// 2880 + 48 > 1200. Nothing is squeezed to make them all fit.
		const columns = Array.from({ length: 5 }, (_, i) => col(`c${i}`, [`t${i}`], { width: "half" }));
		const widths = fillStripWidths(columns, 1200);
		assert.deepEqual(widths, [576, 576, 576, 576, 576]);
		assert.ok(widths.reduce((s, w) => s + w, 0) + 12 * 4 > 1200);
	});

	it("grows two third-width columns to fill the strip", () => {
		const widths = fillStripWidths([
			col("a", ["1"], { width: "third" }),
			col("b", ["2"], { width: "third" }),
		], 1200);
		assert.deepEqual(widths, [594, 594]);
		assert.equal(widths.reduce((s, w) => s + w, 0) + 12, 1200);
	});

	it("keeps full-width naturals on a too-narrow strip and scrolls", () => {
		// available = 700 - 2*12 = 676. Each full column's natural width is
		// 676, so the strip scrolls rather than shrinking them.
		const widths = fillStripWidths([
			col("a", ["1"]), col("b", ["2"]), col("c", ["3"]),
		], 700);
		assert.deepEqual(widths, [676, 676, 676]);
		assert.ok(widths.reduce((s, w) => s + w, 0) + 12 * 2 > 700);
	});

	it("floors fraction-derived naturals at 240px before scrolling", () => {
		const widths = fillStripWidths([
			col("a", ["1"], { width: "third" }),
			col("b", ["2"], { width: "third" }),
			col("c", ["3"], { width: "third" }),
		], 700);
		assert.deepEqual(widths, [240, 240, 240]);
	});

	it("keeps every natural width on overflow, including fraction-derived columns", () => {
		// strip 1000, gap 12 -> available 988. exact a=700, b(third) natural
		// 988/3. Together they overflow, so b is NOT squeezed to 288.
		const widths = fillStripWidths([
			col("a", ["1"], { pxWidth: 700 }),
			col("b", ["2"], { width: "third" }),
		], 1000);
		assert.equal(widths[0], 700);
		assert.ok(Math.abs(widths[1]! - 988 / 3) < 1e-6);
		assert.ok(widths.reduce((s, w) => s + w, 0) + 12 > 1000);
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

describe("widthFromFreePointer", () => {
	it("follows the pointer with no partner to trade with", () => {
		assert.equal(widthFromFreePointer(500, 100, 160), 560);
		assert.equal(widthFromFreePointer(500, 100, 40), 440);
	});

	it("never drops below the 240px floor and tolerates non-finite input", () => {
		assert.equal(widthFromFreePointer(500, 100, -1000), 240);
		const value = widthFromFreePointer(Number.NaN, Number.NaN, Number.NaN);
		assert.ok(Number.isFinite(value) && value >= 240);
	});
});

describe("widthFromLeftPointer", () => {
	it("trades pixels with the left neighbour: dragging right narrows this column", () => {
		assert.deepEqual(widthFromLeftPointer(500, 100, 160, 500), { width: 440, leftNeighbourWidth: 560 });
		assert.deepEqual(widthFromLeftPointer(500, 100, 40, 500), { width: 560, leftNeighbourWidth: 440 });
	});

	it("clamps both this column and its left neighbour to >=240", () => {
		const right = widthFromLeftPointer(500, 100, 1000, 500);
		assert.equal(right.width, 240);
		assert.equal(right.leftNeighbourWidth, 760);
		const left = widthFromLeftPointer(500, 100, -1000, 500);
		assert.equal(left.width, 760);
		assert.equal(left.leftNeighbourWidth, 240);
	});

	it("tolerates non-finite input without producing NaN", () => {
		const result = widthFromLeftPointer(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
		assert.ok(Number.isFinite(result.width) && result.width >= 240);
		assert.ok(Number.isFinite(result.leftNeighbourWidth) && result.leftNeighbourWidth >= 240);
	});
});
