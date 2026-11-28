/** T125 — the study-space column/stack layout rules (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds,COLUMN_CYCLE,
	COLUMN_FRACTIONS,
	emptyStudySpace,
	readStudySpace,
	serializeStudySpace,
	studySpaceReducer,
	visibleContext,
	writeStudySpace,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { STUDY_SPACE_STORAGE_KEY } from "../src/core/study-space/layout.ts";
import { followUpOpenAction } from "../src/core/study-space/shortcuts.ts";

const tile = (id: string, extra: Partial<TileRef> = {}): TileRef => ({
	id,
	kind: "pdf",
	subjectId: "s1",
	title: `Tile ${id}`,
	...extra,
});

const col = (id: string, tileIds: string[], width: Column["width"] = "full", split = 0.5): Column => ({
	id,
	width,
	groups: tileIds.length ? [{ id: `g-${id}`, tabIds: [...tileIds], activeTabId: tileIds[0]! }] : [],
	split,
	rowId: "row-1",
});

const state = (columns: Column[], tiles: TileRef[], focusedTileId: string | null = null): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
	focusedTileId,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});

describe("constants and emptyStudySpace", () => {
	it("has the four closure fractions and cycle", () => {
		assert.deepEqual(COLUMN_CYCLE, ["third", "half", "twothirds", "full"]);
		assert.deepEqual(COLUMN_FRACTIONS, { third: 1 / 3, half: 1 / 2, twothirds: 2 / 3, full: 1 });
	});

	it("starts with one empty half-width column and defaults (a lone column still fills the strip)", () => {
		const s = emptyStudySpace();
		assert.deepEqual(s.columns, [col("col-1", [], "half")]);
		assert.deepEqual(s.tiles, {});
		assert.equal(s.focusedTileId, null);
		assert.equal(s.filesWidth, 280);
		assert.equal(s.filesCollapsed, false);
		assert.equal(s.overviewOpen, false);
	});
});

describe("open", () => {
	it("opens a new tile in the last column and focuses by default", () => {
		const t = tile("a");
		const s0 = emptyStudySpace();
		const s1 = studySpaceReducer(s0, { type: "open", tile: t });
		assert.deepEqual(s1.columns, [{ id: "col-1", width: "half", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.5, rowId: "row-1" }]);
		assert.deepEqual(s1.tiles, { a: t });
		assert.equal(s1.focusedTileId, "a");
		assert.notEqual(s1, s0);
		assert.deepEqual(s0.columns, [col("col-1", [], "half")], "input untouched");
	});

	it("focuses an already-open tile instead of duplicating it", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", [])], [tile("a"), tile("b")], "b");
		const s1 = studySpaceReducer(s0, { type: "open", tile: tile("a", { title: "Changed" }) });
		assert.equal(s1.focusedTileId, "a");
		assert.deepEqual(s1.columns, [col("col-1", ["a"])], "empty columns are pruned on every action");
		assert.equal(s1.tiles.a, s0.tiles.a, "the stored tile object is not replaced");
	});

	it("honours focus:false on a duplicate open", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")], "a");
		assert.equal(studySpaceReducer(s0, { type: "open", tile: tile("a"), opts: { focus: false } }), s0);
	});

	it("newColumn inserts right of columnId without focusing when asked", () => {
		const s0 = state([col("col-1", ["a"]), col("col-3", [])], [tile("a")], "a");
		const t = tile("b");
		const s1 = studySpaceReducer(s0, { type: "open", tile: t, opts: { columnId: "col-1", newColumn: true, focus: false } });
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-1", "col-4"], "the empty target column is pruned");
		assert.deepEqual(columnTileIds(s1.columns[1]!), ["b"]);
		assert.equal(s1.focusedTileId, "a", "focus:false keeps the old focus");
	});

	it("newColumn with no columnId appends at the end", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")], "a");
		const s1 = studySpaceReducer(s0, { type: "open", tile: tile("b"), opts: { newColumn: true } });
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-1", "col-2"]);
		assert.deepEqual(columnTileIds(s1.columns[1]!), ["b"]);
	});

	it("opens into the focused tile's group as a new active tab", () => {
		const s0 = state([col("col-1", ["a", "b"]), col("col-2", [])], [tile("a"), tile("b")], "a");
		const s1 = studySpaceReducer(s0, { type: "open", tile: tile("c") });
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["a", "b", "c"]], "empty columns are pruned");
		assert.equal(s1.columns[0]!.groups[0]!.activeTabId, "c", "the new tab becomes active");
		assert.equal(s1.activeGroupId, "g-col-1");
	});

	it("a duplicate open with newColumn does not create a column", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")]);
		const s1 = studySpaceReducer(s0, { type: "open", tile: tile("a"), opts: { newColumn: true } });
		assert.deepEqual(s1.columns, s0.columns);
	});

	it("an unknown target column is a no-op", () => {
		const s0 = emptyStudySpace();
		assert.equal(studySpaceReducer(s0, { type: "open", tile: tile("a"), opts: { columnId: "nope" } }), s0);
	});
});

describe("close", () => {
	it("removes the tile from every column and focuses the preceding tile, else the next", () => {
		const tiles = [tile("a"), tile("b"), tile("c")];
		const s0 = state([col("col-1", ["a", "b"]), col("col-2", ["c"])], tiles, "b");
		const s1 = studySpaceReducer(s0, { type: "close", id: "b" });
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["a"], ["c"]]);
		assert.equal(s1.focusedTileId, "a");
		assert.equal("b" in s1.tiles, false);

		const s2 = studySpaceReducer(s0, { type: "close", id: "a" });
		assert.equal(s2.focusedTileId, "b", "closing a non-focused tile keeps focus");
		const s3 = studySpaceReducer({ ...s0, focusedTileId: "a" }, { type: "close", id: "a" });
		assert.equal(s3.focusedTileId, "b", "first tile falls forward to the next tile");
		const s4 = studySpaceReducer({ ...s0, focusedTileId: "c" }, { type: "close", id: "c" });
		assert.equal(s4.focusedTileId, "b", "last tile falls back to the preceding tile");
	});

	it("drops an emptied column only when another exists, and never reaches zero columns", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", ["b"])], [tile("a"), tile("b")], "a");
		const s1 = studySpaceReducer(s0, { type: "close", id: "b" });
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-1"]);
		const s2 = studySpaceReducer(s1, { type: "close", id: "a" });
		const { rowId: _rowId, ...root } = col("col-1", []);
		assert.deepEqual(s2.columns, [root], "one empty column remains");
		assert.equal(s2.focusedTileId, null);
	});

	it("removes an id that somehow appears in two columns", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", ["a", "b"])], [tile("a"), tile("b")], "b");
		const s1 = studySpaceReducer(s0, { type: "close", id: "a" });
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["b"]], "the emptied column is dropped");
	});

	it("ignores unknown ids", () => {
		const s0 = emptyStudySpace();
		assert.equal(studySpaceReducer(s0, { type: "close", id: "missing" }), s0);
	});
});

describe("focus and reading-order moves", () => {
	it("focus only changes for an existing tile", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")], "a");
		assert.equal(studySpaceReducer(s0, { type: "focus", id: "nope" }), s0);
		assert.equal(studySpaceReducer(s0, { type: "focus", id: "a" }), s0, "already focused is a no-op");
		assert.equal(studySpaceReducer(s0, { type: "focus", id: "b" }), s0);
	});

	it("moveFocus walks columns then tiles, wraps, and starts at the first tile from null", () => {
		const s = state(
			[col("col-1", ["a", "b"]), col("col-2", ["c"])],
			[tile("a"), tile("b"), tile("c")],
		);
		assert.equal(studySpaceReducer(s, { type: "moveFocus", direction: 1 }).focusedTileId, "a");
		assert.equal(studySpaceReducer(s, { type: "moveFocus", direction: -1 }).focusedTileId, "c");
		const middle = studySpaceReducer(s, { type: "focus", id: "b" });
		assert.equal(studySpaceReducer(middle, { type: "moveFocus", direction: 1 }).focusedTileId, "c");
		assert.equal(studySpaceReducer(middle, { type: "moveFocus", direction: -1 }).focusedTileId, "a");
		const last = studySpaceReducer(s, { type: "focus", id: "c" });
		assert.equal(studySpaceReducer(last, { type: "moveFocus", direction: 1 }).focusedTileId, "a", "wrap forward");
	});

	it("moveFocus on an empty strip clears a stale focus and is otherwise a no-op", () => {
		const empty = emptyStudySpace();
		assert.equal(studySpaceReducer(empty, { type: "moveFocus", direction: 1 }), empty);
		const stale = { ...empty, focusedTileId: "ghost" };
		assert.equal(studySpaceReducer(stale, { type: "moveFocus", direction: 1 }).focusedTileId, null);
	});

	it("moveFocusedColumn shifts the focused column one slot and no-ops at the ends", () => {
		const s = state(
			[col("col-1", ["a"]), col("col-2", ["b"]), col("col-3", ["c"])],
			[tile("a"), tile("b"), tile("c")],
			"b",
		);
		const left = studySpaceReducer(s, { type: "moveFocusedColumn", direction: -1 });
		assert.deepEqual(left.columns.map((c) => c.id), ["col-2", "col-1", "col-3"]);
		assert.equal(left.focusedTileId, "b");
		const right = studySpaceReducer(s, { type: "moveFocusedColumn", direction: 1 });
		assert.deepEqual(right.columns.map((c) => c.id), ["col-1", "col-3", "col-2"]);
		const first = studySpaceReducer(s, { type: "focus", id: "a" });
		assert.equal(studySpaceReducer(first, { type: "moveFocusedColumn", direction: -1 }), first);
		const last = studySpaceReducer(s, { type: "focus", id: "c" });
		assert.equal(studySpaceReducer(last, { type: "moveFocusedColumn", direction: 1 }), last);
	});
});

describe("moveTile / stackTile / splitTile", () => {
	it("removes the id from every column before inserting (atomic)", () => {
		const s0 = state(
			[col("col-1", ["a", "x"]), col("col-2", ["b"])],
			[tile("a"), tile("b"), tile("x")],
			"x",
		);
		const s1 = studySpaceReducer(s0, { type: "moveTile", id: "x", toColumnId: "col-2" });
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["a"], ["b", "x"]], "no second x remains");
		const s2 = studySpaceReducer(s0, { type: "moveTile", id: "x", toColumnId: "col-1", index: 0 });
		assert.deepEqual(s2.columns.map((c) => columnTileIds(c)), [["x", "a"], ["b"]]);
	});

	it("newColumn creates a column next to the target and prunes the emptied source", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", ["b"])], [tile("a"), tile("b")], "a");
		const s1 = studySpaceReducer(s0, { type: "moveTile", id: "b", toColumnId: "col-1", newColumn: true });
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-1", "col-3"]);
		assert.deepEqual(columnTileIds(s1.columns[1]!), ["b"]);
	});

	it("a tile moved into a full column joins a new group there and prunes the source", () => {
		const s0 = state([col("col-1", ["a", "b"]), col("col-2", ["x"])], [tile("a"), tile("b"), tile("x")], "x");
		const s1 = studySpaceReducer(s0, { type: "moveTile", id: "x", toColumnId: "col-1" });
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["a", "b", "x"]]);
	});

	it("invalid tiles and targets are no-ops", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")]);
		assert.equal(studySpaceReducer(s0, { type: "moveTile", id: "missing", toColumnId: "col-1" }), s0);
		assert.equal(studySpaceReducer(s0, { type: "moveTile", id: "a", toColumnId: "missing" }), s0);
		assert.equal(studySpaceReducer(s0, { type: "stackTile", id: "a", ontoId: "a" }), s0);
		assert.equal(studySpaceReducer(s0, { type: "stackTile", id: "a", ontoId: "missing" }), s0);
		assert.equal(studySpaceReducer(s0, { type: "splitTile", id: "missing" }), s0);
	});

	it("stackTile inserts directly after ontoId, including from the same column", () => {
		const s0 = state([col("col-1", ["a", "b"])], [tile("a"), tile("b")]);
		const s1 = studySpaceReducer(s0, { type: "stackTile", id: "a", ontoId: "b" });
		assert.deepEqual(columnTileIds(s1.columns[0]!), ["b", "a"], "index adjusted after atomic removal");
		const s2 = studySpaceReducer(s0, { type: "stackTile", id: "b", ontoId: "a" });
		assert.deepEqual(columnTileIds(s2.columns[0]!), ["a", "b"]);
	});

	it("stackTile into a full target creates a new column", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", ["x", "y"])], [tile("a"), tile("x"), tile("y")]);
		const s1 = studySpaceReducer(s0, { type: "stackTile", id: "a", ontoId: "x" });
		assert.equal(s1.columns.reduce((n, c) => n + columnTileIds(c).length, 0), 3);
	});

	it("splitTile moves a tile into its own new column right of the current one", () => {
		const s0 = state([col("col-1", ["a", "b"]), col("col-2", ["c"])], [tile("a"), tile("b"), tile("c")]);
		const s1 = studySpaceReducer(s0, { type: "splitTile", id: "a" });
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-1", "col-3", "col-2"]);
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["b"], ["a"], ["c"]]);
	});
});

describe("resize / split / column order / panel state", () => {
	it("resizeColumn and cycleWidth wrap through the closure", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")]);
		const s1 = studySpaceReducer(s0, { type: "resizeColumn", columnId: "col-1", width: "third" });
		assert.equal(s1.columns[0]!.width, "third");
		assert.equal(studySpaceReducer(s0, { type: "resizeColumn", columnId: "col-1", width: "bogus" as never }), s0);
		let s = s0;
		for (const width of COLUMN_CYCLE) {
			s = studySpaceReducer(s, { type: "cycleWidth", columnId: "col-1" });
			assert.equal(s.columns[0]!.width, width);
		}
		assert.equal(studySpaceReducer(s, { type: "cycleWidth", columnId: "col-1" }).columns[0]!.width, "third", "wraps");
		assert.equal(studySpaceReducer(s0, { type: "cycleWidth", columnId: "missing" }), s0);
	});

	it("setSplit clamps to 0.2–0.8 and ignores non-finite values", () => {
		const s0 = state([col("col-1", ["a", "b"])], [tile("a"), tile("b")]);
		assert.equal(studySpaceReducer(s0, { type: "setSplit", columnId: "col-1", split: 0.1 }).columns[0]!.split, 0.2);
		assert.equal(studySpaceReducer(s0, { type: "setSplit", columnId: "col-1", split: 4 }).columns[0]!.split, 0.8);
		assert.equal(studySpaceReducer(s0, { type: "setSplit", columnId: "col-1", split: Number.NaN }), s0);
		assert.equal(studySpaceReducer(s0, { type: "setSplit", columnId: "col-1", split: 0.5 }), s0);
		assert.equal(studySpaceReducer(s0, { type: "setSplit", columnId: "missing", split: 0.5 }), s0);
	});

	it("moveColumn clamps the index and no-ops when unchanged", () => {
		const s0 = state([col("col-1", ["a"]), col("col-2", ["b"]), col("col-3", ["c"])], [tile("a"), tile("b"), tile("c")]);
		assert.deepEqual(studySpaceReducer(s0, { type: "moveColumn", columnId: "col-1", toIndex: 99 }).columns.map((c) => c.id), ["col-2", "col-3", "col-1"]);
		assert.deepEqual(studySpaceReducer(s0, { type: "moveColumn", columnId: "col-3", toIndex: -5 }).columns.map((c) => c.id), ["col-3", "col-1", "col-2"]);
		assert.equal(studySpaceReducer(s0, { type: "moveColumn", columnId: "col-2", toIndex: 1 }), s0);
		assert.equal(studySpaceReducer(s0, { type: "moveColumn", columnId: "missing", toIndex: 0 }), s0);
	});

	it("setFilesWidth clamps, toggleFilesCollapsed flips, setOverview sets", () => {
		const s0 = emptyStudySpace();
		assert.equal(studySpaceReducer(s0, { type: "setFilesWidth", width: 10 }).filesWidth, 220);
		assert.equal(studySpaceReducer(s0, { type: "setFilesWidth", width: 999 }).filesWidth, 360);
		assert.equal(studySpaceReducer(s0, { type: "setFilesWidth", width: Number.NaN }), s0);
		assert.equal(studySpaceReducer(s0, { type: "setFilesWidth", width: 280 }), s0);
		assert.equal(studySpaceReducer(s0, { type: "toggleFilesCollapsed" }).filesCollapsed, true);
		assert.equal(studySpaceReducer(s0, { type: "setOverview", open: true }).overviewOpen, true);
		assert.equal(studySpaceReducer(s0, { type: "setOverview", open: false }), s0);
	});

	it("unknown actions return the same object reference", () => {
		const s0 = emptyStudySpace();
		assert.equal(studySpaceReducer(s0, { type: "nope" } as never), s0);
	});
});

describe("serialization and repair", () => {
	it("round-trips with columns first and tiles sorted by id", () => {
		const t1 = tile("b", { state: { page: 3 } });
		const t2 = tile("a");
		const s0 = state([col("col-1", ["b", "a"], "half", 0.35)], [t1, t2], "a");
		const json = serializeStudySpace(s0);
		assert.deepEqual(Object.keys(JSON.parse(json)), ["columns", "rows", "tiles", "focusedTileId", "filesWidth", "filesCollapsed", "overviewOpen", "floating"]);
		assert.deepEqual(Object.keys(JSON.parse(json).tiles), ["a", "b"]);
		assert.deepEqual(readStudySpace(json), { ...s0, rows: [{ id: "row-1" }] });
	});

	it("repairs duplicate/orphan tiles, bad widths, duplicate columns and bad splits", () => {
		const raw = JSON.stringify({
			columns: [
				{ id: "col-1", width: "bogus", tileIds: ["a", "a", "ghost"], split: 9 },
				{ id: "col-1", width: "half", tileIds: ["b"], split: 0.5 },
				{ id: "col-2", width: "third", tileIds: ["b"], split: Number.NaN },
			],
			tiles: {
				a: { id: "a", kind: "pdf", subjectId: "s1", title: "A" },
				a2: { id: "a", kind: "pdf", subjectId: "s1", title: "A dup" },
				b: { id: "b", kind: "video", subjectId: "s1", title: "B" },
				c: { id: "c", kind: "note", subjectId: "s1", title: "C" },
				d: { id: "d", kind: "note", subjectId: "s1" },
			},
			focusedTileId: "ghost",
			filesWidth: 9999,
			filesCollapsed: "no",
			overviewOpen: true,
		});
		const s = readStudySpace(raw);
		assert.deepEqual(s.columns.map((c) => c.id), ["col-1", "col-2"]);
		assert.equal(s.columns[0]!.width, "full", "unknown width repaired");
		assert.equal(s.columns[0]!.split, 0.8, "split clamped");
		assert.equal(s.columns[1]!.split, 0.5, "non-finite split repaired");
		assert.deepEqual(Object.keys(s.tiles).sort(), ["a", "c"], "unknown kind and missing title dropped, duplicate id kept first");
		assert.deepEqual(columnTileIds(s.columns[0]!), ["a"], "ghost reference dropped, b kept only in first column");
		assert.deepEqual(columnTileIds(s.columns[1]!), ["c"], "orphan moved into the last column");
		assert.equal(s.focusedTileId, null);
		assert.equal(s.filesWidth, 360);
		assert.equal(s.filesCollapsed, false);
		assert.equal(s.overviewOpen, true);
	});

	it("never throws on malformed raw values", () => {
		for (const raw of ["{", "null", "[]", '"x"', "{ bad", null, undefined]) {
			const s = readStudySpace(raw as string | null);
			assert.deepEqual(s, emptyStudySpace());
		}
	});

	it("writeStudySpace uses the one key and tolerates unavailable storage", () => {
		const store = new Map<string, string>();
		const storage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => { store.set(k, v); },
		};
		const s = studySpaceReducer(emptyStudySpace(), { type: "open", tile: tile("a") });
		writeStudySpace(s, storage);
		assert.equal(store.has(STUDY_SPACE_STORAGE_KEY), true);
		assert.deepEqual(readStudySpace(undefined, storage), { ...s, columns: s.columns.map((column) => ({ ...column, rowId: "row-1" })) });
		const throwing = {
			getItem: () => { throw new Error("nope"); },
			setItem: () => { throw new Error("nope"); },
		};
		assert.doesNotThrow(() => writeStudySpace(s, throwing));
		assert.deepEqual(readStudySpace(undefined, throwing), emptyStudySpace());
	});
});

describe("visibleContext", () => {
	it("reports one compact entry per open tile in reading order, with only valid pages", () => {
		const tiles = [
			tile("a", { fileId: "f1", state: { page: 7.9 } }),
			tile("b", { state: { page: 3 } }),
			tile("c", { state: { page: 0 } }),
			tile("d", { state: { page: -2 } }),
			tile("e", { state: { page: Number.POSITIVE_INFINITY } }),
			tile("f", { state: { page: "4" } }),
		];
		const s = state(
			[col("col-1", ["a", "b"]), col("col-2", ["c", "d", "e", "f"])],
			tiles,
		);
		assert.deepEqual(visibleContext(s), [
			{ kind: "pdf", fileId: "f1", title: "Tile a" },
			{ kind: "pdf", title: "Tile b", page: 3 },
			{ kind: "pdf", title: "Tile c" },
			{ kind: "pdf", title: "Tile d" },
			{ kind: "pdf", title: "Tile e" },
			{ kind: "pdf", title: "Tile f" },
		]);
		assert.equal(visibleContext(s).length, 6, "nothing is truncated");
	});

});

describe("floating tiles (T139)", () => {
	it("floatTile then dockTile leaves the id in exactly one place", () => {
		const s0 = state([col("col-1", ["a", "b"])], [tile("a"), tile("b")], "b");
		const floated = studySpaceReducer(s0, {
			type: "floatTile",
			id: "b",
			rect: { x: 120, y: 80, width: 320, height: 240 },
		});
		assert.deepEqual(floated.columns.map((c) => columnTileIds(c)), [["a"]]);
		assert.equal("b" in floated.tiles, true, "the tile is kept");
		assert.deepEqual(
			{ x: floated.floating.b!.x, y: floated.floating.b!.y, width: floated.floating.b!.width, height: floated.floating.b!.height },
			{ x: 120, y: 80, width: 320, height: 240 },
		);
		assert.equal(floated.floating.b!.originColumnId, "col-1");
		const docked = studySpaceReducer(floated, { type: "dockTile", id: "b", columnId: "col-1", index: 0 });
		assert.deepEqual(docked.columns.map((c) => columnTileIds(c)), [["b", "a"]]);
		assert.equal(Object.keys(docked.floating).length, 0);
		assert.equal("b" in docked.tiles, true);
		assert.equal(studySpaceReducer(s0, { type: "dockTile", id: "a", columnId: "col-1" }), s0, "dock of a docked tile is a no-op");
	});

	it("a float stacks its z above every existing float", () => {
		const s0 = state([col("col-1", ["a", "b", "c"])], [tile("a"), tile("b"), tile("c")]);
		const one = studySpaceReducer(s0, { type: "floatTile", id: "b" });
		const two = studySpaceReducer(one, { type: "floatTile", id: "c" });
		assert.equal(two.floating.b!.z, 1);
		assert.equal(two.floating.c!.z, 2);
		const raised = studySpaceReducer(two, { type: "raiseFloat", id: "b" });
		assert.equal(raised.floating.b!.z, 3);
	});

	it("floating persists through serialize/parse and repairs orphaned entries", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")], "a");
		const floated = studySpaceReducer(s0, { type: "floatTile", id: "a", rect: { x: 40, y: 60, width: 400, height: 300 } });
		assert.deepEqual(readStudySpace(serializeStudySpace(floated)), floated);

		const raw = JSON.stringify({
			columns: [{ id: "col-1", width: "full", groups: ["a", "b"].length ? [{ id: `g-${"col-1"}`, tabIds: [...["a", "b"]], activeTabId: ["a", "b"][0]! }] : [], split: 0.5 }],
			tiles: {
				a: { id: "a", kind: "pdf", subjectId: "s1", title: "A" },
				b: { id: "b", kind: "pdf", subjectId: "s1", title: "B" },
			},
			floating: {
				a: { x: 10, y: 20, width: 300, height: 200, z: 4, originColumnId: "col-1", index: 0 },
				ghost: { x: 0, y: 0, width: 300, height: 200, z: 1 },
				bad: { x: "nope", y: 0, width: 300, height: 200, z: 1 },
			},
			focusedTileId: "a",
			filesWidth: 280,
			filesCollapsed: false,
			overviewOpen: false,
		});
		const s = readStudySpace(raw);
		assert.deepEqual(Object.keys(s.floating), ["a"], "orphan and invalid frames dropped");
		assert.deepEqual(columnTileIds(s.columns[0]!), ["b"], "floating id removed from its column");
		assert.equal(s.floating.a!.z, 4);
	});

	it("close of a floating tile removes it from both maps", () => {
		const s0 = state([col("col-1", ["a", "b"])], [tile("a"), tile("b")], "b");
		const floated = studySpaceReducer(s0, { type: "floatTile", id: "b" });
		const closed = studySpaceReducer(floated, { type: "close", id: "b" });
		assert.equal("b" in closed.tiles, false);
		assert.equal("b" in closed.floating, false);
		assert.deepEqual(closed.columns.map((c) => columnTileIds(c)), [["a"]]);
	});

	it("visibleContext still includes a floating tile", () => {
		const s0 = state([col("col-1", ["a"])], [tile("a")], "a");
		const floated = studySpaceReducer(s0, { type: "floatTile", id: "a" });
		assert.deepEqual(visibleContext(floated), [{ kind: "pdf", title: "Tile a" }]);
	});
});

describe("follow-up placement (T139)", () => {
	it("adds a child tile beside the parent with parentTileId and never removes the parent", () => {
		const parent = tile("parent", { kind: "chat" });
		const s0 = state([col("col-1", ["parent"])], [parent], "parent");
		const child = tile("child", { kind: "chat" });
		const action = followUpOpenAction(s0, "parent", "some text", child);
		assert.ok(action);
		const next = studySpaceReducer(s0, action);
		assert.equal(next.tiles.parent, parent, "parent is untouched");
		assert.equal(next.tiles.child!.state?.parentTileId, "parent");
		assert.equal(next.tiles.child!.state?.selection, "some text");
		assert.equal(next.focusedTileId, "parent", "focus stays on the parent");
		const at = next.columns.findIndex((candidate) => columnTileIds(candidate).includes("child"));
		assert.ok(at > 0, "child is right of the parent");
		assert.equal(columnTileIds(next.columns[at - 1]!).includes("parent"), true);
	});
});
