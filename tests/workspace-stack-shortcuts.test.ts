import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	actionForBinding, eventBinding, KEYBOARD_ACTIONS, workspaceActionForBinding, workspaceFocusOrder,
} from "../src/core/keyboard.ts";
import {
	assertWorkspaceInvariant, duplicateWorkspaceIds, stackTargetForFocus, workspaceReducer,
	type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const col = (id: string, slots: string[][]): WorkspaceColumn => ({
	id, width: 480, slots, windows: slots.map((slot) => slot[0]!),
});
const lay = (columns: WorkspaceColumn[], focusedId: string | null = null): WorkspaceLayout => ({
	columns, floating: {}, focusedId, collapsed: {},
});
const safe = (layout: WorkspaceLayout): void => {
	assert.deepEqual(duplicateWorkspaceIds(layout), []);
	assert.doesNotThrow(() => assertWorkspaceInvariant(layout));
};

/** One focused window in its own column, preceded by a lone window, a stack,
 *  and a window in another column. Stacking the focus targets the cross-column
 *  neighbour, not a tab of the focused window's own slot. */
function focusOrderLayout(): WorkspaceLayout {
	return lay([
		col("col-a", [["chat:a"]]),
		col("col-b", [["chat:b", "chat:c"]]),
		col("col-c", [["chat:c2"]]),
		col("col-d", [["chat:d"]]),
	], "chat:d");
}

describe("T40 — stackTargetForFocus", () => {
	it("returns the previous window across columns, skips tabs in the focused window's own slot, and leaves its input untouched", () => {
		const layout = focusOrderLayout();
		const pristine = JSON.stringify(layout);
		const order = workspaceFocusOrder(layout); // the mirror must stay identical
		assert.deepEqual(order, ["chat:a", "chat:b", "chat:c", "chat:c2", "chat:d"]);

		// The immediate predecessor of chat:d lives in a different column/slot.
		assert.equal(stackTargetForFocus(layout, "chat:d"), "chat:c2");
		assert.equal(stackTargetForFocus(layout, "chat:d"), order[order.indexOf("chat:d") - 1]);

		// chat:b shares chat:c's slot: it is skipped and the search continues to
		// the distinct predecessor in the first column.
		assert.equal(stackTargetForFocus(layout, "chat:c"), "chat:a");

		// First in the sequence, unknown id, and a lone window have no target.
		assert.equal(stackTargetForFocus(layout, "chat:a"), null);
		assert.equal(stackTargetForFocus(layout, "chat:missing"), null);
		assert.equal(stackTargetForFocus(lay([col("col-x", [["chat:x"]])], "chat:x"), "chat:x"), null);
		assert.equal(JSON.stringify(layout), pristine, "the pure helper never mutated its input");
	});

	it("stacking onto that target yields one stack with two tabs, the stacked id active, and a valid invariant", () => {
		const layout = lay([
			col("col-a", [["chat:a"]]),
			col("col-b", [["chat:b"]]),
			col("col-c", [["chat:c"]]),
		], "chat:c");
		const ontoId = stackTargetForFocus(layout, "chat:c");
		assert.equal(ontoId, "chat:b");

		const stacked = workspaceReducer(layout, { type: "stack", id: "chat:c", ontoId: ontoId! });
		assert.deepEqual(stacked.columns.map((column) => column.slots), [[["chat:a"]], [["chat:b", "chat:c"]]]);
		assert.equal(stacked.activeTab?.["chat:b"], "chat:c", "the newly stacked tab is active");
		assert.equal(stacked.focusedId, "chat:c");
		safe(stacked);
	});

	it("splitting that two-tab stack into a tile yields two slots holding each id exactly once", () => {
		const stacked = lay([col("col-a", [["chat:a"]]), col("col-b", [["chat:b", "chat:c"]])], "chat:c");
		assert.deepEqual(stacked.columns[1]?.slots, [["chat:b", "chat:c"]]);

		const split = workspaceReducer(stacked, { type: "split", id: "chat:c", mode: "tile" });
		assert.deepEqual(split.columns[1]?.slots, [["chat:b"], ["chat:c"]]);
		const ids = split.columns.flatMap((column) => (column.slots ?? []).flat());
		assert.equal(ids.filter((id) => id === "chat:b").length, 1);
		assert.equal(ids.filter((id) => id === "chat:c").length, 1);
		safe(split);
	});
});

describe("T40 — registry wiring", () => {
	it("both chords are registered, rebindable workspace actions and normalize from Ctrl+Alt", () => {
		const stack = KEYBOARD_ACTIONS.find((action) => action.id === "ws-stack");
		const split = KEYBOARD_ACTIONS.find((action) => action.id === "ws-split-tab");
		assert.ok(stack, "ws-stack is in the registry");
		assert.ok(split, "ws-split-tab is in the registry");
		assert.equal(stack.scope, "workspace");
		assert.equal(split.scope, "workspace");
		assert.equal(stack.displayOnly, undefined, "rebindable");
		assert.equal(split.displayOnly, undefined, "rebindable");
		assert.equal(stack.binding, "mod+alt+s");
		assert.equal(split.binding, "mod+alt+shift+s");
		assert.ok(stack.label.length > 0);
		assert.ok(split.label.length > 0);

		assert.equal(actionForBinding("mod+alt+s"), "ws-stack");
		assert.equal(actionForBinding("mod+alt+shift+s"), "ws-split-tab");
		assert.equal(workspaceActionForBinding("mod+alt+s", false), "ws-stack");
		assert.equal(workspaceActionForBinding("mod+alt+shift+s", false), "ws-split-tab");
		// mod+alt+ prefix keeps both chords typing-safe in the composer.
		assert.equal(workspaceActionForBinding("mod+alt+s", true), "ws-stack");
		assert.equal(workspaceActionForBinding("mod+alt+shift+s", true), "ws-split-tab");

		const event = { key: "s", code: "KeyS", ctrlKey: true, altKey: true, shiftKey: true } as KeyboardEvent;
		assert.equal(eventBinding(event), "mod+alt+shift+s");
	});
});
