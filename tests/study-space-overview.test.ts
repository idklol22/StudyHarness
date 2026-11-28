/**
 * 04-T126 — pure overview geometry/drop rules plus the CSS/source-text guards.
 * node:test via tsx; the pure module has no DOM or React dependencies.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	columnTileIds,emptyStudySpace, studySpaceReducer, type Column, type StudySpaceState, type TileRef } from "../src/core/study-space/layout.ts";
import {
	overviewBoxes,
	overviewDropAction,
	overviewScale,
	overviewTarget,
	type OverviewColumnBox,
} from "../src/core/study-space/overview.ts";

const col = (id: string, tileIds: string[], width: Column["width"] = "full"): Column => ({
	id, width, groups: tileIds.length ? [{ id: `g-${id}`, tabIds: [...tileIds], activeTabId: tileIds[0]! }] : [], split: 0.5,
});
const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const stateOf = (columns: Column[], tiles: TileRef[]): StudySpaceState => ({
	...emptyStudySpace(),
	columns,
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
});
const box = (
	columnId: string,
	x: number,
	w: number,
	tiles: Array<[string, number, number, number, number]>,
	groupId = `g-${columnId}`,
): OverviewColumnBox => {
	const tabEntries = tiles.map(([tileId, tx, y, tw, th]) => ({ tileId, x: tx, y, w: tw, h: th }));
	return { columnId, groupId, x, w, tabs: tabEntries, tiles: tabEntries };
};
const everyTileOnce = (s: StudySpaceState): boolean => {
	const ids = s.columns.flatMap((c) => columnTileIds(c));
	return ids.length === Object.keys(s.tiles).length && new Set(ids).size === ids.length;
};

describe("overviewScale", () => {
	it("fits content into the viewport and rounds to three decimals", () => {
		assert.equal(overviewScale(400, 200), 0.5);
		assert.equal(overviewScale(1000, 333), 0.333);
		assert.equal(overviewScale(800, 800), 1);
		assert.equal(overviewScale(300, 900), 1, "never enlarges past 1");
	});

	it("clamps at both ends", () => {
		assert.equal(overviewScale(4000, 200), 0.25);
		assert.equal(overviewScale(10, 4000), 1);
	});

	it("returns 1 for zero, negative and non-finite inputs", () => {
		for (const a of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			assert.equal(overviewScale(a, 500), 1, `content ${a}`);
		}
		for (const b of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			assert.equal(overviewScale(500, b), 1, `viewport ${b}`);
		}
	});
});

describe("overviewTarget", () => {
	const boxes = [
		box("col-1", 0, 200, [["a", 8, 22, 80, 48], ["b", 92, 22, 80, 48]]),
		box("col-2", 212, 200, [["c", 8, 22, 120, 48]]),
	];

	it("returns tile before/after from the horizontal half of a tab", () => {
		assert.deepEqual(overviewTarget({ x: 20, y: 40 }, boxes), { type: "tile", columnId: "col-1", groupId: "g-col-1", tileId: "a", edge: "before" });
		assert.deepEqual(overviewTarget({ x: 70, y: 40 }, boxes), { type: "tile", columnId: "col-1", groupId: "g-col-1", tileId: "a", edge: "after" });
		assert.deepEqual(overviewTarget({ x: 150, y: 40 }, boxes), { type: "tile", columnId: "col-1", groupId: "g-col-1", tileId: "b", edge: "after" });
	});

	it("column edges win over a tab at the boundary", () => {
		// x=8 is inside col-1's left edge zone AND inside tab a.
		assert.deepEqual(overviewTarget({ x: 8, y: 40 }, boxes), { type: "column-edge", index: 0 });
		// x=205 is within 16px of col-2's left edge (212).
		assert.deepEqual(overviewTarget({ x: 205, y: 40 }, boxes), { type: "column-edge", index: 1 });
		assert.deepEqual(overviewTarget({ x: 60, y: 50 }, boxes, 12), { type: "tile", columnId: "col-1", groupId: "g-col-1", tileId: "a", edge: "after" }, "away from an edge the tab wins");
	});

	it("detects each column's left edge within/outside 16px", () => {
		// gapPx=16 widens the zone to the documented 16px maximum.
		assert.deepEqual(overviewTarget({ x: 16, y: 300 }, boxes, 16), { type: "column-edge", index: 0 });
		assert.deepEqual(overviewTarget({ x: 17, y: 300 }, boxes, 16), { type: "empty" });
		assert.deepEqual(overviewTarget({ x: 228, y: 300 }, boxes, 16), { type: "column-edge", index: 1 });
		assert.deepEqual(overviewTarget({ x: 229, y: 300 }, boxes, 16), { type: "empty" });
	});

	it("has a virtual right edge after the last column", () => {
		assert.deepEqual(overviewTarget({ x: 412, y: 100 }, boxes), { type: "column-edge", index: 2 });
		assert.deepEqual(overviewTarget({ x: 428, y: 100 }, boxes), { type: "empty" });
	});

	it("widens the edge zone with a smaller gap and clamps it to 16", () => {
		assert.deepEqual(overviewTarget({ x: 9, y: 300 }, boxes, 9), { type: "column-edge", index: 0 });
		assert.deepEqual(overviewTarget({ x: 9, y: 300 }, boxes, 100), { type: "column-edge", index: 0 }, "capped at 16");
		assert.deepEqual(overviewTarget({ x: 15, y: 300 }, boxes, 9), { type: "empty" }, "9px zone does not reach 15px");
	});

	it("returns empty for empty space and non-finite points", () => {
		assert.deepEqual(overviewTarget({ x: 100, y: 300 }, boxes), { type: "empty" });
		assert.deepEqual(overviewTarget({ x: 500, y: 500 }, boxes), { type: "empty" });
		assert.deepEqual(overviewTarget({ x: Number.NaN, y: 10 }, boxes), { type: "empty" });
		assert.deepEqual(overviewTarget({ x: 10, y: Number.POSITIVE_INFINITY }, boxes), { type: "empty" });
		assert.deepEqual(overviewTarget({ x: 10, y: 10 }, []), { type: "empty" });
	});

	it("has an outside-middle-70% band that falls through to empty", () => {
		assert.deepEqual(overviewTarget({ x: 14, y: 300 }, boxes), { type: "empty" }, "below the tiles");
	});
});

describe("overviewBoxes", () => {
	it("lays out 0, 1 and 2 columns deterministically without overlap", () => {
		assert.deepEqual(overviewBoxes(stateOf([], []), 400, 400), []);

		const one = overviewBoxes(stateOf([col("col-1", ["a"])], [tile("a")]), 400, 400);
		const oneTab = [{ tileId: "a", x: 8, y: 22, w: 120, h: 48 }];
		assert.deepEqual(one, [{ columnId: "col-1", groupId: "g-col-1", x: 0, w: 400, tabs: oneTab, tiles: oneTab }]);
		assert.equal(one[0]!.w, 400);

		const two = overviewBoxes(stateOf([col("col-1", ["a", "b"], "half"), col("col-2", ["c"])], [tile("a"), tile("b"), tile("c")]), 400, 400, 12);
		assert.deepEqual(two.map((b) => [b.columnId, b.x, b.w]), [["col-1", 0, 200], ["col-2", 212, 400]]);
		assert.equal(two[0]!.x + two[0]!.w, 200, "col-1 ends before col-2 starts");
		assert.ok(two[1]!.x >= two[0]!.x + two[0]!.w, "no overlap");
		assert.deepEqual(two[0]!.tiles.map((t) => t.x), [8, 92], "tabs share one horizontal row");
		assert.deepEqual(two[0]!.tiles.map((t) => t.y), [22, 22]);
		assert.deepEqual(overviewBoxes(stateOf([col("col-1", ["a"])], [tile("a")]), 400, 400), one, "deterministic");
	});

	it("fits three tabs in one card and scrolls the rest horizontally", () => {
		const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
		const boxes = overviewBoxes(stateOf([col("col-1", ids)], ids.map(tile)), 400, 800, 12);
		assert.equal(boxes.length, 1, "one card per group");
		assert.deepEqual(boxes[0]!.tabs.map((t) => t.tileId), ids);
		assert.ok(boxes[0]!.tabs.every((t) => t.h >= 14), "each tab is tappable");
		assert.ok(boxes[0]!.tabs.every((t, i, all) => i === 0 || t.x >= all[i - 1]!.x + all[i - 1]!.w + 4));
		assert.ok(boxes[0]!.tabs.every((t) => t.y === 22), "one horizontal row, not vertical stacking");
		// Three 120px tabs at 4px gaps fit inside the 400px card.
		const third = boxes[0]!.tabs[2]!;
		assert.ok(third.x + third.w <= 400, "the first three tabs fit on-screen");
		assert.ok(boxes[0]!.tabs[7]!.x + boxes[0]!.tabs[7]!.w > 400, "further tabs overflow into the scroll row");
	});

	it("renders no card for a column with zero groups", () => {
		const boxes = overviewBoxes(stateOf([col("col-1", [])], []), 400, 400);
		assert.deepEqual(boxes, []);
	});

	it("uses the width floor for narrow columns", () => {
		const boxes = overviewBoxes(stateOf([col("col-1", ["a"], "third")], [tile("a")]), 200, 400);
		assert.equal(boxes[0]!.w, 120);
	});
});

describe("overviewDropAction and the reducer", () => {
	it("a tile drop onto another tile joins its group", () => {
		const s0 = stateOf([col("col-1", ["a", "b"]), col("col-2", ["c"])], [tile("a"), tile("b"), tile("c")]);
		const action = overviewDropAction(s0, "a", { type: "tile", columnId: "col-2", groupId: "g-col-2", tileId: "c", edge: "before" });
		assert.deepEqual(action, { type: "joinTab", id: "a", ontoId: "c" });
		const s1 = studySpaceReducer(s0, action);
		assert.deepEqual(s1.columns.map((c) => columnTileIds(c)), [["b"], ["c", "a"]]);
		assert.equal(everyTileOnce(s1), true);
		assert.deepEqual(s0.columns.map((c) => columnTileIds(c)), [["a", "b"], ["c"]], "input untouched");
	});

	it("a column-edge drop moves a column or inserts a new one for a tile", () => {
		const s0 = stateOf([col("col-1", ["a"]), col("col-2", ["b"])], [tile("a"), tile("b")]);
		const moveColumn = overviewDropAction(s0, "col-2", { type: "column-edge", index: 0 });
		assert.deepEqual(moveColumn, { type: "moveColumn", columnId: "col-2", toIndex: 0 });
		const s1 = studySpaceReducer(s0, moveColumn);
		assert.deepEqual(s1.columns.map((c) => c.id), ["col-2", "col-1"]);
		assert.equal(everyTileOnce(s1), true);

		const insert = overviewDropAction(s0, "a", { type: "column-edge", index: 1 });
		assert.deepEqual(insert, { type: "moveTile", id: "a", toColumnId: "col-2", newColumn: true });
		const s2 = studySpaceReducer(s0, insert);
		// The emptied source column is pruned, so only the target and the new column remain.
		assert.deepEqual(s2.columns.map((c) => c.id), ["col-2", "col-3"]);
		assert.deepEqual(columnTileIds(s2.columns[1]!), ["a"]);
		assert.equal(everyTileOnce(s2), true);
	});

	it("an empty drop only focuses and keeps every tile in place", () => {
		const s0 = stateOf([col("col-1", ["a"]), col("col-2", ["b"])], [tile("a"), tile("b")]);
		const action = overviewDropAction(s0, "a", { type: "empty" });
		assert.deepEqual(action, { type: "focus", id: "a" });
		const s1 = studySpaceReducer(s0, action);
		assert.equal(s1.focusedTileId, "a");
		assert.deepEqual(s1.columns, s0.columns);
		assert.equal(everyTileOnce(s1), true);
	});

	it("the overviewDrop reducer action delegates to overviewDropAction", () => {
		const s0 = stateOf([col("col-1", ["a"]), col("col-2", ["b"])], [tile("a"), tile("b")]);
		const drop = { type: "tile", columnId: "col-2", groupId: "g-col-2", tileId: "b", edge: "after" } as const;
		const viaAction = studySpaceReducer(s0, { type: "overviewDrop", id: "a", drop });
		const viaHelper = studySpaceReducer(s0, overviewDropAction(s0, "a", drop));
		assert.deepEqual(viaAction, viaHelper);
		// joinTab prunes the emptied source column (02-T141), so only the
		// destination survives with both tabs in its group.
		assert.deepEqual(viaAction.columns.map((c) => columnTileIds(c)), [["b", "a"]], "empty source column is pruned");
		assert.equal(everyTileOnce(viaAction), true);
	});

	it("never duplicates a tile id after any drop", () => {
		const s0 = stateOf([col("col-1", ["a", "b"]), col("col-2", ["c"])], [tile("a"), tile("b"), tile("c")]);
		const drops = [
			overviewDropAction(s0, "b", { type: "tile", columnId: "col-2", groupId: "g-col-2", tileId: "c", edge: "after" }),
			overviewDropAction(s0, "c", { type: "column-edge", index: 0 }),
			overviewDropAction(s0, "a", { type: "empty" }),
		];
		for (const action of drops) assert.equal(everyTileOnce(studySpaceReducer(s0, action)), true);
	});
});

describe("source-text guards", () => {
	const css = readFileSync(new URL("../components/study-space/study-space.module.css", import.meta.url), "utf8");
	const shell = readFileSync(new URL("../components/study-space/study-space.tsx", import.meta.url), "utf8");

	it("the CSS defines a 250ms transform transition with a reduced-motion override", () => {
		assert.match(css, /\.overviewContent\s*\{[^}]*transition:\s*transform\s+250ms\s+cubic-bezier\(/s);
		assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.overviewContent\s*\{[^}]*transition:\s*none/s);
	});

	it("the shell imports the new overview module (no dead code)", () => {
		assert.match(shell, /import\s*\{\s*Overview\s*\}\s*from\s*"\.\/overview\.tsx"/);
		assert.match(shell, /<Overview\b/);
	});
});
