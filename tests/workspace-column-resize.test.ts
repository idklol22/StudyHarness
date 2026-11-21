import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FILES_WINDOW_ID, FILE_COLUMN_MIN_WIDTH, MIN_COLUMN_WIDTH,
	assertWorkspaceInvariant, duplicateWorkspaceIds, isFilesStripColumn,
	resizeLastColumn, resizeMainColumn, resizedColumnWidth, resizeTargetId,
	sizeWindow, workspaceReducer,
	type Frame, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const column = (id: string, windows: string[], width = 480): WorkspaceColumn => ({
	id, width, windows, slots: windows.map((window) => [window]),
});
const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const layout = (columns: WorkspaceColumn[], floating: Record<string, Frame> = {}, focusedId: string | null = null): WorkspaceLayout => ({
	columns, floating, focusedId, collapsed: {},
});
const oneColumn = () => layout([column("col-pdf", ["reader:pdf:m1"], 480)]);
const threeColumns = () => layout([
	column("a", ["chat:a"], 400), column("b", ["chat:b"], 400), column("c", ["chat:c"], 400),
]);

describe("resizeColumn — the last column (including a lone one)", () => {
	it("grows a single column to 560 and writes sizes[anchor], leaving the input untouched", () => {
		const start = oneColumn();
		const snapshot = JSON.stringify(start);
		const next = workspaceReducer(start, { type: "resizeColumn", index: 0, dx: 80 });
		assert.equal(next.columns[0]?.width, 560);
		assert.deepEqual(next.sizes, { "reader:pdf:m1": { width: 560 } });
		assert.equal(JSON.stringify(start), snapshot, "input unchanged");
	});

	it("resizes the last column of a three-column layout", () => {
		const start = threeColumns();
		const next = workspaceReducer(start, { type: "resizeColumn", index: 2, dx: 80 });
		assert.deepEqual(next.columns.map((c) => c.width), [400, 400, 480]);
		assert.deepEqual(next.sizes, { "chat:c": { width: 480 } });
		assert.equal(start.columns[2]?.width, 400, "input unchanged");
	});

	it("keeps the old left-neighbour behaviour for indices 0 and 1", () => {
		const start = threeColumns();
		const first = workspaceReducer(start, { type: "resizeColumn", index: 0, dx: 80 });
		assert.deepEqual(first.columns.map((c) => c.width), [480, 400, 400]);
		assert.deepEqual(first.sizes, { "chat:a": { width: 480 } });
		const middle = workspaceReducer(start, { type: "resizeColumn", index: 1, dx: 80 });
		assert.deepEqual(middle.columns.map((c) => c.width), [400, 480, 400]);
		assert.deepEqual(middle.sizes, { "chat:b": { width: 480 } });
		const empty = layout([]);
		assert.equal(resizeLastColumn(empty, 40), empty, "no columns is a no-op");
	});
});

describe("resizedColumnWidth — floors, overrides and no-ops", () => {
	it("clamps a normal column at 280", () => {
		const start = layout([column("a", ["chat:a"], 480)]);
		assert.equal(MIN_COLUMN_WIDTH, 280);
		assert.equal(resizedColumnWidth(start, "a", -1000).columns[0]?.width, MIN_COLUMN_WIDTH);
	});

	it("clamps a files-strip column at 200 (slot-only columns included)", () => {
		assert.equal(FILES_WINDOW_ID, "reader:files:files");
		assert.equal(FILE_COLUMN_MIN_WIDTH, 200);
		const strip = column("col-files", [FILES_WINDOW_ID], 300);
		assert.ok(isFilesStripColumn(strip));
		assert.ok(isFilesStripColumn({ id: "x", width: 200, windows: [], slots: [[FILES_WINDOW_ID]] }));
		assert.ok(!isFilesStripColumn(column("a", ["chat:a"])));
		const start = layout([column("a", ["chat:a"], 400), strip]);
		const next = resizedColumnWidth(start, "col-files", -1000);
		assert.equal(next.columns[1]?.width, 200);
		assert.deepEqual(next.sizes, { [FILES_WINDOW_ID]: { width: 200 } });
	});

	it("preserves a height override and seeds from the rendered width", () => {
		const start: WorkspaceLayout = {
			...layout([column("a", ["chat:a"], 480)]),
			sizes: { "chat:a": { width: 300, height: 160 } },
		};
		const next = resizedColumnWidth(start, "a", 80);
		assert.equal(next.columns[0]?.width, 380);
		assert.deepEqual(next.sizes, { "chat:a": { width: 380, height: 160 } });
	});

	it("no-ops on NaN, unknown ids and an unchanged width", () => {
		const start = layout([column("a", ["chat:a"], 480)]);
		assert.equal(resizedColumnWidth(start, "a", Number.NaN), start);
		assert.equal(resizedColumnWidth(start, "a", Number.POSITIVE_INFINITY), start);
		assert.equal(resizedColumnWidth(start, "missing", 80), start);
		assert.equal(resizedColumnWidth(start, "a", 0), start);
		const floored = layout([column("a", ["chat:a"], MIN_COLUMN_WIDTH)]);
		assert.equal(resizedColumnWidth(floored, "a", -80), floored);
	});
});

