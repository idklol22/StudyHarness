/** FIX C — the workspace paging handler must resolve the focused tile's row. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { rowPagingIndex } from "../src/core/study-space/grid.ts";
import { emptyStudySpace, studySpaceReducer, type Column, type StudySpaceState } from "../src/core/study-space/layout.ts";

const column = (id: string, tabId: string, rowId: string): Column => ({
	id, width: "full", split: 0.5, rowId,
	groups: [{ id: `g-${id}`, tabIds: [tabId], activeTabId: tabId }],
});

describe("FIX C — horizontal paging follows the focused row", () => {
	it("the shell queries the row strip and consumes the target slot index", () => {
		const source = readFileSync(new URL("../components/study-space/study-space.tsx", import.meta.url), "utf8");
		assert.match(source, /\[data-dnd-strip\]\[data-row-id=/,
			"paging looks up the focused tile's row strip, not just row 0");
		assert.doesNotMatch(source, /void index/, "the target index is used, not discarded");
		assert.match(source, /rowPagingIndex\(current, rowId, direction\)/);
	});

	it("the pure rule advances within the focused row, never the global column list", () => {
		let state: StudySpaceState = {
			...emptyStudySpace(),
			rows: [{ id: "row-1" }, { id: "row-2" }],
			columns: [column("col-1", "a", "row-1"), column("col-2", "b", "row-1"),
				column("col-3", "c", "row-2"), column("col-4", "d", "row-2")],
			tiles: Object.fromEntries(["a", "b", "c", "d"].map((id) =>
				[id, { id, kind: "pdf" as const, subjectId: "s1", title: id }])),
			focusedTileId: "d",
		};
		state = studySpaceReducer(state, { type: "focus", id: "c" });
		assert.equal(rowPagingIndex(state, "row-2", 1), 1, "focus in row 2 advances within row 2");
		assert.equal(rowPagingIndex(state, "row-1", -1), 1, "row 1 enters at its right edge from outside");
		assert.equal(rowPagingIndex(state, "row-1", 1), 0, "row 1 enters at its left edge from outside");
	});
});
