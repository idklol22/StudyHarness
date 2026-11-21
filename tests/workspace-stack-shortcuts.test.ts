import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	actionForBinding, eventBinding, kbdEventForAction, KEYBOARD_ACTIONS, workspaceActionForBinding,
	workspaceFocusOrder, type KeymapOverrides,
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

/** The keymap reads localStorage lazily; a tiny shim exercises a user rebind
 *  without a DOM. Same pattern as tests/workspace-shortcuts.test.ts. */
function withOverrides(overrides: KeymapOverrides, run: () => void): void {
	const holder = globalThis as unknown as { window?: unknown };
	const saved = holder.window;
	const store = new Map<string, string>([["lh:keymap", JSON.stringify(overrides)]]);
	holder.window = {
		localStorage: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, value); },
			removeItem: (key: string) => { store.delete(key); },
		},
	};
	try { run(); } finally {
		if (saved === undefined) delete holder.window;
		else holder.window = saved;
	}
}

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

	it("skips floating predecessors and targets only the nearest docked window", () => {
		// Focus order is docked windows first, then floats in zOrder: f2's
		// immediate predecessor is the float f1. The stack reducer rejects a
		// float ontoId, so the helper must skip it and resolve to chat:a.
		const layout: WorkspaceLayout = {
			...lay([col("col-a", [["chat:a"]])], "f2"),
			floating: {
				f1: { x: 0, y: 0, width: 300, height: 200 },
				f2: { x: 40, y: 40, width: 300, height: 200 },
			},
			zOrder: ["f1", "f2"],
		};
		assert.deepEqual(workspaceFocusOrder(layout), ["chat:a", "f1", "f2"]);
		assert.equal(stackTargetForFocus(layout, "f2"), "chat:a");

		const stacked = workspaceReducer(layout, { type: "stack", id: "f2", ontoId: "chat:a" });
		assert.notEqual(stacked, layout, "a docked target makes ws-stack actually change the layout");
		assert.deepEqual(stacked.columns[0]?.slots, [["chat:a", "f2"]]);
		safe(stacked);

		// A layout with only floats has no docked target — targeting one would
		// be a silent no-op, so the helper returns null.
		const floatsOnly: WorkspaceLayout = { ...layout, columns: [] };
		assert.equal(stackTargetForFocus(floatsOnly, "f2"), null);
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

describe("T40 — spec edge cases", () => {
	it("stacking a FLOATING source drops its frame and appends it as the active tab", () => {
		const layout: WorkspaceLayout = {
			...lay([col("col-a", [["chat:a"]]), col("col-b", [["chat:b"]])], "float:x"),
			floating: { "float:x": { x: 120, y: 90, width: 320, height: 240 } },
			zOrder: ["float:x"],
		};
		// Floats come after docked windows in focus order, so the nearest
		// docked predecessor of the float is the last docked window.
		assert.equal(stackTargetForFocus(layout, "float:x"), "chat:b");

		const stacked = workspaceReducer(layout, { type: "stack", id: "float:x", ontoId: "chat:b" });
		assert.equal(stacked.floating["float:x"], undefined, "the float frame is dropped");
		assert.deepEqual(stacked.columns[1]?.slots, [["chat:b", "float:x"]]);
		assert.equal(stacked.activeTab?.["chat:b"], "float:x", "the stacked float is the active tab");
		assert.equal(stacked.focusedId, "float:x");
		safe(stacked);
	});

	it("ws-split-tab on a solo / single-member slot is a reducer no-op", () => {
		const layout = lay([col("col-a", [["chat:solo"]]), col("col-b", [["chat:b"]])], "chat:solo");
		const split = workspaceReducer(layout, { type: "split", id: "chat:solo", mode: "tile" });
		assert.equal(split, layout, "no empty slot is left behind");
		safe(split);
	});

	it("rebinding either action re-routes dispatch through kbdEventForAction", () => {
		assert.equal(kbdEventForAction("ws-stack"), "lh:kbd-ws-stack");
		assert.equal(kbdEventForAction("ws-split-tab"), "lh:kbd-ws-split-tab");

		withOverrides({ "ws-stack": "mod+alt+g" }, () => {
			assert.equal(actionForBinding("mod+alt+g"), "ws-stack");
			assert.equal(workspaceActionForBinding("mod+alt+g", true), "ws-stack");
			assert.equal(kbdEventForAction(actionForBinding("mod+alt+g")!), "lh:kbd-ws-stack",
				"the event is keyed by action id, so the new binding fires the same workspace event");
		});
		withOverrides({ "ws-split-tab": "mod+alt+h" }, () => {
			assert.equal(actionForBinding("mod+alt+h"), "ws-split-tab");
			assert.equal(workspaceActionForBinding("mod+alt+h", true), "ws-split-tab");
			assert.equal(kbdEventForAction(actionForBinding("mod+alt+h")!), "lh:kbd-ws-split-tab");
		});
	});
});
