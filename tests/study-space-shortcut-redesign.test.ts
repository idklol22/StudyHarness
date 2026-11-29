/** FIX SHORTCUTS — pure contracts for merge, context-move and grow-resize. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyStudySpace, studySpaceReducer, type StudySpaceState } from "../src/core/study-space/layout.ts";
import { contextMoveAction, mergeNearestAction, resizePaneActionForEvent } from "../src/core/study-space/shortcuts.ts";

const tile = (id: string) => ({ id, kind: "pdf" as const, subjectId: "s1", title: id });

function grid(ids: string[]): StudySpaceState {
	return {
		...emptyStudySpace(),
		columns: [{ id: "col-1", width: "full", groups: [{ id: "g-1", tabIds: ids, activeTabId: ids[0]! }], split: 0.5 }],
		tiles: Object.fromEntries(ids.map((id) => [id, tile(id)])),
		focusedTileId: ids[0] ?? null,
	};
}

const key = (keyName: string, mods: Record<string, boolean> = {}) => ({
	key: keyName, code: keyName, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods,
});

describe("Alt+M — merge focused tile into the nearest one", () => {
	it("merges into the nearest tile outside its own group", () => {
		const state: StudySpaceState = {
			...grid(["a", "b"]),
			columns: [{ id: "col-1", width: "full", split: 0.5, groups: [
				{ id: "g-1", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-2", tabIds: ["b"], activeTabId: "b" },
			] }],
		};
		assert.deepEqual(mergeNearestAction(state), { type: "joinTab", id: "a", ontoId: "b" });
	});

	it("does nothing when nothing else exists", () => {
		assert.equal(mergeNearestAction(grid(["a"])), null);
	});
});

describe("Ctrl+Alt+Arrow — context-dependent move", () => {
	it("swaps with the neighbouring window while tabbed — never merges", () => {
		const state = grid(["a"]);
		assert.deepEqual(contextMoveAction(state, key("ArrowRight", { ctrlKey: true, altKey: true })),
			{ type: "swapWithNeighbour", id: "a", direction: 1 });
	});

	it("moves a quartered pane between quarters", () => {
		const state: StudySpaceState = {
			...grid(["a"]),
			pane: { tileId: "a", scale: "quarter", anchor: "top-left" },
		};
		assert.deepEqual(contextMoveAction(state, key("ArrowRight", { ctrlKey: true, altKey: true })),
			{ type: "movePane", direction: 1 });
	});
});

describe("swapWithNeighbour", () => {
	it("exchanges whole windows, keeping each window's tabs together", () => {
		const state: StudySpaceState = {
			...grid(["a", "b", "c"]),
			columns: [
				{ id: "col-1", width: "full", groups: [{ id: "g-1", tabIds: ["a", "b"], activeTabId: "a" }], split: 0.5 },
				{ id: "col-2", width: "full", groups: [{ id: "g-2", tabIds: ["c"], activeTabId: "c" }], split: 0.5 },
			],
		};
		const next = studySpaceReducer(state, { type: "swapWithNeighbour", id: "a", direction: 1 });
		assert.deepEqual(next.columns[0]!.groups[0]!.tabIds, ["c"], "the single window moved left");
		assert.deepEqual(next.columns[1]!.groups[0]!.tabIds, ["a", "b"], "the tabbed window moved right intact");
	});
});

describe("cycleWindowSize", () => {
	it("steps current → half → fullscreen → current", () => {
		let state: StudySpaceState = grid(["a"]);
		state = studySpaceReducer(state, { type: "cycleWindowSize", id: "a" });
		assert.equal(state.columns[0]!.width, "half");
		assert.equal(state.sizeCycle?.previousWidth, "full");
		state = studySpaceReducer(state, { type: "cycleWindowSize", id: "a" });
		assert.equal(state.fullscreenTileId, "a");
		state = studySpaceReducer(state, { type: "cycleWindowSize", id: "a" });
		assert.equal(state.fullscreenTileId, null);
		assert.equal(state.columns[0]!.width, "full");
		assert.equal(state.sizeCycle, null);
	});
});

describe("unstackToSide", () => {
	it("can place the unstacked windows to the left", () => {
		const state: StudySpaceState = {
			...grid(["a", "b"]),
			columns: [{ id: "col-1", width: "full", groups: [
				{ id: "g-1", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-2", tabIds: ["b"], activeTabId: "b" },
			], split: 0.5 }],
		};
		const next = studySpaceReducer(state, { type: "unstackToSide", id: "a", direction: -1 });
		assert.deepEqual(next.columns.map((column) => column.groups[0]!.tabIds), [["b"], ["a"]]);
	});

	it("turns a vertical stack into side-by-side columns", () => {
		const state: StudySpaceState = {
			...grid(["a", "b"]),
			columns: [{ id: "col-1", width: "full", groups: [
				{ id: "g-1", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-2", tabIds: ["b"], activeTabId: "b" },
			], split: 0.5 }],
		};
		const next = studySpaceReducer(state, { type: "unstackToSide", id: "a" });
		assert.equal(next.columns.length, 2);
		assert.deepEqual(next.columns.map((column) => column.groups[0]!.tabIds), [["a"], ["b"]]);
	});
});

describe("Ctrl+Shift+Arrow — grow one scale step", () => {
	it("maps each arrow to a resize action", () => {
		assert.deepEqual(resizePaneActionForEvent(key("ArrowDown", { ctrlKey: true, shiftKey: true })),
			{ type: "resizePane", direction: "down" });
		assert.equal(resizePaneActionForEvent(key("ArrowDown", { ctrlKey: true })), null);
	});

	it("grows quarter → half → full and sets the anchor from the arrow", () => {
		let state: StudySpaceState = {
			...grid(["a"]),
			pane: { tileId: "a", scale: "quarter", anchor: "top-left" },
		};
		state = studySpaceReducer(state, { type: "resizePane", direction: "down" });
		assert.deepEqual(state.pane, { tileId: "a", scale: "half", anchor: "bottom" });
		state = studySpaceReducer(state, { type: "resizePane", direction: "right" });
		assert.deepEqual(state.pane, { tileId: "a", scale: "full", anchor: "right" });
		assert.equal(studySpaceReducer(state, { type: "resizePane", direction: "right" }), state);
	});
});