describe("resizeTargetId — docked focus fallback", () => {
	it("returns the focused docked id, else the first docked id, never a float", () => {
		const start = layout([
			column("a", ["chat:a"], 400), column("b", ["chat:b"], 400),
		], { "chat:float": frame() }, "chat:b");
		assert.equal(resizeTargetId(start), "chat:b");
		assert.equal(resizeTargetId({ ...start, focusedId: null }), "chat:a");
		assert.equal(resizeTargetId({ ...start, focusedId: "chat:float" }), "chat:a");
		assert.equal(resizeTargetId(layout([], { "chat:float": frame() }, "chat:float")), null);
	});

	it("sizeWindow with the fallback changes a one-window column", () => {
		const start = oneColumn();
		const target = resizeTargetId(start);
		assert.equal(target, "reader:pdf:m1");
		const next = sizeWindow(start, target!, 40, 0);
		assert.deepEqual(next.sizes, { "reader:pdf:m1": { width: 520 } });
		assert.equal(start.sizes, undefined, "input unchanged");
	});
});

describe("resizeMainColumn — the host splitter target", () => {
	it("grows the rightmost non-strip column, leaving the strip and floats alone", () => {
		const strip = column("col-files", [FILES_WINDOW_ID], 240);
		const start = layout([column("a", ["chat:a"], 400), strip], { "chat:x": frame() }, "chat:a");
		// The splitter negates the pointer delta, so a 60px left drag (dx = -60)
		// arrives here as +60 and grows the column by 60.
		const next = resizeMainColumn(start, 60);
		assert.deepEqual(next.columns.map((c) => c.width), [460, 240]);
		assert.deepEqual(next.sizes, { "chat:a": { width: 460 } });
		assert.deepEqual(next.floating, start.floating);
		assert.equal(next.columns[1], start.columns[1], "strip column untouched");
	});

	it("falls back to the only/strip column and no-ops with zero columns", () => {
		const onlyStrip = layout([column("col-files", [FILES_WINDOW_ID], 240)]);
		assert.equal(resizeMainColumn(onlyStrip, -40).columns[0]?.width, FILE_COLUMN_MIN_WIDTH);
		assert.equal(resizeMainColumn(oneColumn(), 40).columns[0]?.width, 520);
		const empty = layout([]);
		assert.equal(resizeMainColumn(empty, 40), empty);
	});
});

describe("workspace invariant after every resize", () => {
	it("never introduces duplicate window or column ids", () => {
		const start = layout([
			column("a", ["chat:a", "chat:a2"], 400),
			column("b", ["reader:pdf:m1"], 400),
			column("col-files", [FILES_WINDOW_ID], 240),
		], { "chat:float": frame() }, "reader:pdf:m1");
		const steps: WorkspaceLayout[] = [];
		let current = start;
		steps.push(current = workspaceReducer(current, { type: "resizeColumn", index: 0, dx: 40 }));
		steps.push(current = workspaceReducer(current, { type: "resizeColumn", index: 1, dx: 40 }));
		steps.push(current = workspaceReducer(current, { type: "resizeColumn", index: 2, dx: 40 }));
		steps.push(current = resizeLastColumn(current, -40));
		steps.push(current = resizeMainColumn(current, 40));
		steps.push(current = resizedColumnWidth(current, "b", 40));
		const target = resizeTargetId(current);
		assert.ok(target);
		steps.push(current = sizeWindow(current, target!, 40, 0));
		for (const step of steps) {
			assertWorkspaceInvariant(step);
			assert.deepEqual(duplicateWorkspaceIds(step), []);
			assert.equal(new Set(step.columns.map((c) => c.id)).size, step.columns.length);
		}
	});
});
