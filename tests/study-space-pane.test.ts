/** FIX C — pure pane scale/anchor reducer + geometry contract tests. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_GROUP_HEIGHT,
	columnTileIds,
	emptyStudySpace,
	paneGeometry,
	studySpaceReducer,
	type Column,
	type PaneRect,
	type PaneScale,
	type StudySpaceState,
	type TileRef,
} from "../src/core";

const tile = (id: string): TileRef => ({ id, kind: "note", subjectId: "s1", title: id });
const column = (id: string, groups: string[][]): Column => ({
	id, width: "full", split: 0.5,
	groups: groups.map((tabIds, index) => ({ id: `${id}-g${index}`, tabIds, activeTabId: tabIds[0]! })),
});
const base = (): StudySpaceState => ({
	...emptyStudySpace(),
	columns: [column("col-1", [["a", "b"], ["c"]]), column("col-2", [["d"]])],
	tiles: Object.fromEntries(["a", "b", "c", "d"].map((id) => [id, tile(id)])),
	focusedTileId: "a",
});
const scales = (state: StudySpaceState): PaneScale | "tabbed" => state.pane?.scale ?? "tabbed";
const workspace: PaneRect = { left: 100, top: 50, width: 800, height: 600 };

describe("FIX C — pane scale cycle", () => {
	it("cycles tabbed → quarter → half → full → tabbed", () => {
		let state = base();
		assert.equal(scales(state), "tabbed");
		for (const expected of ["quarter", "half", "full", "tabbed"] as const) {
			state = studySpaceReducer(state, { type: "cyclePaneScale", delta: 1 });
			assert.equal(scales(state), expected);
		}
	});

	it("walks the cycle backwards from tabbed to full", () => {
		let state = base();
		for (const expected of ["full", "half", "quarter", "tabbed"] as const) {
			state = studySpaceReducer(state, { type: "cyclePaneScale", delta: -1 });
			assert.equal(scales(state), expected);
		}
	});

	it("setPaneScale is exact and tabbed clears the view", () => {
		const half = studySpaceReducer(base(), { type: "setPaneScale", mode: "half" });
		assert.equal(half.pane?.scale, "half");
		assert.equal(half.pane?.tileId, "a");
		const back = studySpaceReducer(half, { type: "setPaneScale", mode: "tabbed" });
		assert.equal(back.pane, null);
		assert.equal(studySpaceReducer(back, { type: "setPaneScale", mode: "tabbed" }), back,
			"irrelevant actions keep the state reference");
	});

	it("ignores unknown tile ids and malformed deltas", () => {
		const none = { ...base(), focusedTileId: "missing" };
		assert.equal(studySpaceReducer(none, { type: "cyclePaneScale", delta: 1 }).pane, undefined);
		const state = base();
		assert.equal(studySpaceReducer(state, { type: "cyclePaneScale", delta: 0 as never }), state);
		assert.equal(studySpaceReducer(state, { type: "setPaneScale", mode: "nope" as never }), state);
	});
});

describe("FIX C — anchor cycle", () => {
	it("corners cycle clockwise from top-left; -1 counterclockwise", () => {
		let state = studySpaceReducer(base(), { type: "setPaneScale", mode: "quarter" });
		assert.equal(state.pane?.anchor, "top-left", "quarter starts at the top-left corner");
		for (const expected of ["top-right", "bottom-right", "bottom-left", "top-left"] as const) {
			state = studySpaceReducer(state, { type: "movePane", direction: 1 });
			assert.equal(state.pane?.anchor, expected);
		}
		state = studySpaceReducer(state, { type: "movePane", direction: -1 });
		assert.equal(state.pane?.anchor, "bottom-left");
	});

	it("edges cycle clockwise from left", () => {
		let state = studySpaceReducer(base(), { type: "setPaneScale", mode: "half" });
		assert.equal(state.pane?.anchor, "left", "half starts at the left edge");
		for (const expected of ["top", "right", "bottom", "left"] as const) {
			state = studySpaceReducer(state, { type: "movePane", direction: 1 });
			assert.equal(state.pane?.anchor, expected);
		}
	});

	it("keeps a compatible anchor when scaling and ignores moves in tabbed/full", () => {
		let state = studySpaceReducer(base(), { type: "setPaneScale", mode: "quarter" });
		state = studySpaceReducer(state, { type: "movePane", direction: 1 });
		assert.equal(state.pane?.anchor, "top-right");
		state = studySpaceReducer(state, { type: "setPaneScale", mode: "half" });
		assert.equal(state.pane?.scale, "half");
		assert.equal(state.pane?.anchor, "left", "a corner is not a valid edge anchor");
		state = studySpaceReducer(state, { type: "setPaneScale", mode: "full" });
		assert.equal(studySpaceReducer(state, { type: "movePane", direction: 1 }), state,
			"full and tabbed have no anchor to move");
		const tabbed = studySpaceReducer(base(), { type: "setPaneScale", mode: "tabbed" });
		assert.equal(studySpaceReducer(tabbed, { type: "movePane", direction: 1 }), tabbed);
	});
});

describe("FIX C — non-destructiveness", () => {
	it("scaling and moving never lose tabs or change the stored layout", () => {
		const before = base();
		let state = before;
		for (let i = 0; i < 12; i++) {
			state = studySpaceReducer(state, { type: "cyclePaneScale", delta: 1 });
			state = studySpaceReducer(state, { type: "movePane", direction: 1 });
		}
		assert.deepEqual(state.columns, before.columns, "columns are byte-for-byte unchanged");
		assert.deepEqual(state.tiles, before.tiles, "tile content is unchanged");
		assert.deepEqual(state.columns.map(columnTileIds), [["a", "b", "c"], ["d"]]);
		assert.equal(DEFAULT_GROUP_HEIGHT, 480);
		const restored = studySpaceReducer(state, { type: "setPaneScale", mode: "tabbed" });
		assert.deepEqual(restored.columns, before.columns, "returning to tabbed restores every column");
		assert.deepEqual(restored.tiles, before.tiles, "and every tile");
		assert.equal(restored.focusedTileId, before.focusedTileId);
		assert.equal(restored.pane, null, "and clears the view marker");
	});
});

describe("FIX C — paneGeometry", () => {
	it("quarters take half width and half height at each corner", () => {
		assert.deepEqual(paneGeometry("quarter", "top-left", workspace),
			{ left: 100, top: 50, width: 400, height: 300 });
		assert.deepEqual(paneGeometry("quarter", "top-right", workspace),
			{ left: 500, top: 50, width: 400, height: 300 });
		assert.deepEqual(paneGeometry("quarter", "bottom-right", workspace),
			{ left: 500, top: 350, width: 400, height: 300 });
		assert.deepEqual(paneGeometry("quarter", "bottom-left", workspace),
			{ left: 100, top: 350, width: 400, height: 300 });
	});

	it("halves take half width at left/right and half height at top/bottom", () => {
		assert.deepEqual(paneGeometry("half", "left", workspace),
			{ left: 100, top: 50, width: 400, height: 600 });
		assert.deepEqual(paneGeometry("half", "right", workspace),
			{ left: 500, top: 50, width: 400, height: 600 });
		assert.deepEqual(paneGeometry("half", "top", workspace),
			{ left: 100, top: 50, width: 800, height: 300 });
		assert.deepEqual(paneGeometry("half", "bottom", workspace),
			{ left: 100, top: 350, width: 800, height: 300 });
	});

	it("tabbed and full keep the whole rect; percentages and bad input stay safe", () => {
		assert.deepEqual(paneGeometry("tabbed", "top-left", workspace), workspace);
		assert.deepEqual(paneGeometry("full", "bottom-right", workspace), workspace);
		assert.deepEqual(paneGeometry("quarter", "top-left", { left: 0, top: 0, width: 100, height: 100 }),
			{ left: 0, top: 0, width: 50, height: 50 }, "percentage units pass through");
		assert.deepEqual(paneGeometry("half", "right", { left: 0, top: 0, width: Number.NaN, height: 0 }),
			{ left: 0, top: 0, width: 0, height: 0 });
	});
});
