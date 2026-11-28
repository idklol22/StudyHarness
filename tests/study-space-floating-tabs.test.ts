/**
 * 04-T143 — pure free-floating + tab docking rules (node:test via tsx).
 * No DOM: every gesture/state decision is exercised through the core API.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertLayoutInvariant,
	emptyStudySpace,
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	floatingTabIds,
	groupForTile,
	parseStudySpace,
	readingOrder,
	resizeFloatFrame,
	serializeStudySpace,
	studySpaceReducer,
	type FloatRect,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { floatingDecision, type FloatingDecisionView } from "../src/core/study-space/shortcuts.ts";

const tile = (id: string, extra: Partial<TileRef> = {}): TileRef => ({
	id, kind: "pdf", subjectId: "s1", title: `Tile ${id}`, ...extra,
});

const base = (): StudySpaceState => {
	let state = emptyStudySpace();
	state = studySpaceReducer(state, { type: "open", tile: tile("a") });
	state = studySpaceReducer(state, { type: "open", tile: tile("b") });
	state = studySpaceReducer(state, { type: "open", tile: tile("c") });
	return state;
};

const view: FloatingDecisionView = { left: 20, top: 40, width: 800, height: 500 };
const gesture = (over: Partial<Parameters<typeof floatingDecision>[0]> = {}) => ({
	id: "a",
	start: { x: 100, y: 100 },
	point: { x: 100, y: 100 },
	started: true,
	buttons: 1,
	shiftKey: false,
	...over,
});

describe("floatingDecision", () => {
	it("ignores hover and sub-threshold movement", () => {
		assert.deepEqual(floatingDecision(gesture({ buttons: 0, point: { x: 500, y: 700 } }), view, { wasDocked: true }), { kind: "none" });
		assert.deepEqual(floatingDecision(gesture({ point: { x: 103, y: 102 } }), view, { wasDocked: true }), { kind: "none" });
		assert.deepEqual(floatingDecision(gesture({ started: false, point: { x: 104, y: 100 } }), view, { wasDocked: true }), { kind: "none" });
	});

	it("frees a docked tile at the drop point with the grab offset kept and clamped", () => {
		const decision = floatingDecision(gesture({ point: { x: 400, y: 700 } }), view, { wasDocked: true });
		assert.equal(decision.kind, "float");
		if (decision.kind !== "float") return;
		// strip origin + drag delta, never negative.
		assert.equal(decision.x, 20 + 300);
		assert.equal(decision.y, 40 + 600);
		assert.equal(decision.width, view.width);
		assert.equal(decision.height, view.height);
		const clamped = floatingDecision(gesture({ start: { x: 400, y: 400 }, point: { x: 10, y: 10 } }), view, { wasDocked: true });
		assert.deepEqual(clamped, { kind: "float", x: 0, y: 0, width: view.width, height: view.height });
	});

	it("snaps only at the top edge; left, right and bottom never snap", () => {
		const top = floatingDecision(gesture({ point: { x: 300, y: view.top + 10 } }), view, { wasDocked: true });
		assert.deepEqual(top, { kind: "dock", edge: "top" });
		for (const point of [
			{ x: view.left + 5, y: 300 },
			{ x: view.left + view.width - 5, y: 300 },
			{ x: 300, y: view.top + view.height - 5 },
		]) {
			assert.equal(floatingDecision(gesture({ point }), view, { wasDocked: true }).kind, "none", JSON.stringify(point));
		}
	});

	it("Shift disables the top snap", () => {
		// Docked + Shift + in-bounds stays docked (no snap, nothing to float).
		assert.deepEqual(
			floatingDecision(gesture({ point: { x: 300, y: view.top + 6 }, shiftKey: true }), view, { wasDocked: true }),
			{ kind: "none" },
		);
		// Floating + Shift + top band is a free move at the exact drop point.
		assert.deepEqual(
			floatingDecision(gesture({ point: { x: 300, y: view.top + 6 }, shiftKey: true }), view, { wasDocked: false }),
			{ kind: "move", x: 300, y: view.top + 6 },
		);
	});

	it("a floating tile stays exactly where dropped", () => {
		assert.deepEqual(
			floatingDecision(gesture({ point: { x: 612, y: 705 } }), view, { wasDocked: false }),
			{ kind: "move", x: 612, y: 705 },
		);
	});

	it("a custom threshold and snap margin are honoured", () => {
		assert.deepEqual(floatingDecision(gesture({ point: { x: 108, y: 100 }, threshold: 20 }), view, { wasDocked: false }), { kind: "none" });
		assert.equal(floatingDecision(gesture({ point: { x: 300, y: view.top + 40 } }), view, { wasDocked: true, snapMargin: 60 }).kind, "dock");
	});
});

describe("floatTab / floatTile", () => {
	it("docked drag-out creates a float while the parent group and other tabs stay", () => {
		const before = base();
		const group = before.columns[0]!.groups[0]!;
		assert.deepEqual(group.tabIds, ["a", "b", "c"]);
		const after = studySpaceReducer(before, { type: "floatTab", id: "b", rect: { x: 120, y: 80, width: 400, height: 300 } });
		assert.deepEqual(after.columns[0]!.groups[0]!.tabIds, ["a", "c"], "the group survives without b");
		assert.equal(after.columns[0]!.groups[0]!.activeTabId, "c", "the surviving group repairs its active tab");
		assert.equal(after.floating.b?.x, 120);
		assert.deepEqual(after.floating.b?.tabIds, ["b"]);
		assert.equal(after.floating.b?.groupId, group.id);
		assert.deepEqual(assertLayoutInvariant(after), []);
	});

	it("leaves exactly one copy of a tab and is idempotent", () => {
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		assert.equal(readingOrder(floated).filter((id) => id === "a").length, 1);
		assert.equal(groupForTile(floated, "a"), undefined);
		assert.equal(studySpaceReducer(floated, { type: "floatTab", id: "a" }), floated, "repeat float is a no-op");
		// floatTile stays the alias for old callers.
		const aliased = studySpaceReducer(base(), { type: "floatTile", id: "a" });
		assert.deepEqual(aliased.floating.a, floated.floating.a);
	});

	it("a float carries tab ids and the highest z on focus", () => {
		let state = base();
		state = studySpaceReducer(state, { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "floatTab", id: "b" });
		assert.ok(state.floating.b!.z > state.floating.a!.z);
		state = studySpaceReducer(state, { type: "raiseFloat", id: "a" });
		assert.ok(state.floating.a!.z > state.floating.b!.z, "focused float comes to the front");
		assert.equal(studySpaceReducer(state, { type: "raiseFloat", id: "a" }), state, "raising the top float is a no-op");
	});
});

describe("dockTile", () => {
	it("onto a tab joins that group as its active tab and removes the float atomically", () => {
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "b" });
		const docked = studySpaceReducer(floated, { type: "dockTile", id: "b", ontoId: "c" });
		assert.deepEqual(docked.columns[0]!.groups[0]!.tabIds, ["a", "c", "b"]);
		assert.equal(docked.columns[0]!.groups[0]!.activeTabId, "b");
		assert.equal(docked.focusedTileId, "b");
		assert.equal(docked.floating.b, undefined);
		assert.equal(readingOrder(docked).filter((id) => id === "b").length, 1);
		assert.deepEqual(assertLayoutInvariant(docked), []);
		assert.equal(studySpaceReducer(docked, { type: "dockTile", id: "b", ontoId: "c" }), docked, "repeat dock is a no-op");
	});

	it("inserts a fresh group with newGroup and restores the origin slot otherwise", () => {
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "b" });
		const fresh = studySpaceReducer(floated, { type: "dockTile", id: "b", columnId: "col-1", newGroup: true });
		assert.equal(fresh.columns[0]!.groups.length, 2);
		assert.ok(fresh.columns[0]!.groups.some((group) => group.tabIds.length === 1 && group.tabIds[0] === "b"),
			"the float lands in its own fresh group");
		const restored = studySpaceReducer(floated, { type: "dockTile", id: "b", columnId: "col-1", index: 0 });
		assert.deepEqual(restored.columns[0]!.groups[0]!.tabIds, ["b"], "the origin slot is restored");
		assert.equal(restored.columns[0]!.groups[0]!.activeTabId, "b");
		assert.equal(restored.floating.b, undefined);
	});

	it("docks every tab of a multi-tab float into the target group", () => {
		const withGroup: StudySpaceState = {
			...base(),
			columns: [{
				id: "col-1", width: "full", split: 0.5,
				groups: [{ id: "g-keep", tabIds: ["c"], activeTabId: "c" }],
			}],
			floating: {
				a: {
					x: 10, y: 10, width: 400, height: 300, z: 5,
					groupId: "g-old", tabIds: ["a", "b"], activeTabId: "b", tabIndex: 0,
				},
			},
		};
		const docked = studySpaceReducer(withGroup, { type: "dockTile", id: "a", ontoId: "c" });
		assert.deepEqual(docked.columns[0]!.groups[0]!.tabIds, ["c", "a", "b"]);
		assert.equal(docked.columns[0]!.groups[0]!.activeTabId, "a");
		assert.deepEqual(docked.floating, {});
		assert.deepEqual(assertLayoutInvariant(docked), []);
	});

	it("dropping onto another float's tab bar merges its tabs there", () => {
		let state = base();
		state = studySpaceReducer(state, { type: "floatTab", id: "a" });
		state = studySpaceReducer(state, { type: "floatTab", id: "b" });
		const merged = studySpaceReducer(state, { type: "dockTile", id: "b", ontoId: "a" });
		assert.deepEqual(floatingTabIds("a", merged.floating.a!), ["a", "b"]);
		assert.equal(merged.floating.a!.activeTabId, "b");
		assert.equal(merged.floating.b, undefined);
		assert.deepEqual(assertLayoutInvariant(merged), []);
	});

	it("close removes a float from both the strip and the float map", () => {
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		const closed = studySpaceReducer(floated, { type: "close", id: "a" });
		assert.equal(closed.floating.a, undefined);
		assert.equal(closed.tiles.a, undefined);
		assert.equal(groupForTile(closed, "a"), undefined);

		const carried: StudySpaceState = {
			...base(),
			columns: [{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-1", tabIds: ["c"], activeTabId: "c" }] }],
			floating: { a: { x: 0, y: 0, width: 400, height: 300, z: 1, tabIds: ["a", "b"], activeTabId: "b" } },
		};
		const closedCarried = studySpaceReducer(carried, { type: "close", id: "b" });
		assert.deepEqual(closedCarried.floating.a?.tabIds, ["a"]);
		assert.deepEqual(assertLayoutInvariant(closedCarried), []);
	});
});

describe("frames and persistence", () => {
	it("resize clamps at the 240px floor on both axes", () => {
		const frame: FloatRect = { x: 100, y: 100, width: 400, height: 320 };
		assert.equal(resizeFloatFrame(frame, "e", -1000, 0).width, FLOATING_MIN_WIDTH);
		assert.equal(resizeFloatFrame(frame, "s", 0, -1000).height, FLOATING_MIN_HEIGHT);
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		const clamped = studySpaceReducer(floated, {
			type: "setFloatFrame", id: "a", x: 10, y: 12, width: 100, height: 120,
		});
		assert.equal(clamped.floating.a!.width, FLOATING_MIN_WIDTH);
		assert.equal(clamped.floating.a!.height, FLOATING_MIN_HEIGHT);
	});

	it("round-trips a group-bearing float and repairs malformed records", () => {
		const floated = studySpaceReducer(base(), { type: "floatTab", id: "a" });
		const raw = serializeStudySpace(floated);
		const parsed = parseStudySpace(raw);
		assert.equal(parsed.floating.a?.groupId, floated.floating.a!.groupId);
		assert.deepEqual(parsed.floating.a?.tabIds, ["a"]);
		assert.equal(parsed.floating.a?.activeTabId, "a");
		assert.deepEqual(assertLayoutInvariant(parsed), []);

		const corrupt = JSON.parse(raw);
		corrupt.floating.a.tabIds = ["a", "missing", "b"];
		corrupt.floating.a.activeTabId = "missing";
		corrupt.floating.b = { x: 0, y: 0, width: Number.NaN, height: 300, z: 2 };
		const repaired = parseStudySpace(JSON.stringify(corrupt));
		assert.deepEqual(repaired.floating.a?.tabIds, ["a", "b"]);
		assert.equal(repaired.floating.a?.activeTabId, "a");
		assert.equal(repaired.floating.b, undefined, "a malformed frame is dropped");
		assert.deepEqual(assertLayoutInvariant(repaired), []);
	});

	it("never leaves an id both docked and floating after parsing", () => {
		const raw = JSON.stringify({
			columns: [{
				id: "col-1", width: "full", split: 0.5,
				groups: [{ id: "g-1", tabIds: ["a", "b", "c"], activeTabId: "a" }],
			}],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
			floating: {
				b: { x: 10, y: 10, width: 400, height: 300, z: 1, groupId: "g-1", tabIds: ["b", "c"], activeTabId: "c" },
			},
		});
		const parsed = parseStudySpace(raw);
		assert.deepEqual(parsed.columns[0]!.groups[0]!.tabIds, ["a"]);
		assert.deepEqual(floatingTabIds("b", parsed.floating.b!), ["b", "c"]);
		assert.deepEqual(assertLayoutInvariant(parsed), []);
	});
});
