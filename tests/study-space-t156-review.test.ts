/**
 * Review fixes for 01-T156 — pure regressions for the overview/grid half:
 * row-local column edges land in the right row band and the marker is drawn
 * from that band (not a global box index or the last row's box).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	assertLayoutInvariant,
	columnTileIds,
	emptyStudySpace,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import {
	overviewBoxes,
	overviewBoxHeight,
	overviewDropAction,
	overviewMarkerFor,
	overviewTarget,
} from "../src/core/study-space/overview.ts";
import { columnsInRow } from "../src/core/study-space/grid.ts";

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const col = (id: string, ids: string[], rowId: string): Column => ({
	id, width: "half", split: 0.5, rowId,
	groups: [{ id: `g-${id}`, tabIds: ids, activeTabId: ids[0]! }],
});
const stateOf = (columns: Column[], rowIds: string[], tileIds: string[]): StudySpaceState => ({
	...emptyStudySpace(),
	columns,
	rows: rowIds.map((id) => ({ id })),
	tiles: Object.fromEntries(tileIds.map((id) => [id, tile(id)])),
	focusedTileId: tileIds[0] ?? null,
});

describe("review 2 — the new-row marker uses theme tokens", () => {
	it("dndRowEdge paints a var(--color-ring) line", () => {
		const css = readFileSync(
			new URL("../components/study-space/study-space.module.css", import.meta.url), "utf8",
		);
		assert.match(css, /\.dndRowEdge\s*\{[^}]*background:\s*var\(--color-ring\)/);
	});
});

describe("review 4 — overview column edges are row-local", () => {
	it("a lower row's edge reports a row-local slot and its column/before-after identity", () => {
		// Row 1 has one box, row 2 has two: a global box index would be 2 for
		// col-3, but its slot inside row 2 is 1.
		const state = stateOf(
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2"), col("col-3", ["c"], "row-2")],
			["row-1", "row-2"], ["a", "b", "c"],
		);
		const boxes = overviewBoxes(state, 480, 400, 12);
		const band = boxes.filter((box) => box.rowId === "row-2");
		assert.equal(band.length, 2);
		const point = (box: (typeof boxes)[number], dx: number) => ({
			x: box.x + dx, y: box.tabs[0]!.y + 5,
		});

		const atStart = overviewTarget(point(band[1]!, 2), boxes);
		assert.deepEqual(atStart, {
			type: "column-edge", index: 1, rowId: "row-2", columnId: "col-3", edge: "before",
		});
		const atEnd = overviewTarget(point(band[1]!, band[1]!.w - 2), boxes);
		assert.deepEqual(atEnd, {
			type: "column-edge", index: 2, rowId: "row-2", columnId: "col-3", edge: "after",
		});
	});

	it("a tile dropped at the start of another row lands before that row's column", () => {
		const state = stateOf(
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["row-1", "row-2"], ["a", "b"],
		);
		const boxes = overviewBoxes(state, 480, 400, 12);
		const row2 = boxes.find((box) => box.rowId === "row-2")!;
		const start = overviewTarget({ x: row2.x + 2, y: row2.tabs[0]!.y + 5 }, boxes);
		assert.equal(start.type, "column-edge");
		if (start.type !== "column-edge") return;

		const action = overviewDropAction(state, "a", start);
		assert.deepEqual(action, {
			type: "moveTileToRow", id: "a", toRowId: "row-2",
			columnId: "col-2", newColumn: true, insertBefore: true,
		});
		const next = studySpaceReducer(state, action);
		assert.deepEqual(columnsInRow(next, "row-2").map((column) => columnTileIds(column)), [["a"], ["b"]]);
		assert.deepEqual(assertLayoutInvariant(next), []);

		const end = overviewTarget({ x: row2.x + row2.w - 2, y: row2.tabs[0]!.y + 5 }, boxes);
		assert.equal(end.type, "column-edge");
		if (end.type !== "column-edge") return;
		const after = studySpaceReducer(state, overviewDropAction(state, "a", end));
		assert.deepEqual(columnsInRow(after, "row-2").map((column) => columnTileIds(column)), [["b"], ["a"]]);
	});

	it("an edge marker uses the target row's own x, y and height", () => {
		const state = stateOf(
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2"), col("col-3", ["c"], "row-3")],
			["row-1", "row-2", "row-3"], ["a", "b", "c"],
		);
		const boxes = overviewBoxes(state, 480, 400, 12);
		const [row1, row2, row3] = boxes;
		assert.ok((row2!.y ?? 0) > (row1!.y ?? 0) && (row3!.y ?? 0) > (row2!.y ?? 0),
			"three distinct row bands");

		const atStart = overviewTarget({ x: row2!.x + 2, y: row2!.tabs[0]!.y + 5 }, boxes);
		const startMarker = overviewMarkerFor(atStart, boxes);
		assert.deepEqual(startMarker, {
			kind: "edge", x: row2!.x, y: row2!.y ?? 0,
			w: 2, h: Math.max(1, overviewBoxHeight(row2!) - (row2!.y ?? 0)),
		});
		assert.notEqual(startMarker!.y, row3!.y, "not drawn in the last row's band");

		const atEnd = overviewTarget({ x: row2!.x + row2!.w - 2, y: row2!.tabs[0]!.y + 5 }, boxes);
		const endMarker = overviewMarkerFor(atEnd, boxes);
		assert.equal(endMarker!.x, row2!.x + row2!.w, "x is the target column's trailing edge");
		assert.equal(endMarker!.y, row2!.y ?? 0);
	});

	it("a legacy flat drop keeps its original marker and action shapes", () => {
		const state = stateOf([col("col-1", ["a"], "row-1")], ["row-1"], ["a"]);
		const boxes = overviewBoxes(state, 480, 400, 12);
		const legacy = { type: "column-edge" as const, index: 1 };
		assert.deepEqual(overviewMarkerFor(legacy, boxes), {
			kind: "edge", x: boxes[0]!.x + boxes[0]!.w,
			y: boxes[0]!.y ?? 0,
			w: 2, h: Math.max(1, overviewBoxHeight(boxes[0]!) - (boxes[0]!.y ?? 0)),
		});
		assert.deepEqual(overviewDropAction(state, "a", legacy), {
			type: "moveTile", id: "a", toColumnId: "col-1", newColumn: true,
		}, "no columnId/edge: the legacy clamped-index rule is unchanged");
	});
});
