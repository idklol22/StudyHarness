/** 01-T140 — pure exact-pixel resize rules (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds,clampColumnWidth,
	COLUMN_MIN_WIDTH,
	emptyStudySpace,
	parseStudySpace,
	serializeStudySpace,
	studySpaceReducer,
	type Column,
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
	});
});
