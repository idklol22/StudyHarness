/**
 * 01-AQD-r1 — regression tests for audit findings in the pure Workspace core.
 * Every case reproduces a concrete bug fixed in this round:
 *  1. restoreQuarter resurrected closed tabs / orphaned newly opened tiles;
 *  2. new group ids were unique only inside one column;
 *  3. follow-up depth was counted twice, blocking a legal third-level chat;
 *  4. a wiki candidate without fileName threw on every editor render;
 *  5. a corrupt shortcut override crashed the global key handler;
 *  6. overviewTarget reported "after" for partial tab boxes (NaN midpoint);
 *  7. static canonical chords shadowed rebound gallery bindings;
 *  8. two gallery cards advertised actions they never dispatched.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertLayoutInvariant,
	canonicalShortcutActive,
	emptyStudySpace,
	followUpOpenAction,
	loadShortcutOverrides,
	overviewTarget,
	resolveWikiLink,
	STUDY_SPACE_KEYS_STORAGE,
	studySpaceReducer,
	studySpaceShortcutAction,
} from "../src/core";

const tile = (id: string, extra: Record<string, unknown> = {}) => ({
	id, kind: "chat" as const, subjectId: "s", title: id, state: extra,
});

function withTiles(...ids: string[]) {
	let state = emptyStudySpace();
	for (const id of ids) state = studySpaceReducer(state, { type: "open", tile: tile(id), opts: { newColumn: true } });
	return state;
}

describe("01-AQD-r1 — core Workspace audit fixes", () => {
	it("restoreQuarter drops a tile closed while quartered", () => {
		let state = withTiles("a", "b");
		state = studySpaceReducer(state, { type: "setQuarter", id: "a", quadrant: "tl" });
		state = studySpaceReducer(state, { type: "close", id: "b" });
		state = studySpaceReducer(state, { type: "restoreQuarter" });
		assert.deepEqual(Object.keys(state.tiles), ["a"]);
		assert.deepEqual(assertLayoutInvariant(state), [], "no phantom tab");
	});

	it("restoreQuarter gives a tile opened while quartered a real slot", () => {
		let state = withTiles("x");
		state = studySpaceReducer(state, { type: "setQuarter", id: "x", quadrant: "tl" });
		state = studySpaceReducer(state, { type: "open", tile: tile("y"), opts: { newColumn: true } });
		state = studySpaceReducer(state, { type: "restoreQuarter" });
		assert.deepEqual(Object.keys(state.tiles).sort(), ["x", "y"]);
		const placed = state.columns.flatMap((column) => column.groups.flatMap((group) => group.tabIds));
		assert.deepEqual(placed.sort(), ["x", "y"], "both tiles are visible again");
		assert.deepEqual(assertLayoutInvariant(state), []);
	});

	it("stackWindow cannot duplicate a group id used in another column", () => {
		let state = withTiles("a", "b", "c");
		state = studySpaceReducer(state, { type: "stackWindow", id: "a", ontoId: "b", edge: "top" });
		const ids = state.columns.flatMap((column) => column.groups.map((group) => group.id));
		assert.equal(new Set(ids).size, ids.length, `group ids must be global: ${ids.join(", ")}`);
	});

	it("a legal third-level follow-up is no longer double-counted", () => {
		let state = withTiles("a");
		state = studySpaceReducer(state, {
			type: "open", tile: tile("b", { parentTileId: "a", depth: 2 }), opts: { newColumn: true },
		});
		const action = followUpOpenAction(state, "b", "hello", tile("c", { parentTileId: "b", depth: 3 }));
		assert.ok(action, "a depth-2 parent may still spawn a depth-3 child");
		if (action && action.type === "open") assert.equal(action.tile.state?.depth, 3);
	});

	it("wiki links resolve by title without throwing on a missing fileName", () => {
		const candidates = [{ id: "m1", title: "Foo Bar", subjectId: "s1" }] as never;
		assert.equal(resolveWikiLink("Foo Bar", candidates)?.materialId, "m1");
		assert.equal(resolveWikiLink("Foo Bar.md", candidates)?.materialId, "m1");
	});

	it("corrupt shortcut overrides are ignored, never thrown at key handlers", () => {
		const store = new Map<string, string>([[STUDY_SPACE_KEYS_STORAGE, '{"ws-gather":123,"ws-quarter-1":42}']]);
		const storage = {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, value); },
			removeItem: (key: string) => { store.delete(key); },
		};
		assert.deepEqual(loadShortcutOverrides(storage), {});
		assert.equal(canonicalShortcutActive("mod+alt+1", loadShortcutOverrides(storage)), true);
	});

	it("the canonical map releases an old chord and honours a rebound one", () => {
		assert.equal(canonicalShortcutActive("mod+alt+1", { "ws-quarter-1": "mod+alt+y" }), false);
		assert.equal(canonicalShortcutActive("mod+alt+y", { "ws-quarter-1": "mod+alt+y" }), false);
		assert.equal(canonicalShortcutActive("mod+alt+1", { "ws-gather": "mod+alt+1" }), false);
		assert.equal(canonicalShortcutActive("mod+alt+1", {}), true);
	});

	it("the cycle-size and restore-layout gallery cards dispatch real actions", () => {
		let state = withTiles("a");
		state = studySpaceReducer(state, { type: "setQuarter", id: "a", quadrant: "tl" });
		assert.deepEqual(studySpaceShortcutAction("ws-cycle-size", state), { type: "cycleWindowSize", id: "a" });
		assert.deepEqual(studySpaceShortcutAction("ws-restore-layout", state), { type: "restoreQuarter" });
	});

	it("overviewTarget splits a partial tab box at the effective midpoint", () => {
		const boxes = [{ columnId: "c1", groupId: "g1", x: 0, w: 200, rowId: "row-1", tabs: [{ tileId: "t1", y: 0, h: 48 }] }];
		assert.equal((overviewTarget({ x: 50, y: 10 }, boxes as never, 100) as { edge: string }).edge, "before");
		assert.equal((overviewTarget({ x: 150, y: 10 }, boxes as never, 100) as { edge: string }).edge, "after");
	});
});
