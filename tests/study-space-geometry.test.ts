/** T125 — pure strip geometry (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	dropTargetFromPoint,
	scrollLeftForDrag,
	type ColumnBox,
	type Rect,
	type TileBox,
} from "../src/core/study-space/geometry.ts";

const rect = (left: number, top: number, right: number, bottom: number): Rect => ({
	left, top, right, bottom, width: right - left, height: bottom - top,
});

const columns: ColumnBox[] = [
	{ id: "col-1", rect: rect(100, 50, 400, 450) },
	{ id: "col-2", rect: rect(460, 50, 760, 450) },
];
const tiles: TileBox[] = [
	{ id: "a", rect: rect(100, 50, 400, 248) },
	{ id: "b", rect: rect(100, 258, 400, 450) },
	{ id: "c", rect: rect(460, 50, 760, 450) },
];

describe("dropTargetFromPoint", () => {
	it("detects the left edge within 24 px", () => {
		const target = dropTargetFromPoint({ x: 110, y: 200 }, columns, tiles);
		assert.equal(target?.kind, "edge");
		assert.equal(target?.columnId, "col-1");
	});

	it("detects the right edge within 24 px", () => {
		const target = dropTargetFromPoint({ x: 390, y: 200 }, columns, tiles);
		assert.equal(target?.kind, "edge");
		assert.equal(target?.columnId, "col-1");
	});

	it("does not treat points further in as edges", () => {
		assert.notEqual(dropTargetFromPoint({ x: 130, y: 200 }, columns, tiles)?.kind, "edge");
	});

	it("detects the upper and lower bands of a tile's middle 60% as stack targets", () => {
		// Tile a spans y 50..248: middle 60% is 89.6..208.4.
		const above = dropTargetFromPoint({ x: 250, y: 120 }, columns, tiles);
		assert.equal(above?.kind, "stack");
		assert.equal(above?.tileId, "a");
		if (above?.kind === "stack") assert.equal(above.before, true);

		const below = dropTargetFromPoint({ x: 250, y: 180 }, columns, tiles);
		assert.equal(below?.kind, "stack");
		assert.equal(below?.tileId, "a");
		if (below?.kind === "stack") assert.equal(below.before, false);

		// The top/bottom 20% bands are not stack targets.
		assert.notEqual(dropTargetFromPoint({ x: 250, y: 70 }, columns, tiles)?.kind, "stack");
		assert.notEqual(dropTargetFromPoint({ x: 250, y: 240 }, columns, tiles)?.kind, "stack");
	});

	it("reports the column background between columns with a thin insertion line", () => {
		const target = dropTargetFromPoint({ x: 430, y: 400 }, columns, tiles);
		assert.equal(target?.kind, "background");
		assert.equal(target?.columnId, "col-1");
		// A plain background drop is a thin insertion line at the nearest edge,
		// never a translucent phantom column outline.
		assert.ok(target && target.kind === "background" && target.marker.width === 0);
		assert.ok(target && target.kind === "background" && target.marker.height > 0);
	});

	it("returns null when there are no columns", () => {
		assert.equal(dropTargetFromPoint({ x: 100, y: 100 }, [], []), null);
	});
});

describe("scrollLeftForDrag", () => {
	it("dragging left increases scrollLeft and dragging right decreases it", () => {
		assert.equal(scrollLeftForDrag(100, 500, 400, 1000), 200);
		assert.equal(scrollLeftForDrag(100, 500, 600, 1000), 0);
	});

	it("clamps to [0, max] and tolerates non-finite input", () => {
		assert.equal(scrollLeftForDrag(100, 500, -1000, 300), 300);
		assert.equal(scrollLeftForDrag(100, Number.NaN, 400, 300), 100);
		assert.equal(scrollLeftForDrag(100, 500, 400, Number.NaN), 0);
	});
});
