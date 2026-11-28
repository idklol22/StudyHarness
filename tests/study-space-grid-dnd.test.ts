/** 01-T156 — cross-row drops in the new pointer DnD contract (node:test). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyDrop,
	dropTargetAt,
	type DndGeometry,
	type DragSource,
} from "../src/core/study-space/dnd.ts";
import {
	assertLayoutInvariant,
	columnTileIds,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { columnsInRow, rowForTile } from "../src/core/study-space/grid.ts";

const rect = (left: number, top: number, right: number, bottom: number) => ({
	left, top, right, bottom, width: right - left, height: bottom - top,
});
const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const col = (id: string, ids: string[], rowId: string): Column => ({
	id, width: "half", split: 0.5, rowId,
	groups: [{ id: `g-${id}`, tabIds: ids, activeTabId: ids[0]! }],
});
const state = (): StudySpaceState => ({
	columns: [col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
	rows: [{ id: "row-1" }, { id: "row-2" }],
	tiles: { a: tile("a"), b: tile("b") },
	focusedTileId: "a",
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});
const geometry = (): DndGeometry => {
	const column = (id: string, x: number, y: number, ids: string[], groupId: string) => ({
		id, index: 0, rect: rect(x, y, x + 400, y + 300),
		groups: [{
			id: groupId,
			rect: rect(x, y, x + 400, y + 300),
			tabBar: rect(x, y, x + 400, y + 30),
			tabs: ids.map((tabId, index) => ({
				id: tabId, rect: rect(x + index * 100, y, x + index * 100 + 100, y + 30),
			})),
		}],
	});
	const row1 = rect(0, 0, 1000, 300);
	const row2 = rect(0, 400, 1000, 700);
	return {
		strip: rect(0, 0, 1000, 700),
		columns: [column("col-1", 0, 0, ["a"], "g-col-1")],
		rows: [
			{ id: "row-1", strip: row1, columns: [column("col-1", 0, 0, ["a"], "g-col-1")] },
			{ id: "row-2", strip: row2, columns: [column("col-2", 0, 400, ["b"], "g-col-2")] },
		],
	};
};
const windowSource: DragSource = { kind: "window", groupId: "g-col-1" };

describe("T156 — cross-row drops in DndGeometry", () => {
	it("a tab-bar drop in another row carries the target row id", () => {
		const target = dropTargetAt(geometry(), { x: 25, y: 410 }, windowSource);
		assert.deepEqual(target, {
			kind: "tabbar", groupId: "g-col-2", index: 0, rowId: "row-2",
			marker: rect(0, 400, 2, 430),
		});
	});

	it("a gap at the start/end of another row is row-local", () => {
		const start = dropTargetAt(geometry(), { x: 0, y: 500 }, windowSource);
		assert.equal(start.kind, "gap");
		if (start.kind === "gap") {
			assert.equal(start.columnIndex, 0);
			assert.equal(start.rowId, "row-2");
		}
		// A row with no columns accepts a gap at its start.
		const empty = geometry();
		(empty.rows as { id: string; strip: ReturnType<typeof rect>; columns: [] }[])[1] = { id: "row-2", strip: rect(0, 400, 1000, 700), columns: [] };
		const gap = dropTargetAt(empty, { x: 20, y: 500 }, windowSource);
		assert.equal(gap.kind, "gap");
		if (gap.kind === "gap") assert.equal(gap.rowId, "row-2");
	});

	it("a drop between rows creates a new row", () => {
		const target = dropTargetAt(geometry(), { x: 100, y: 350 }, windowSource);
		assert.equal(target.kind, "row-edge");
		if (target.kind === "row-edge") {
			assert.equal(target.rowIndex, 0);
			assert.equal(target.marker.height, 2);
		}
	});

	it("legacy flat geometry keeps the single-strip behaviour", () => {
		const flat: DndGeometry = { strip: rect(0, 0, 1000, 300), columns: geometry().rows![0]!.columns };
		assert.equal(dropTargetAt(flat, { x: 50, y: 10 }, { kind: "tab", tabId: "b", fromGroupId: "g-col-2" }).kind, "tabbar");
	});
});

describe("T156 — applyDrop across rows", () => {
	it("a tab-bar target in another row joins that row's group", () => {
		const target = dropTargetAt(geometry(), { x: 50, y: 410 }, windowSource);
		const next = applyDrop(state(), windowSource, target);
		assert.equal(rowForTile(next, "a"), "row-2");
		assert.deepEqual(columnTileIds(columnsInRow(next, "row-2")[0]!), ["b", "a"]);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("a gap in another row creates a column there", () => {
		const geo = geometry();
		(geo.rows as { id: string; strip: ReturnType<typeof rect>; columns: [] }[])[1] = { id: "row-2", strip: rect(0, 400, 1000, 700), columns: [] };
		const target = dropTargetAt(geo, { x: 20, y: 500 }, windowSource);
		const next = applyDrop(state(), windowSource, target);
		assert.equal(rowForTile(next, "a"), "row-2");
		assert.equal(columnsInRow(next, "row-2").length, 2, "the gap adds a column beside the existing row-2 column");
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("a row-edge drop moves the whole window into a new row", () => {
		const target = dropTargetAt(geometry(), { x: 100, y: 350 }, windowSource);
		const next = applyDrop(state(), windowSource, target);
		assert.equal(next.rows?.length, 2, "the emptied source row is pruned");
		assert.equal(rowForTile(next, "a"), "row-3");
		assert.equal(rowForTile(next, "b"), "row-2");
		assert.deepEqual(assertLayoutInvariant(next), []);
	});
});
