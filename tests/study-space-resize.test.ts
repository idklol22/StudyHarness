/** 01-T140 — pure exact-pixel resize rules (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds,clampColumnWidth,
	COLUMN_MIN_WIDTH,
	emptyStudySpace,
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	parseStudySpace,
	resizeFloatFrame,
	serializeStudySpace,
	studySpaceReducer,
	type Column,
	type FloatEdge,
	type FloatRect,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { studySpaceActionForWorkspace } from "../src/core/study-space/shortcuts.ts";
import { KEYBOARD_ACTIONS, type KeyAction } from "../src/core/keyboard.ts";

const tile = (id: string, extra: Partial<TileRef> = {}): TileRef => ({
	id,
	kind: "pdf",
	subjectId: "s1",
	title: `Tile ${id}`,
	...extra,
});

const col = (id: string, tileIds: string[], width: Column["width"] = "full", split = 0.5, pxWidth?: number): Column => ({
	id, width, groups: tileIds.length ? [{ id: `g-${id}`, tabIds: tileIds, activeTabId: tileIds[0]! }] : [], split,
	...(pxWidth === undefined ? {} : { pxWidth }),
});

const state = (columns: Column[], tiles: TileRef[], focused: string | null = null): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
	focusedTileId: focused,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});

const frame = (over: Partial<FloatRect> = {}): FloatRect => ({
	x: 100, y: 100, width: 400, height: 320, ...over,
});

describe("clampColumnWidth", () => {
	it("clamps 239 up to the 240px floor", () => {
		assert.equal(clampColumnWidth(239), 240);
		assert.equal(clampColumnWidth(240), 240);
		assert.equal(clampColumnWidth(300), 300);
	});

	it("leaves large finite widths stable", () => {
		assert.equal(clampColumnWidth(10000), 10000);
		assert.equal(clampColumnWidth(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
	});

	it("ignores non-finite and non-number input", () => {
		assert.equal(clampColumnWidth(Number.NaN), null);
		assert.equal(clampColumnWidth(Number.POSITIVE_INFINITY), null);
		assert.equal(clampColumnWidth("300"), null);
		assert.equal(clampColumnWidth(null), null);
	});
});

describe("setColumnPxWidth", () => {
	it("sets an exact width on a zero-tile column without changing preset or split", () => {
		const s0 = state([col("col-1", [])], []);
		const s1 = studySpaceReducer(s0, { type: "setColumnPxWidth", columnId: "col-1", width: 500 });
		assert.notEqual(s1, s0);
		assert.equal(s1.columns[0]!.pxWidth, 500);
		assert.equal(s1.columns[0]!.width, "full");
		assert.equal(s1.columns[0]!.split, 0.5);
		assert.equal(s0.columns[0]!.pxWidth, undefined, "input is untouched");
	});

	it("works on one-tile and N-tile columns and leaves split alone", () => {
		const one = state([col("col-1", ["a"], "half")], [tile("a")]);
		const s1 = studySpaceReducer(one, { type: "setColumnPxWidth", columnId: "col-1", width: 640 });
		assert.equal(s1.columns[0]!.pxWidth, 640);
		assert.equal(s1.columns[0]!.width, "half");
		assert.equal(s1.columns[0]!.split, 0.5);

		const two = state([col("col-1", ["a", "b"], "third", 0.35)], [tile("a"), tile("b")]);
		const s2 = studySpaceReducer(two, { type: "setColumnPxWidth", columnId: "col-1", width: 700 });
		assert.equal(s2.columns[0]!.pxWidth, 700);
		assert.equal(s2.columns[0]!.split, 0.35, "resizing a column never changes split");
	});

	it("clamps below the floor and ignores invalid widths", () => {
		const s = state([col("col-1", [])], []);
		assert.equal(studySpaceReducer(s, { type: "setColumnPxWidth", columnId: "col-1", width: 100 }).columns[0]!.pxWidth, COLUMN_MIN_WIDTH);
		assert.equal(studySpaceReducer(s, { type: "setColumnPxWidth", columnId: "col-1", width: Number.NaN }), s);
	});

	it("returns the same state reference for unknown columns and unchanged widths", () => {
		const s = state([col("col-1", [], "full", 0.5, 500)], []);
		assert.equal(studySpaceReducer(s, { type: "setColumnPxWidth", columnId: "missing", width: 600 }), s);
		assert.equal(studySpaceReducer(s, { type: "setColumnPxWidth", columnId: "col-1", width: 500 }), s);
	});
});

describe("resizeFloatFrame", () => {
	it("resizes east and west edges while keeping the opposite edge fixed", () => {
		const f = frame();
		const east = resizeFloatFrame(f, "e", 50, 0);
		assert.deepEqual(east, { x: 100, y: 100, width: 450, height: 320 });
		assert.equal(f.width, 400, "input is untouched");
		const west = resizeFloatFrame(f, "w", 30, 0);
		assert.deepEqual(west, { x: 130, y: 100, width: 370, height: 320 });
	});

	it("resizes north and south edges while keeping the opposite edge fixed", () => {
		const f = frame();
		assert.deepEqual(resizeFloatFrame(f, "s", 0, 40), { x: 100, y: 100, width: 400, height: 360 });
		assert.deepEqual(resizeFloatFrame(f, "n", 0, 20), { x: 100, y: 120, width: 400, height: 300 });
	});

	it("resizes all four corners on both axes", () => {
		const f = frame();
		const expected: Record<"ne" | "nw" | "se" | "sw", FloatRect> = {
			ne: { x: 100, y: 70, width: 430, height: 350 },
			nw: { x: 70, y: 70, width: 430, height: 350 },
			se: { x: 100, y: 100, width: 430, height: 360 },
			sw: { x: 70, y: 100, width: 430, height: 360 },
		};
		for (const edge of ["ne", "nw", "se", "sw"] as const) {
			const dx = edge.endsWith("e") ? 30 : -30;
			const dy = edge.startsWith("n") ? -30 : 40;
			assert.deepEqual(resizeFloatFrame(f, edge, dx, dy), expected[edge], edge);
		}
	});

	it("clamps at 240 when an edge crosses the opposite edge", () => {
		const f = frame();
		const east = resizeFloatFrame(f, "e", -1000, 0);
		assert.equal(east.width, FLOATING_MIN_WIDTH);
		assert.equal(east.x, f.x);
		const west = resizeFloatFrame(f, "w", 1000, 0);
		assert.equal(west.width, FLOATING_MIN_WIDTH);
		assert.equal(west.x + west.width, f.x + f.width);
		const south = resizeFloatFrame(f, "s", 0, -1000);
		assert.equal(south.height, FLOATING_MIN_HEIGHT);
		const north = resizeFloatFrame(f, "n", 0, 1000);
		assert.equal(north.height, FLOATING_MIN_HEIGHT);
	});

	it("honours a custom minimum", () => {
		const f = frame();
		assert.equal(resizeFloatFrame(f, "e", -1000, 0, 300).width, 300);
	});

	it("returns the same frame reference for invalid input", () => {
		const f = frame();
		assert.equal(resizeFloatFrame(f, "e", Number.NaN, 0), f);
		assert.equal(resizeFloatFrame(f, "bad" as FloatEdge, 10, 10), f);
		assert.equal(resizeFloatFrame(f, "e", 10, Number.NaN), f);
		const bad = { x: Number.NaN, y: 0, width: 10, height: 10 };
		assert.equal(resizeFloatFrame(bad, "e", 10, 0), bad);
	});
});

describe("resizeFloat reducer", () => {
	it("applies a delta through the pure helper and no-ops when unchanged", () => {
		const s = state([col("col-1", ["a"])], [tile("a")], "a");
		const floated = studySpaceReducer(s, { type: "floatTile", id: "a" });
		const before = floated.floating.a!;
		const next = studySpaceReducer(floated, { type: "resizeFloat", id: "a", edge: "e", dx: 60, dy: 0 });
		assert.equal(next.floating.a!.width, before.width + 60);
		assert.equal(studySpaceReducer(next, { type: "resizeFloat", id: "a", edge: "e", dx: Number.NaN, dy: 0 }), next);
	});

	it("treats a resolved frame as authoritative, so render and store agree after a clamp", () => {
		const s = state([col("col-1", ["a"])], [tile("a")], "a");
		const floated = studySpaceReducer(s, { type: "floatTile", id: "a" });
		// A DOM gesture clamps past the 240px floor and sends the resolved frame;
		// the persisted geometry must be exactly that frame, not a re-applied delta.
		const resolved = { x: 12, y: 8, width: 240, height: 240 };
		const next = studySpaceReducer(floated, {
			type: "resizeFloat", id: "a", edge: "e", dx: -1000, dy: -1000, frame: resolved,
		});
		assert.deepEqual(
			{ x: next.floating.a!.x, y: next.floating.a!.y, width: next.floating.a!.width, height: next.floating.a!.height },
			resolved,
		);
		// Invalid / below-floor resolved frames are ignored (no-op identity).
		assert.equal(studySpaceReducer(floated, {
			type: "resizeFloat", id: "a", edge: "e", dx: 0, dy: 0,
			frame: { x: 0, y: 0, width: 200, height: 320 },
		}), floated);
		assert.equal(studySpaceReducer(floated, {
			type: "resizeFloat", id: "a", edge: "e", dx: 0, dy: 0,
			frame: { x: Number.NaN, y: 0, width: 300, height: 320 },
		}), floated);
	});
});

describe("keyboard sizing", () => {
	it("maps grow/shrink width to exact px widths for a docked column", () => {
		const s = state([col("col-1", ["a"], "half")], [tile("a")], "a");
		const grow = studySpaceActionForWorkspace("ws-grow-width", s);
		assert.deepEqual(grow, { type: "setColumnPxWidth", columnId: "col-1", width: 634 });
		const withPx = { ...s, columns: [{ ...s.columns[0]!, pxWidth: 500 }] };
		assert.deepEqual(studySpaceActionForWorkspace("ws-shrink-width", withPx), {
			type: "setColumnPxWidth", columnId: "col-1", width: 460,
		});
	});

	it("maps grow/shrink to float edges for a floating tile", () => {
		const s = state([col("col-1", ["a"])], [tile("a")], "a");
		const floated = studySpaceReducer(s, { type: "floatTile", id: "a" });
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-width", floated), {
			type: "resizeFloat", id: "a", edge: "e", dx: 40, dy: 0,
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-shrink-height", floated), {
			type: "resizeFloat", id: "a", edge: "n", dx: 0, dy: -40,
		});
	});

	it("keeps the cheat-sheet action ids", () => {
		const ids = KEYBOARD_ACTIONS.filter((def) => def.scope === "workspace").map((def) => def.id);
		for (const id of ["ws-grow-width", "ws-shrink-width", "ws-grow-height", "ws-shrink-height"] as KeyAction[]) {
			assert.ok(ids.includes(id), `${id} is registered`);
		}
	});
});

describe("resetSizes", () => {
	it("clears pxWidth and restores split=0.5", () => {
		const s = state([col("col-1", ["a", "b"], "third", 0.3, 600)], [tile("a"), tile("b")]);
		const next = studySpaceReducer(s, { type: "resetSizes" });
		assert.equal(next.columns[0]!.pxWidth, undefined);
		assert.equal(next.columns[0]!.width, "full");
		assert.equal(next.columns[0]!.split, 0.5);
		assert.equal(studySpaceReducer(next, { type: "resetSizes" }), next, "second reset is a no-op");
	});
});

describe("serialize / parse round-trip", () => {
	it("writes pxWidth only when defined and round-trips stably", () => {
		const s = state(
			[col("col-1", ["a"], "half", 0.5, 640), col("col-2", ["b"], "third")],
			[tile("a"), tile("b")],
		);
		const raw = serializeStudySpace(s);
		const parsed = JSON.parse(raw);
		assert.equal(parsed.columns[0]!.pxWidth, 640);
		assert.equal("pxWidth" in parsed.columns[1]!, false);
		assert.deepEqual(serializeStudySpace(parseStudySpace(raw)), raw, "round-trip is stable");
	});

	it("drops invalid pxWidth and keeps the preset", () => {
		const raw = JSON.stringify({
			columns: [{ id: "col-1", width: "half", groups: ["a"].length ? [{ id: `g-${"col-1"}`, tabIds: [...["a"]], activeTabId: ["a"][0]! }] : [], split: 0.5, pxWidth: 200 }],
			tiles: { a: { id: "a", kind: "pdf", subjectId: "s1", title: "A" } },
			floating: {},
		});
		const parsed = parseStudySpace(raw);
		assert.equal(parsed.columns[0]!.pxWidth, undefined);
		assert.equal(parsed.columns[0]!.width, "half");
		const huge = parseStudySpace(raw.replace("200", "10000"));
		assert.equal(huge.columns[0]!.pxWidth, 10000);
	});

	it("starts with one empty half-width column", () => {
		const s = emptyStudySpace();
		assert.equal(s.columns.length, 1);
		assert.equal(s.columns[0]!.width, "half");
		assert.equal(s.floating && Object.keys(s.floating).length, 0);
	});
});
