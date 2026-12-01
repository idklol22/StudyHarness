/** T154 — vertical tiling: stacked windows, persisted heights, keyboard moves. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	GROUP_MIN_HEIGHT,
	MAX_GROUPS_PER_COLUMN,
	applyDrop,
	clampGroupHeights,
	columnTileIds,
	parseStudySpace,
	resizeGroupHeights,
	serializeStudySpace,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core";
import { stackBelowPreviousAction, studySpaceActionForWorkspace } from "../src/core/study-space/shortcuts.ts";
import { actionForBinding, KEYBOARD_ACTIONS } from "../src/core/keyboard.ts";

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });

const group = (id: string, tabIds: string[], activeTabId = tabIds[0]!): { id: string; tabIds: string[]; activeTabId: string } => ({
	id, tabIds: [...tabIds], activeTabId,
});

const column = (
	id: string, groups: ReturnType<typeof group>[], heights?: number[],
): Column => ({
	id, width: "half", groups, split: 0.5, ...(heights ? { heights } : {}),
});

const state = (
	columns: Column[], tiles: TileRef[], focusedTileId: string | null = null,
): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(tiles.map((entry) => [entry.id, entry])),
	focusedTileId,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
});

const ZERO = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
const ids = (s: StudySpaceState, columnId: string) => columnTileIds(s.columns.find((c) => c.id === columnId)!);

describe("T154 — stack drop is a window, never a tab", () => {
	it("stack/top and stack/bottom add a separate group with split heights", () => {
		const before = () => state(
			[column("col-1", [group("g-1", ["a"])], [600]), column("col-2", [group("g-2", ["b"])])],
			[tile("a"), tile("b")], "b",
		);
		const above = applyDrop(before(), { kind: "tab", tabId: "b", fromGroupId: "g-2" }, {
			kind: "stack", columnId: "col-1", groupId: "g-1", edge: "top", marker: ZERO,
		});
		assert.deepEqual(ids(above, "col-1"), ["b", "a"]);
		assert.deepEqual(above.columns[0]!.groups.map((g) => g.id), ["g-2", "g-1"]);
		assert.deepEqual(above.columns[0]!.heights, [300, 300]);

		const below = applyDrop(before(), { kind: "tab", tabId: "b", fromGroupId: "g-2" }, {
			kind: "stack", columnId: "col-1", groupId: "g-1", edge: "bottom", marker: ZERO,
		});
		assert.deepEqual(ids(below, "col-1"), ["a", "b"]);
		assert.deepEqual(below.columns[0]!.groups.length, 2, "two windows, not one two-tab window");
		assert.equal(below.focusedTileId, "b");
	});

	it("a column holds at most three windows: the fourth stack is a no-op", () => {
		assert.equal(MAX_GROUPS_PER_COLUMN, 3);
		const full = state(
			[
				column("col-1", [group("g-1", ["a"]), group("g-2", ["b"]), group("g-3", ["c"])]),
				column("col-2", [group("g-4", ["d"])]),
			],
			[tile("a"), tile("b"), tile("c"), tile("d")], "d",
		);
		const dropped = applyDrop(full, { kind: "tab", tabId: "d", fromGroupId: "g-4" }, {
			kind: "stack", columnId: "col-1", groupId: "g-2", edge: "bottom", marker: ZERO,
		});
		assert.equal(dropped, full, "no tab join, no fourth group");
		const stacked = studySpaceReducer(full, { type: "stackWindow", id: "d", ontoId: "b", edge: "bottom" });
		assert.equal(stacked, full);
	});
});

describe("T154 — the reducer's vertical actions", () => {
	it("stackWindow moves the whole window (all its tabs) below the target", () => {
		const before = state(
			[
				column("col-1", [group("g-1", ["a"]), group("g-2", ["x", "y"], "y")]),
				column("col-2", [group("g-3", ["c"])]),
			],
			[tile("a"), tile("x"), tile("y"), tile("c")], "y",
		);
		const after = studySpaceReducer(before, { type: "stackWindow", id: "y", ontoId: "a", edge: "bottom" });
		assert.deepEqual(ids(after, "col-1"), ["a", "x", "y"], "the two-tab window travels intact");
		// The new group's id is globally unique: g-3 already belongs to col-2.
		assert.deepEqual(after.columns[0]!.groups.map((g) => g.id), ["g-1", "g-4"]);
		assert.equal(after.columns[0]!.groups[1]!.activeTabId, "y");
		assert.equal(after.focusedTileId, "y");
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1", "col-2"], "the unrelated column stays");
		assert.deepEqual(ids(after, "col-2"), ["c"]);
	});

	it("unstackWindow pulls a stacked window out into its own column", () => {
		const before = state(
			[column("col-1", [group("g-a", ["a"]), group("g-b", ["b"]), group("g-c", ["c"])])],
			[tile("a"), tile("b"), tile("c")], "b",
		);
		const after = studySpaceReducer(before, { type: "unstackWindow", id: "b" });
		assert.deepEqual(after.columns.map((c) => columnTileIds(c)), [["a", "c"], ["b"]]);
		assert.equal(after.focusedTileId, "b");
		assert.deepEqual(after.columns[0]!.groups.map((g) => g.id), ["g-a", "g-c"]);

		const solo = state([column("col-1", [group("g-a", ["a"])])], [tile("a")], "a");
		assert.equal(studySpaceReducer(solo, { type: "unstackWindow", id: "a" }), solo);
	});

	it("moveWindow swaps windows inside a column, above and below", () => {
		const before = () => state(
			[column("col-1", [
				group("g-a", ["a"]), group("g-b", ["b"]), group("g-c", ["c"]),
			], [300, 400, 500])],
			[tile("a"), tile("b"), tile("c")], "b",
		);
		const up = studySpaceReducer(before(), { type: "moveWindow", id: "b", direction: -1 });
		assert.deepEqual(ids(up, "col-1"), ["b", "a", "c"]);
		assert.deepEqual(up.columns[0]!.heights, [400, 300, 500], "the heights follow their windows");
		assert.equal(up.focusedTileId, "b");
		const down = studySpaceReducer(before(), { type: "moveWindow", id: "b", direction: 1 });
		assert.deepEqual(ids(down, "col-1"), ["a", "c", "b"]);
		assert.deepEqual(down.columns[0]!.heights, [300, 500, 400]);
	});

	it("at an edge a window splits into the neighbouring column", () => {
		const two = () => state(
			[column("col-1", [group("g-a", ["a"])], [600]), column("col-2", [group("g-b", ["b"])], [600])],
			[tile("a"), tile("b")], "b",
		);
		const up = studySpaceReducer(two(), { type: "moveWindow", id: "b", direction: -1 });
		assert.deepEqual(up.columns.map((c) => columnTileIds(c)), [["b", "a"]], "Up takes the left neighbour");
		assert.deepEqual(up.columns[0]!.groups.map((g) => g.id), ["g-b", "g-a"]);
		assert.equal(up.focusedTileId, "b");
		const down = studySpaceReducer(two(), { type: "moveWindow", id: "a", direction: 1 });
		assert.deepEqual(down.columns.map((c) => columnTileIds(c)), [["b", "a"]], "Down takes the right neighbour");

		const solo = state([column("col-1", [group("g-a", ["a"])])], [tile("a")], "a");
		assert.equal(studySpaceReducer(solo, { type: "moveWindow", id: "a", direction: -1 }), solo);
	});

	it("focusStackedWindow walks the groups of one column", () => {
		const before = state(
			[column("col-1", [
				group("g-a", ["a"]), group("g-b", ["b"]), group("g-c", ["c"]),
			])],
			[tile("a"), tile("b"), tile("c")], "b",
		);
		assert.equal(studySpaceReducer(before, { type: "focusStackedWindow", id: "b", direction: -1 }).focusedTileId, "a");
		assert.equal(studySpaceReducer(before, { type: "focusStackedWindow", id: "b", direction: 1 }).focusedTileId, "c");
		assert.equal(studySpaceReducer(before, { type: "focusStackedWindow", id: "a", direction: -1 }), before);
		assert.equal(studySpaceReducer(before, { type: "focusStackedWindow", id: "c", direction: 1 }), before);
	});

	it("closing a stacked window gives its pixels to its neighbour", () => {
		const before = state(
			[column("col-1", [
				group("g-a", ["a"]), group("g-b", ["b"]), group("g-c", ["c"]),
			], [300, 400, 500])],
			[tile("a"), tile("b"), tile("c")], "a",
		);
		const closed = studySpaceReducer(before, { type: "close", id: "a" });
		assert.deepEqual(ids(closed, "col-1"), ["b", "c"]);
		assert.deepEqual(closed.columns[0]!.heights, [700, 500], "a's 300px go to b above the gap");

		const first = studySpaceReducer(before, { type: "close", id: "c" });
		assert.deepEqual(first.columns[0]!.heights, [300, 900], "the last group gives its pixels to b");
	});
});

describe("T154 — persisted heights and the divider rule", () => {
	it("setGroupHeights floors each window at 240px and is persisted", () => {
		const before = state(
			[column("col-1", [group("g-a", ["a"]), group("g-b", ["b"])])],
			[tile("a"), tile("b")], "a",
		);
		const after = studySpaceReducer(before, { type: "setGroupHeights", columnId: "col-1", heights: [100, 900] });
		assert.deepEqual(after.columns[0]!.heights, [GROUP_MIN_HEIGHT, 900]);
		assert.equal(studySpaceReducer(after, { type: "setGroupHeights", columnId: "col-1", heights: [240, 900] }), after);
		assert.deepEqual(parseStudySpace(serializeStudySpace(after)), {
			...after,
			rows: [{ id: "row-1" }],
			columns: after.columns.map((column) => ({ ...column, rowId: "row-1" })),
		}, "heights survive a save/load round trip");
		assert.deepEqual(clampGroupHeights([100, -2, 500]), [240, 240, 500]);
	});

	it("resizing a divider trades pixels without either neighbour going below 240", () => {
		assert.deepEqual(resizeGroupHeights([400, 400], 0, 300), [300, 500]);
		assert.deepEqual(resizeGroupHeights([400, 400], 0, 10), [240, 560]);
		assert.deepEqual(resizeGroupHeights([400, 400], 0, 900), [560, 240]);
	});
});

describe("T154 — shortcut map and cheat-sheet registry", () => {
	it("ws-stack is a vertical split and ws-split-tab is still a tab split", () => {
		const before = () => state(
			[column("col-1", [group("g-a", ["a", "b"])]), column("col-2", [group("g-c", ["c"])])],
			[tile("a"), tile("b"), tile("c")], "c",
		);
		const stack = studySpaceActionForWorkspace("ws-stack", before())!;
		assert.deepEqual(stack, { type: "stackWindow", id: "c", ontoId: "a", edge: "bottom" });
		assert.deepEqual(studySpaceReducer(before(), stack).columns[0]!.groups.map((g) => g.tabIds), [["a", "b"], ["c"]]);
		assert.deepEqual(studySpaceActionForWorkspace("ws-split-tab", before()), { type: "splitTile", id: "c" });
	});

	it("the four new chords have unique registry bindings and cheat-sheet labels", () => {
		const bindings: Record<string, string> = {
			"ws-move-up": "mod+shift+arrowup",
			"ws-move-down": "mod+shift+arrowdown",
			"ws-focus-prev-window": "alt+shift+arrowup",
			"ws-focus-next-window": "alt+shift+arrowdown",
		};
		for (const [id, binding] of Object.entries(bindings)) {
			const def = KEYBOARD_ACTIONS.find((entry) => entry.id === id);
			assert.ok(def, `${id} is in the cheat-sheet registry`);
			assert.equal(def!.binding, binding);
			assert.equal(def!.scope, "workspace");
			assert.ok(def!.label.length > 0);
			assert.equal(actionForBinding(binding), id);
		}
		assert.match(KEYBOARD_ACTIONS.find((entry) => entry.id === "ws-stack")!.label, /below previous window/i);
		assert.match(KEYBOARD_ACTIONS.find((entry) => entry.id === "ws-split-tab")!.label, /tab/i);
	});
});

describe("review fixes — every stack control makes a window, never a tab", () => {
	it("the tile menu and ws-stack share the same 'previous window in reading order' action", () => {
		const before = () => state(
			[
				column("col-1", [group("g-a", ["a", "b"]), group("g-b", ["c"])]),
				column("col-2", [group("g-c", ["d"])]),
			],
			[tile("a"), tile("b"), tile("c"), tile("d")], "d",
		);
		const expected = { type: "stackWindow", id: "d", ontoId: "c", edge: "bottom" } as const;
		assert.deepEqual(stackBelowPreviousAction(before(), "d"), expected);
		assert.deepEqual(studySpaceActionForWorkspace("ws-stack", before()), expected,
			"the chord and the menu handler agree exactly");
		assert.deepEqual(stackBelowPreviousAction(before(), "c"),
			{ type: "stackWindow", id: "c", ontoId: "a", edge: "bottom" },
			"a stacked window's predecessor is the previous GROUP's active tab, not its own tab mate");
		assert.equal(stackBelowPreviousAction(before(), "a"), null, "the first window has no predecessor");
	});

	it("both openTile entry points route stackOn through stackWindow with an explicit edge", () => {
		const shell = readFileSync(new URL("../components/study-space/study-space.tsx", import.meta.url), "utf8");
		const strip = readFileSync(new URL("../components/study-space/tile-strip.tsx", import.meta.url), "utf8");
		for (const [name, source] of [["shell", shell], ["strip", strip]] as const) {
			assert.match(source,
				/type: "stackWindow", id: ref\.id, ontoId: opts\.stackOn, edge: "bottom"/,
				`${name} dispatches a vertical stack`);
			assert.doesNotMatch(source, /type: "stackTile"/, `${name} never uses the tab-join alias`);
		}
	});
});
