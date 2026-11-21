import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_COLUMN_WIDTH,
	assertWorkspaceInvariant, duplicateWorkspaceIds, emptyWorkspaceLayout,
	newWindowAction, workspaceReducer,
	type WorkspaceColumn, type WorkspaceLayout, type WorkspaceWindow,
} from "../src/core/workspace.ts";

const col = (id: string, slots: string[][], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({
	id, width, slots, windows: slots.map((slot) => slot[0]!),
});
const lay = (
	columns: WorkspaceColumn[],
	focusedId: string | null = null,
	activeTab?: Record<string, string>,
): WorkspaceLayout => ({
	columns, floating: {}, focusedId, collapsed: {}, ...(activeTab ? { activeTab } : {}),
});
const win = (id: string, refId: string, stackKey?: string): WorkspaceWindow => ({
	id, kind: "reader", refId, title: id, ...(stackKey ? { stackKey } : {}),
});
const dock = (id: string) => ({ type: "dock", id, edge: "right", width: DEFAULT_COLUMN_WIDTH }) as const;
const safe = (layout: WorkspaceLayout): void => {
	assert.deepEqual(duplicateWorkspaceIds(layout), []);
	assert.doesNotThrow(() => assertWorkspaceInvariant(layout));
};

describe("T41 — subject files open as tabs in one shared stack", () => {
	it("1. the first pdf docks right, leaving a single column", () => {
		const start = emptyWorkspaceLayout();
		const first = win("reader:pdf:m1", "pdf:m1", "files");
		const action = newWindowAction(start, first);
		assert.deepEqual(action, dock(first.id));

		const next = workspaceReducer(start, action);
		assert.equal(next.columns.length, 1);
		assert.deepEqual(next.columns[0]!.slots, [["reader:pdf:m1"]]);
		assert.equal(next.focusedId, first.id);
		safe(next);
	});

	it("2. a second distinct pdf stacks onto the first and becomes the active tab", () => {
		const first = win("reader:pdf:m1", "pdf:m1", "files");
		const start = workspaceReducer(emptyWorkspaceLayout(), newWindowAction(emptyWorkspaceLayout(), first));
		const second = win("reader:pdf:m2", "pdf:m2", "files");

		const action = newWindowAction(start, second);
		assert.deepEqual(action, { type: "stack", id: second.id, ontoId: first.id });

		const next = workspaceReducer(start, action);
		assert.equal(next.columns.length, 1);
		assert.deepEqual(next.columns[0]!.slots, [[first.id, second.id]]);
		assert.equal(next.activeTab?.[first.id], second.id);
		assert.equal(next.focusedId, second.id);
		safe(next);
	});

	it("3. a citation instance stacks onto the ACTIVE member; figure and files picker dock", () => {
		const existing = lay(
			[col("a", [["reader:pdf:m1", "reader:note:n1"]])],
			"reader:note:n1",
			{ "reader:pdf:m1": "reader:note:n1" },
		);
		const citation = win("reader:pdf:m1#1", "pdf:m1#1", "files");
		const action = newWindowAction(existing, citation);
		assert.deepEqual(action, { type: "stack", id: citation.id, ontoId: "reader:note:n1" });

		const stacked = workspaceReducer(existing, action);
		assert.deepEqual(stacked.columns[0]!.slots, [[
			"reader:pdf:m1", "reader:note:n1", "reader:pdf:m1#1",
		]]);
		assert.equal(stacked.activeTab?.["reader:pdf:m1"], citation.id);
		assert.equal(stacked.focusedId, citation.id);
		safe(stacked);

		// Figures and the files picker carry no stackKey, so they still dock
		// separately even though a files stack already exists.
		const figure = win("reader:figure:s1", "figure:s1");
		const picker = win("reader:files:files", "files:files");
		assert.deepEqual(newWindowAction(existing, figure), dock(figure.id));
		assert.deepEqual(newWindowAction(existing, picker), dock(picker.id));
	});

	it("4. an unknown stack key with no member docks, without mutating the layout", () => {
		const start = lay([col("a", [["reader:pdf:m1"]])]);
		const snapshot = JSON.stringify(start);
		const stranger = win("reader:pdf:other", "pdf:other", "mystery");
		assert.deepEqual(newWindowAction(start, stranger), dock(stranger.id));

		// A file with the real key still docks until some member exists.
		assert.deepEqual(newWindowAction(emptyWorkspaceLayout(), win("reader:pdf:m2", "pdf:m2", "files")),
			dock("reader:pdf:m2"));
		assert.equal(JSON.stringify(start), snapshot);
	});

	it("5. closing one tab keeps its sibling and leaves a valid, deduped layout", () => {
		const first = win("reader:pdf:m1", "pdf:m1", "files");
		const start = emptyWorkspaceLayout();
		let layout = workspaceReducer(start, newWindowAction(start, first));
		const second = win("reader:pdf:m2", "pdf:m2", "files");
		layout = workspaceReducer(layout, newWindowAction(layout, second));
		assert.deepEqual(layout.columns[0]!.slots, [[first.id, second.id]]);

		layout = workspaceReducer(layout, { type: "close", id: second.id });
		assert.deepEqual(layout.columns[0]!.slots, [[first.id]]);
		assert.deepEqual(duplicateWorkspaceIds(layout), []);
		safe(layout);
	});
});
