import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_COLUMN_WIDTH,
	assertWorkspaceInvariant, duplicateWorkspaceIds, focusTab, nextTabId, parseWorkspaceLayout,
	reorderTab, serializeWorkspaceLayout, splitTab, stackWindow, workspaceReducer,
	type Frame, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { actionForBinding, eventBinding, workspaceActionForBinding } from "../src/core/keyboard.ts";

const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const col = (id: string, slots: string[][], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({
	id, width, slots, windows: slots.map((slot) => slot[0]!),
});
const lay = (
	columns: WorkspaceColumn[],
	floating: Record<string, Frame> = {},
	focusedId: string | null = null,
	activeTab?: Record<string, string>,
): WorkspaceLayout => ({
	columns, floating, focusedId, collapsed: {}, ...(activeTab ? { activeTab } : {}),
});
const safe = (layout: WorkspaceLayout): void => {
	assert.deepEqual(duplicateWorkspaceIds(layout), []);
	assert.doesNotThrow(() => assertWorkspaceInvariant(layout));
};

describe("tab stacks — atomic helpers", () => {
	it("stack → float-stack → split → reorder stays invariant-safe and never mutates its input", () => {
		const start = lay([
			col("a", [["chat:anchor", "chat:tab"]]),
			col("b", [["reader:pdf:1", "reader:pdf:1#2"]]),
		], { "followup:t": frame(90, 80) }, "chat:anchor");
		const pristine = JSON.stringify(start);

		const stacked = stackWindow(start, "chat:tab", "reader:pdf:1");
		assert.deepEqual(stacked.columns[1]?.slots, [["reader:pdf:1", "reader:pdf:1#2", "chat:tab"]]);
		assert.deepEqual(stacked.columns[1]?.windows, ["reader:pdf:1"]);
		assert.equal(stacked.activeTab?.["reader:pdf:1"], "chat:tab");
		assert.equal(stacked.focusedId, "chat:tab");
		safe(stacked);

		// Stacking a floating id removes its frame and makes it a tab.
		const floated = stackWindow(stacked, "followup:t", "chat:anchor");
		assert.equal(Object.hasOwn(floated.floating, "followup:t"), false);
		assert.deepEqual(floated.columns[0]?.slots, [["chat:anchor", "followup:t"]]);
		assert.equal(floated.activeTab?.["chat:anchor"], "followup:t");
		safe(floated);

		const split = splitTab(floated, "chat:tab", "tile");
		assert.deepEqual(split.columns[1]?.slots, [["reader:pdf:1", "reader:pdf:1#2"], ["chat:tab"]]);
		safe(split);

		const reordered = reorderTab(split, "chat:tab", "b", 0, 1);
		assert.deepEqual(reordered.columns[1]?.slots, [["reader:pdf:1", "chat:tab", "reader:pdf:1#2"]]);
		safe(reordered);
		assert.equal(JSON.stringify(start), pristine, "none of the steps mutated its input");
	});

	it("stacking onto a tab of the same slot is a no-op reorder, keeping its siblings", () => {
		const start = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:a", { "chat:a": "chat:b" });
		const next = stackWindow(start, "chat:b", "chat:c");
		assert.deepEqual(next.columns[0]?.slots, [["chat:a", "chat:c", "chat:b"]]);
		assert.equal(next.activeTab?.["chat:a"], "chat:b");
		assert.equal(next.focusedId, "chat:b");
		safe(next);
	});

	it("closing the active tab focuses the neighbour on the right, else left, and the last tab prunes its slot", () => {
		const right = lay([col("a", [["chat:b", "chat:a", "chat:c"]])], {}, "chat:a", { "chat:b": "chat:a" });
		const afterRight = workspaceClose(right, "chat:a");
		assert.equal(afterRight.focusedId, "chat:c");
		assert.equal(afterRight.activeTab?.["chat:b"], "chat:c");
		assert.deepEqual(afterRight.columns[0]?.slots, [["chat:b", "chat:c"]]);
		safe(afterRight);

		const left = lay([col("a", [["chat:a", "chat:c", "chat:b"]])], {}, "chat:b", { "chat:a": "chat:b" });
		const afterLeft = workspaceClose(left, "chat:b");
		assert.equal(afterLeft.focusedId, "chat:c");
		assert.deepEqual(afterLeft.columns[0]?.slots, [["chat:a", "chat:c"]]);
		safe(afterLeft);

		const last = workspaceClose(lay([col("a", [["chat:x"]])]), "chat:x");
		assert.deepEqual(last.columns, []);
		assert.equal(last.focusedId, null);
		safe(last);
	});

	it("a float split offsets +32 px from its source; a tile split of a solo tab is a no-op", () => {
		const floating = splitTab(lay([], { "followup:t": frame(10, 20, 300, 200) }, "followup:t"), "followup:t", "float");
		assert.deepEqual(floating.floating["followup:t"], { x: 42, y: 52, width: 300, height: 200 });
		safe(floating);

		const fromStack = splitTab(lay([col("a", [["chat:a", "chat:b"]])], {}, "chat:b"), "chat:b", "float");
		assert.deepEqual(fromStack.floating["chat:b"], {
			x: 112, y: 112, width: DEFAULT_COLUMN_WIDTH, height: 320,
		});
		assert.deepEqual(fromStack.columns[0]?.slots, [["chat:a"]]);
		safe(fromStack);

		const solo = lay([col("a", [["chat:x"]])], {}, "chat:x");
		assert.equal(splitTab(solo, "chat:x", "tile"), solo);
	});
});

describe("nextTabId — pure stack cycling", () => {
	const stack = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:a", { "chat:a": "chat:b" });

	it("starts from the active tab and wraps in both directions", () => {
		assert.equal(nextTabId(stack, "chat:b", 1), "chat:c");
		assert.equal(nextTabId(stack, "chat:b", -1), "chat:a");
		assert.equal(nextTabId(focusTab(stack, "chat:c"), "chat:c", 1), "chat:a");
		assert.equal(nextTabId(focusTab(stack, "chat:a"), "chat:a", -1), "chat:c");
	});

	it("honours the recorded active tab even when a different id is passed", () => {
		const activeC = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:c", { "chat:a": "chat:c" });
		assert.equal(nextTabId(activeC, "chat:a", 1), "chat:a"); // c → wraps to a
		assert.equal(nextTabId(activeC, "chat:a", -1), "chat:b");
	});

	it("no-ops outside a stack", () => {
		assert.equal(nextTabId(lay([col("a", [["chat:x"]])]), "chat:x", 1), null);
		assert.equal(nextTabId(lay([], { "followup:t": frame() }, "followup:t"), "followup:t", -1), null);
		assert.equal(nextTabId(stack, "chat:unknown", 1), null);
	});
});

describe("defensive parse — stacks", () => {
	it("normalises legacy windows and accepts #instance reader ids", () => {
		const legacy = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, windows: ["chat:one", "chat:two"] }],
			floating: { "reader:pdf:doc#2": frame(1, 2) },
			focusedId: "chat:two",
		})!;
		assert.deepEqual(legacy.columns[0]?.slots, [["chat:one"], ["chat:two"]]);
		assert.deepEqual(Object.keys(legacy.floating), ["reader:pdf:doc#2"]);
		safe(legacy);

		const instances = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, slots: [["reader:pdf:doc", "reader:pdf:doc#2"]], windows: ["reader:pdf:doc"] }],
		})!;
		assert.deepEqual(instances.columns[0]?.slots, [["reader:pdf:doc", "reader:pdf:doc#2"]]);
		safe(instances);
	});

	it("repairs a duplicated stacked id, keeps the valid active tab and drops the duplicate frame", () => {
		const repaired = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, slots: [["chat:dup", "chat:keep", "chat:dup"]], windows: ["chat:dup"] }],
			floating: { "chat:dup": frame(5, 5) },
			focusedId: "chat:dup",
			activeTab: { "chat:dup": "chat:keep" },
		})!;
		assert.deepEqual(repaired.columns[0]?.slots, [["chat:dup", "chat:keep"]]);
		assert.deepEqual(repaired.floating, {});
		assert.equal(repaired.activeTab?.["chat:dup"], "chat:keep");
		safe(repaired);
	});

	it("round-trips the anchor-keyed active tab through serialize → parse", () => {
		const layout = lay([col("a", [["chat:a", "chat:b"]])], {}, "chat:b", { "chat:a": "chat:b" });
		assert.deepEqual(parseWorkspaceLayout(serializeWorkspaceLayout(layout)), layout);
	});
});

describe("keyboard rows — alt brackets", () => {
	const key = (init: Record<string, unknown>): KeyboardEvent => ({
		ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init,
	} as KeyboardEvent);

	it("bare Alt chords are rejected while typing and map to the stack actions otherwise", () => {
		assert.equal(workspaceActionForBinding("alt+[", true), null);
		assert.equal(workspaceActionForBinding("alt+]", true), null);
		assert.equal(workspaceActionForBinding("alt+[", false), "ws-prev-tab");
		assert.equal(workspaceActionForBinding("alt+]", false), "ws-next-tab");
		assert.equal(actionForBinding("alt+bracketleft"), "ws-prev-tab");
		assert.equal(eventBinding(key({ key: "]", code: "BracketRight", altKey: true })), "alt+bracketright");
		assert.equal(eventBinding(key({ key: "[", code: "BracketLeft", altKey: true })), "alt+bracketleft");
	});
});

// Local alias so each assertion reads as a reducer action, not an implementation detail.
function workspaceClose(layout: WorkspaceLayout, id: string): WorkspaceLayout {
	return workspaceReducer(layout, { type: "close", id });
}
