/** FIX C — quarter mode saves the layout and restores it without losing tabs. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds,
	emptyStudySpace,
	parseStudySpace,
	serializeStudySpace,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: id });
const column = (id: string, tabIds: string[], width: Column["width"] = "third"): Column => ({
	id, width, split: 0.5,
	groups: [{ id: `g-${id}`, tabIds, activeTabId: tabIds[0]! }],
});
const base = (): StudySpaceState => ({
	...emptyStudySpace(),
	columns: [column("col-1", ["a"]), column("col-2", ["b"]), column("col-3", ["c", "d"])],
	tiles: Object.fromEntries(["a", "b", "c", "d"].map((id) => [id, tile(id)])),
	focusedTileId: "c",
});

describe("FIX C — quarter restore", () => {
	it("saves the original layout once and restores every column and tab", () => {
		const before = base();
		const quartered = studySpaceReducer(before, { type: "setQuarter", id: "c", quadrant: "tl" });
		assert.deepEqual(
			quartered.quarterSnapshot?.columns.map((c) => columnTileIds(c)),
			before.columns.map((c) => columnTileIds(c)),
			"the untouched layout is captured before rearranging",
		);
		const moved = studySpaceReducer(quartered, { type: "setQuarter", id: "c", quadrant: "br" });
		assert.equal(moved.quarterSnapshot, quartered.quarterSnapshot,
			"moving between corners does not overwrite the snapshot");
		assert.notDeepEqual(moved.columns, before.columns, "quarter mode still rearranges the live view");
		const restored = studySpaceReducer(moved, { type: "restoreQuarter" });
		assert.deepEqual(restored.columns, before.columns, "restore puts every column back");
		assert.deepEqual(restored.columns.map((c) => columnTileIds(c)),
			[["a"], ["b"], ["c", "d"]], "no tab or tile content is lost");
		assert.equal(restored.quarter, null);
		assert.equal(restored.quarterSnapshot, null);
		assert.equal(restored.focusedTileId, "c");
	});

	it("is a no-op without a snapshot and keeps other actions' contracts", () => {
		const before = base();
		assert.equal(studySpaceReducer(before, { type: "restoreQuarter" }), before);
		const focused = studySpaceReducer(before, { type: "focus", id: "a" });
		assert.equal(focused.quarterSnapshot, undefined, "unrelated actions never add a snapshot");
		assert.deepEqual(focused.columns, before.columns);
	});

	it("serializes the marker and snapshot so reload can still restore", () => {
		const quartered = studySpaceReducer(base(), { type: "setQuarter", id: "c", quadrant: "bl" });
		const json = JSON.parse(serializeStudySpace(quartered));
		assert.deepEqual(json.quarter, { tileId: "c", quadrant: "bl" });
		assert.ok(Array.isArray(json.quarterSnapshot?.columns), "the snapshot survives the save");
		const loaded = parseStudySpace(serializeStudySpace(quartered));
		assert.deepEqual(loaded.quarter, { tileId: "c", quadrant: "bl" });
		assert.deepEqual(loaded.quarterSnapshot?.columns.map((c) => columnTileIds(c)),
			[["a"], ["b"], ["c", "d"]]);
		const restored = studySpaceReducer(loaded, { type: "restoreQuarter" });
		assert.deepEqual(restored.columns.map((c) => columnTileIds(c)), [["a"], ["b"], ["c", "d"]]);
	});

	it("drops corrupt markers instead of throwing", () => {
		const raw = JSON.stringify({
			...JSON.parse(serializeStudySpace(base())),
			quarter: { tileId: "missing", quadrant: "tl" },
			quarterSnapshot: { columns: "not-an-array" },
		});
		const parsed = parseStudySpace(raw);
		assert.equal(parsed.quarter, undefined);
		assert.equal(parsed.quarterSnapshot, undefined);
	});
});
