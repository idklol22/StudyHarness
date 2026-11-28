/** 01-T147 — pure row/grid rules (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertLayoutInvariant,
	columnTileIds,
	emptyStudySpace,
	parseStudySpace,
	readingOrder,
	serializeStudySpace,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import {
	columnsInRow,
	gridDropAction,
	gridKeyFor,
	gridReadingOrder,
	nextRowId,
	pruneEmptyRows,
	rowForTile,
	rowPagingIndex,
	rowsOf,
} from "../src/core/study-space/grid.ts";
import { overviewBoxes, overviewTarget, type OverviewColumnBox } from "../src/core/study-space/overview.ts";

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const col = (id: string, tabIds: string[], rowId?: string): Column => ({
	id,
	width: "full",
	groups: tabIds.length ? [{ id: `g-${id}`, tabIds: [...tabIds], activeTabId: tabIds[0]! }] : [],
	split: 0.5,
	...(rowId ? { rowId } : {}),
});
const stateOf = (
	rows: Array<{ id: string; scratch?: boolean }>,
	columns: Column[],
	tileIds: string[],
	focusedTileId: string | null = null,
): StudySpaceState => ({
	...emptyStudySpace(),
	rows,
	columns,
	tiles: Object.fromEntries(tileIds.map((id) => [id, tile(id)])),
	focusedTileId,
});
const ids = (s: StudySpaceState) => s.columns.map((column) => column.id);

describe("rows and helpers", () => {
	it("emptyStudySpace starts with one scratch base row and a tagged column", () => {
		const s = emptyStudySpace();
		assert.deepEqual(s.rows, [{ id: "row-1", scratch: true }]);
		assert.equal(s.columns[0]!.rowId, "row-1");
		assert.deepEqual(rowsOf(s), [{ id: "row-1", scratch: true }]);
	});

	it("a legacy state without rows/column.rowId defaults to the base row", () => {
		const legacy = stateOf([], [col("col-1", ["a"])], ["a"]);
		delete legacy.rows;
		assert.deepEqual(rowsOf(legacy), [{ id: "row-1" }]);
		assert.deepEqual(columnsInRow(legacy, "row-1").map((c) => c.id), ["col-1"]);
		assert.equal(rowForTile(legacy, "a"), "row-1");
		assert.equal(nextRowId(rowsOf(legacy)), "row-2");
	});

	it("gridReadingOrder walks rows, columns, groups then floats last", () => {
		const s = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b", "c"], "row-2")],
			["a", "b", "c", "f"],
		);
		s.floating = { f: { x: 0, y: 0, width: 300, height: 240, z: 1 } };
		assert.deepEqual(gridReadingOrder(s), ["a", "b", "c", "f"]);
		assert.deepEqual(readingOrder(s), gridReadingOrder(s));
		assert.equal(rowForTile(s, "c"), "row-2");
	});
});

describe("addRow / removeRow", () => {
	it("adds an empty trailing scratch row without a phantom column", () => {
		const s0 = stateOf([{ id: "row-1" }], [col("col-1", ["a"])], ["a"]);
		const s1 = studySpaceReducer(s0, { type: "addRow" });
		assert.deepEqual(s1.rows, [{ id: "row-1" }, { id: "row-2", scratch: true }]);
		assert.deepEqual(ids(s1), ["col-1"], "no column is created");
		assert.deepEqual(columnsInRow(s1, "row-2"), []);
	});

	it("inserts after atIndex and moves a tile into the new row in the same action", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a", "c"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b", "c"],
		);
		const inserted = studySpaceReducer(s0, { type: "addRow", atIndex: 0, tileId: "a" });
		assert.deepEqual(inserted.rows?.map((row) => row.id), ["row-1", "row-3", "row-2"]);

		const moved = studySpaceReducer(s0, { type: "addRow", tileId: "a" });
		assert.deepEqual(moved.rows?.map((row) => row.id), ["row-1", "row-2", "row-3"]);
		assert.deepEqual(columnsInRow(moved, "row-3").flatMap((column) => columnTileIds(column)), ["a"]);
		assert.equal(moved.rows?.find((row) => row.id === "row-3")?.scratch, undefined, "scratch cleared");
	});

	it("removeRow is a no-op for the only row or a non-empty row", () => {
		const one = emptyStudySpace();
		assert.equal(studySpaceReducer(one, { type: "removeRow", rowId: "row-1" }), one);
		const s0 = stateOf([{ id: "row-1" }, { id: "row-2" }], [col("col-1", ["a"], "row-1")], ["a"]);
		assert.equal(studySpaceReducer(s0, { type: "removeRow", rowId: "row-1" }), s0, "row with tiles stays");
		const removed = studySpaceReducer(s0, { type: "removeRow", rowId: "row-2" });
		assert.deepEqual(removed.rows, [{ id: "row-1" }]);
	});
});

describe("moveTileToRow and automatic pruning", () => {
	it("moves a tile into the target row and keeps column ids globally unique", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a", "c"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b", "c"],
		);
		const s1 = studySpaceReducer(s0, { type: "moveTileToRow", id: "a", toRowId: "row-2", columnId: "col-2" });
		assert.deepEqual(columnsInRow(s1, "row-2").flatMap((column) => columnTileIds(column)), ["b", "a"]);
		assert.equal(s1.columns.length, new Set(ids(s1)).size, "one id per column");
		assert.ok(s1.activeGroupId, "active group follows the destination");
		assert.deepEqual(assertLayoutInvariant(s1), []);
	});

	it("creates a new column in the target row when asked", () => {
		const s0 = stateOf([{ id: "row-1" }, { id: "row-2" }], [col("col-1", ["a"], "row-1")], ["a"]);
		const s1 = studySpaceReducer(s0, { type: "moveTileToRow", id: "a", toRowId: "row-2", newColumn: true });
		assert.deepEqual(columnsInRow(s1, "row-2").flatMap((column) => columnTileIds(column)), ["a"]);
		assert.equal(s1.columns[0]!.id, "col-2");
	});

	it("prunes a middle row that loses its last tile", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }, { id: "row-3" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2"), col("col-3", ["c"], "row-3")],
			["a", "b", "c"],
		);
		const s1 = studySpaceReducer(s0, { type: "moveTileToRow", id: "b", toRowId: "row-1" });
		assert.deepEqual(s1.rows?.map((row) => row.id), ["row-1", "row-3"]);
		assert.deepEqual(ids(s1), ["col-1", "col-3"]);
	});

	it("retains one trailing scratch row after closing the last tile", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2", scratch: true }],
			[col("col-1", ["a"], "row-1")],
			["a"],
		);
		const s1 = studySpaceReducer(s0, { type: "close", id: "a" });
		assert.deepEqual(s1.rows, [{ id: "row-2", scratch: true }]);
		assert.deepEqual(ids(s1), ["col-1"]);
		const s2 = pruneEmptyRows(s1);
		assert.equal(s2, s1, "pruning an already-clean state is a no-op");
	});
});

describe("row-scoped column moves", () => {
	it("moveColumn clamps inside the source row and never crosses rows", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-1"), col("col-3", ["c"], "row-2")],
			["a", "b", "c"],
		);
		const s1 = studySpaceReducer(s0, { type: "moveColumn", columnId: "col-1", toIndex: 99 });
		assert.deepEqual(ids(s1), ["col-2", "col-1", "col-3"]);
		assert.equal(columnsInRow(s1, "row-2")[0]!.id, "col-3");
		assert.equal(studySpaceReducer(s0, { type: "moveColumn", columnId: "col-2", toIndex: 1 }), s0);
	});

	it("moveFocusedColumn stops at the source row edge", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b"],
			"a",
		);
		assert.equal(studySpaceReducer(s0, { type: "moveFocusedColumn", direction: -1 }), s0);
		const s1 = studySpaceReducer(s0, { type: "moveFocusedColumn", direction: 1 });
		assert.deepEqual(ids(s1), ["col-1", "col-2"], "one column per row cannot move");
	});
});

describe("row focus", () => {
	const s0 = () => stateOf(
		[{ id: "row-1" }, { id: "row-2" }],
		[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-1"), col("col-3", ["c"], "row-2"), col("col-4", ["d"], "row-2")],
		["a", "b", "c", "d"],
		"b", // column index 1 in row-1 → nearest column in row-2 is col-4
	);

	it("moveFocusRow focuses the nearest-column tile in the adjacent row", () => {
		const base = s0();
		const down = studySpaceReducer(base, { type: "moveFocusRow", direction: 1 });
		assert.equal(down.focusedTileId, "d");
		const up = studySpaceReducer({ ...base, focusedTileId: "c" }, { type: "moveFocusRow", direction: -1 });
		assert.equal(up.focusedTileId, "a");
		assert.equal(studySpaceReducer(base, { type: "moveFocusRow", direction: -1 }), base, "no-op at the edge");
	});

	it("moveFocusedTileRow moves the focused tile into the same column index", () => {
		const s1 = studySpaceReducer(s0(), { type: "moveFocusedTileRow", direction: 1 });
		assert.deepEqual(columnsInRow(s1, "row-2").flatMap((column) => columnTileIds(column)), ["c", "d", "b"]);
		assert.deepEqual(assertLayoutInvariant(s1), []);
	});

	it("Ctrl+Shift+Down moves the focused tile into the trailing scratch row", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2", scratch: true }],
			[col("col-1", ["a"], "row-1")],
			["a"],
			"a",
		);
		const moved = studySpaceReducer(s0, { type: "moveFocusedTileRow", direction: 1 });
		assert.equal(rowForTile(moved, "a"), "row-2");
		assert.deepEqual(columnsInRow(moved, "row-2").flatMap(columnTileIds), ["a"]);
		assert.deepEqual(assertLayoutInvariant(moved), []);
		// Focus-only navigation still skips the empty row: there is no tile to focus.
		assert.equal(studySpaceReducer(s0, { type: "moveFocusRow", direction: 1 }), s0);
	});
});

describe("review fixes: reachable empty rows and stacked cross-row drops", () => {
	it("open after addRow lands in the new trailing row", () => {
		const s0 = stateOf([{ id: "row-1" }], [col("col-1", ["a"], "row-1")], ["a"], "a");
		const added = studySpaceReducer(s0, { type: "addRow" });
		assert.equal(added.focusedTileId, null, "focus cleared so the next open targets the new row");
		const opened = studySpaceReducer(added, { type: "open", tile: tile("b") });
		assert.equal(rowForTile(opened, "b"), "row-2");
		assert.deepEqual(columnsInRow(opened, "row-2").flatMap(columnTileIds), ["b"]);
		assert.deepEqual(assertLayoutInvariant(opened), []);
	});

	it("a cross-row drop onto a tile joins its group instead of adding a stacked level", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b"],
		);
		const action = gridDropAction(s0, "a", {
			type: "tile", columnId: "col-2", groupId: "g-col-2", tileId: "b", edge: "after", rowId: "row-2",
		}, "row-1");
		assert.equal(action.type, "moveTileToRow");
		if (action.type !== "moveTileToRow") return;
		assert.equal(action.groupId, "g-col-2");
		const s1 = studySpaceReducer(s0, action);
		assert.equal(s1.columns.length, 1, "the emptied source column is pruned");
		assert.deepEqual(s1.columns[0]!.groups.map((group) => group.tabIds), [["b", "a"]]);
		assert.deepEqual(assertLayoutInvariant(s1), []);
	});

	it("moveTileToRow with an unknown group id still creates a fresh group", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b"],
		);
		const s1 = studySpaceReducer(s0, {
			type: "moveTileToRow", id: "a", toRowId: "row-2", columnId: "col-2", groupId: "missing",
		});
		assert.equal(s1.columns[0]!.groups.length, 2);
		assert.deepEqual(assertLayoutInvariant(s1), []);
	});

	it("overviewBoxes lays out row bands and hit-tests stay in their own band", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b"],
		);
		const boxes = overviewBoxes(s0, 400, 400);
		assert.deepEqual(boxes.map((box) => box.rowId), ["row-1", "row-2"]);
		assert.deepEqual(boxes.map((box) => box.x), [0, 0], "x resets per row");
		assert.ok((boxes[1]!.y ?? 0) > 0, "later rows get a y offset");
		assert.ok(boxes[1]!.tabs[0]!.y > boxes[0]!.tabs[0]!.y);
		const drop = overviewTarget({ x: 100, y: boxes[1]!.tabs[0]!.y! + 5 }, boxes);
		assert.equal(drop.type, "tile");
		if (drop.type === "tile") assert.equal(drop.rowId, "row-2");
	});
});

describe("gridKeyFor", () => {
	it("maps all four arrows, with shift promoting to a move", () => {
		assert.deepEqual(gridKeyFor("ArrowLeft", false), { axis: "column", direction: -1, move: false });
		assert.deepEqual(gridKeyFor("arrowright", false), { axis: "column", direction: 1, move: false });
		assert.deepEqual(gridKeyFor("ArrowLeft", true), { axis: "column", direction: -1, move: true });
		assert.deepEqual(gridKeyFor("arrowright", true), { axis: "column", direction: 1, move: true });
		assert.deepEqual(gridKeyFor("ArrowUp", false), { axis: "row", direction: -1, move: false });
		assert.deepEqual(gridKeyFor("arrowdown", false), { axis: "row", direction: 1, move: false });
		assert.deepEqual(gridKeyFor("ArrowUp", true), { axis: "row", direction: -1, move: true });
		assert.deepEqual(gridKeyFor("ArrowDown", true), { axis: "row", direction: 1, move: true });
		assert.equal(gridKeyFor("Enter", false), null);
	});
});

describe("overview row drops and persistence", () => {
	it("a tile drop on a box in another row becomes moveTileToRow", () => {
		const s0 = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-2")],
			["a", "b"],
		);
		const boxes: OverviewColumnBox[] = [{
			columnId: "col-2", groupId: "g-col-2", rowId: "row-2", x: 0, w: 200,
			tabs: [{ tileId: "b", x: 0, y: 0, w: 120, h: 20 }], tiles: [{ tileId: "b", x: 0, y: 0, w: 120, h: 20 }],
		}];
		const drop = overviewTarget({ x: 100, y: 10 }, boxes);
		assert.equal(drop.type, "tile");
		if (drop.type !== "tile") return;
		const s1 = studySpaceReducer(s0, { type: "overviewDrop", id: "a", drop });
		assert.deepEqual(columnsInRow(s1, "row-2").flatMap((column) => columnTileIds(column)), ["b", "a"]);
		assert.deepEqual(assertLayoutInvariant(s1), []);
	});

	it("v1 records (no rows/rowId) parse to the base row and round-trip", () => {
		const v1 = JSON.stringify({
			columns: [{ id: "col-1", width: "half", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.4 }],
			tiles: { a: { id: "a", kind: "pdf", subjectId: "s1", title: "A" } },
			focusedTileId: "a",
		});
		const parsed = parseStudySpace(v1);
		assert.deepEqual(parsed.rows, [{ id: "row-1" }]);
		assert.equal(parsed.columns[0]!.rowId, "row-1");
		assert.deepEqual(assertLayoutInvariant(parsed), []);
		const json = JSON.parse(serializeStudySpace(parsed));
		assert.deepEqual(json.rows, [{ id: "row-1" }]);
		assert.equal(json.columns[0].rowId, "row-1");
		assert.deepEqual(parseStudySpace(serializeStudySpace(parsed)), parsed);
	});

	it("drops duplicate/invalid rows and remaps unknown column row ids", () => {
		const raw = JSON.stringify({
			rows: [{ id: "row-1" }, { id: "row-1" }, { id: "" }, { id: "row-2", scratch: true }],
			columns: [{ id: "col-1", width: "full", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.5, rowId: "nope" }],
			tiles: { a: { id: "a", kind: "note", subjectId: "s1", title: "A" } },
		});
		const parsed = parseStudySpace(raw);
		assert.deepEqual(parsed.rows, [{ id: "row-1" }, { id: "row-2", scratch: true }]);
		assert.equal(parsed.columns[0]!.rowId, "row-1", "unknown row remapped to base row");
		assert.deepEqual(assertLayoutInvariant(parsed), []);
	});

	it("assertLayoutInvariant rejects duplicate row ids and unknown column rows", () => {
		const s = stateOf([{ id: "row-1" }, { id: "row-1" }], [col("col-1", ["a"], "row-9")], ["a"]);
		const errors = assertLayoutInvariant(s);
		assert.ok(errors.some((error) => error.includes("duplicate row id")));
		assert.ok(errors.some((error) => error.includes("unknown rowId")));
	});
});

describe("row-aware horizontal paging", () => {
	it("pages among the focused row's own columns", () => {
		const s = stateOf(
			[{ id: "row-1" }, { id: "row-2" }],
			[
				col("col-1", ["a"], "row-1"), col("col-2", ["b"], "row-1"), col("col-3", ["c"], "row-1"),
				col("col-4", ["d"], "row-2"), col("col-5", ["e"], "row-2"),
			],
			["a", "b", "c", "d", "e"],
			"e", // focused in the SECOND row
		);
		assert.equal(rowForTile(s, "e"), "row-2");
		assert.equal(rowPagingIndex(s, "row-2", 1), 1, "row 2 advances within its two columns");
		assert.equal(rowPagingIndex(s, "row-2", -1), 0);
		assert.equal(rowPagingIndex(s, "row-1", 1), 0, "row 1 starts from its own focus, not row 2's");
		assert.equal(rowPagingIndex(s, "row-3", 1), -1, "unknown rows have no slot");
	});
});
