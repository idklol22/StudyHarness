/**
 * 04-T143 review fixes — pure regressions for the eight review findings.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertLayoutInvariant,
	emptyStudySpace,
	floatingTabIds,
	studySpaceReducer,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { floatingDecision } from "../src/core/study-space/shortcuts.ts";
import {
	overviewBoxes,
	overviewDropAction,
	overviewFloatBoxes,
	overviewTarget,
} from "../src/core/study-space/overview.ts";

const tile = (id: string, title = `Tile ${id}`): TileRef => ({ id, kind: "pdf", subjectId: "s1", title });
const base = (): StudySpaceState => {
	let state = emptyStudySpace();
	for (const id of ["a", "b", "c"]) state = studySpaceReducer(state, { type: "open", tile: tile(id) });
	return state;
};
const gesture = (over: Partial<Parameters<typeof floatingDecision>[0]> = {}) => ({
	id: "a",
	start: { x: 100, y: 100 },
	point: { x: 100, y: 100 },
	started: true,
	buttons: 1,
	shiftKey: false,
	...over,
});

describe("review 6 — out-of-bounds wins over the top snap band", () => {
	it("a docked tile pulled horizontally outside the strip floats even near its top edge", () => {
		const view = { left: 20, top: 40, width: 800, height: 500 };
		const decision = floatingDecision(gesture({ point: { x: 900, y: view.top + 10 } }), view, { wasDocked: true });
		assert.equal(decision.kind, "float", "the pointer left the strip horizontally");
		assert.deepEqual(floatingDecision(gesture({ point: { x: 300, y: view.top + 10 } }), view, { wasDocked: true }),
			{ kind: "dock", edge: "top" }, "inside the strip the top band still snaps");
	});
	it("the snap band is limited to the strip's horizontal span for floats", () => {
		const view = { left: 20, top: 40, width: 800, height: 500 };
		assert.deepEqual(floatingDecision(gesture({ point: { x: 900, y: view.top + 10 } }), view, { wasDocked: false }),
			{ kind: "move", x: 900, y: 50 });
	});
});

describe("review 1 — a docked tab can join a floating group", () => {
	it("joinTab resolves a float key or carried tab and appends the docked tab atomically", () => {
		let state = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "joinTab", id: "b", ontoId: "a" });
		assert.deepEqual(floatingTabIds("a", state.floating.a!), ["a", "b"]);
		assert.equal(state.floating.a!.activeTabId, "b");
		assert.equal(state.columns[0]!.groups[0]!.tabIds.includes("b"), false);
		assert.equal(state.focusedTileId, "b");
		assert.deepEqual(assertLayoutInvariant(state), []);
	});
	it("a carried tab of a multi-tab float is also a valid target", () => {
		let state = studySpaceReducer(base(), { type: "open", tile: tile("d") });
		state = studySpaceReducer(state, { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "joinTab", id: "d", ontoId: "a" });
		const joined = studySpaceReducer(state, { type: "joinTab", id: "c", ontoId: "d" });
		assert.deepEqual(floatingTabIds("a", joined.floating.a!), ["a", "d", "c"]);
		assert.equal(joined.floating.a!.activeTabId, "c");
		assert.deepEqual(assertLayoutInvariant(joined), []);
	});
});

describe("review 4 — dockTile activates the dropped tab", () => {
	it("an explicit activeTabId wins over the float map key when merging onto a float", () => {
		let state = studySpaceReducer(base(), { type: "open", tile: tile("d") });
		state = studySpaceReducer(state, { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "joinTab", id: "b", ontoId: "a" });
		state = studySpaceReducer(state, { type: "floatTab", id: "c" });
		// Drop the a/b float onto c's tab bar via its non-key tab b.
		const merged = studySpaceReducer(state, { type: "dockTile", id: "a", ontoId: "c", activeTabId: "b" });
		assert.equal(merged.floating.a, undefined);
		assert.deepEqual(floatingTabIds("c", merged.floating.c!), ["c", "a", "b"]);
		assert.equal(merged.floating.c!.activeTabId, "b", "the dropped tab is active, not the float map key");
		assert.equal(merged.focusedTileId, "b");
		assert.deepEqual(assertLayoutInvariant(merged), []);
	});
});

describe("review 8 — overview float cards are drop targets", () => {
	it("the pure target resolution finds the second-row float card and docks onto it", () => {
		let state = base();
		state = studySpaceReducer(state, { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "floatTab", id: "b" });
		const boxes = overviewBoxes(state, 480, 400, 12);
		const floats = overviewFloatBoxes(state, boxes);
		assert.equal(floats.length, 2);
		const target = overviewTarget({ x: floats[1]!.x + 10, y: floats[1]!.y + 10 }, boxes, 12, floats);
		assert.deepEqual(target, { type: "float", floatKey: "b", tabId: "b" });
		const action = overviewDropAction(state, "a", target);
		assert.equal(action.type, "dockTile");
		if (action.type !== "dockTile") return;
		assert.equal(action.id, "a");
		assert.equal(action.ontoId, "b");
		assert.equal(action.activeTabId, "a");
		const docked = studySpaceReducer(state, action);
		assert.deepEqual(floatingTabIds("b", docked.floating.b!), ["b", "a"]);
		assert.equal(docked.floating.b!.activeTabId, "a");
		assert.deepEqual(assertLayoutInvariant(docked), []);
	});
	it("a docked tab dropped on a float card joins that float", () => {
		let state = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		const boxes = overviewBoxes(state, 480, 400, 12);
		const floats = overviewFloatBoxes(state, boxes);
		const action = overviewDropAction(state, "c", { type: "float", floatKey: "a", tabId: "a" });
		assert.deepEqual(action, { type: "joinTab", id: "c", ontoId: "a" });
		const joined = studySpaceReducer(state, action);
		assert.deepEqual(floatingTabIds("a", joined.floating.a!), ["a", "c"]);
		assert.deepEqual(assertLayoutInvariant(joined), []);
	});
});
