import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHEAT_SHEET_SCOPES } from "../components/keyboard-shortcuts.tsx";
import { SCOPES } from "../components/settings/keyboard-section.tsx";
import {
	actionForBinding,
	eventBinding,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
	workspaceActionForBinding,
	workspaceFocusOrder,
	type KeymapOverrides,
} from "../src/core/keyboard.ts";
import type { WorkspaceLayout } from "../src/core/workspace.ts";

function press(init: { key: string; code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }): KeyboardEvent {
	return { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init } as KeyboardEvent;
}

/** The keymap reads localStorage lazily; a tiny shim lets these stay pure
 *  (no DOM, no rendering) while still exercising a user rebind. */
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

describe("workspace chords — binding → action → event", () => {
	it("Ctrl+Alt+← and Meta+Alt+← both normalize to mod+alt+arrowleft", () => {
		const ctrl = eventBinding(press({ key: "ArrowLeft", code: "ArrowLeft", ctrlKey: true, altKey: true }));
		const meta = eventBinding(press({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true, altKey: true }));
		assert.equal(ctrl, "mod+alt+arrowleft");
		assert.equal(meta, "mod+alt+arrowleft");
		assert.equal(actionForBinding(ctrl), "ws-snap-left");
		assert.equal(actionForBinding(meta), "ws-snap-left");
	});

	it("actionForBinding maps every dispatchable default, including every workspace default", () => {
		for (const def of KEYBOARD_ACTIONS) {
			if (def.displayOnly) continue; // surface-owned rows never dispatch
			assert.equal(actionForBinding(def.binding), def.id, def.binding);
		}
	});

	it("kbdEventForAction is the one event the workspace listens for", () => {
		assert.equal(kbdEventForAction("ws-snap-left"), "lh:kbd-ws-snap-left");
		assert.equal(kbdEventForAction(actionForBinding("mod+alt+arrowright")!), "lh:kbd-ws-snap-right");
	});
});

describe("workspaceActionForBinding — typing guard", () => {
	it("rejects a mod-less chord while typing but accepts the mod+alt defaults", () => {
		assert.equal(workspaceActionForBinding("?", true), null);
		assert.equal(workspaceActionForBinding("alt+w", true), null);
		assert.equal(workspaceActionForBinding("mod+alt+w", true), "ws-close");
		assert.equal(workspaceActionForBinding("mod+alt+w", false), "ws-close");
		assert.equal(workspaceActionForBinding("mod+f", false), null, "non-workspace actions are not workspace actions");
	});

	it("a rebind that loses Ctrl/Alt is guarded; Meta+Alt still passes through mod", () => {
		withOverrides({ "ws-close": "w" }, () => {
			assert.equal(workspaceActionForBinding("w", true), null);
			assert.equal(workspaceActionForBinding("w", false), "ws-close");
		});
		withOverrides({ "ws-close": "alt+w" }, () => {
			assert.equal(workspaceActionForBinding("alt+w", true), null);
			assert.equal(workspaceActionForBinding("alt+w", false), "ws-close");
		});
		const superVariant = eventBinding(press({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true, altKey: true }));
		assert.equal(workspaceActionForBinding(superVariant, true), "ws-snap-left");
	});
});

describe("workspaceFocusOrder — 1-based focus targets", () => {
	const layout: WorkspaceLayout = {
		columns: [
			{ id: "col-a", width: 480, windows: ["chat:a"], slots: [["chat:a", "chat:b"]] },
			{ id: "col-c", width: 480, windows: ["chat:c"], slots: [["chat:c"]] },
		],
		floating: {
			"chat:d": { x: 0, y: 0, width: 400, height: 300 },
			"chat:e": { x: 10, y: 10, width: 400, height: 300 },
		},
		focusedId: "chat:b",
		collapsed: {},
		zOrder: ["chat:e", "chat:d"],
	};

	it("stacks in left→right, top→bottom order with the active tab first, then z-ordered floats", () => {
		assert.deepEqual(workspaceFocusOrder(layout), ["chat:b", "chat:a", "chat:c", "chat:e", "chat:d"]);
		const order = workspaceFocusOrder(layout);
		assert.equal(order[0], "chat:b", "ws-focus-1 → the active tab");
		assert.equal(order[3], "chat:e", "ws-focus-4 → the first floating window");
		assert.equal(order[4], "chat:d", "ws-focus-5 → the next floating window");
	});

	it("falls back to floating key order when there is no zOrder", () => {
		assert.deepEqual(workspaceFocusOrder({ ...layout, zOrder: undefined }),
			["chat:b", "chat:a", "chat:c", "chat:d", "chat:e"]);
	});
});

describe("cheat sheet and Settings rows — pure table check", () => {
	const EXPECTED: Record<string, string> = {
		"ws-snap-left": "mod+alt+arrowleft",
		"ws-snap-right": "mod+alt+arrowright",
		"ws-maximize": "mod+alt+arrowup",
		"ws-restore": "mod+alt+arrowdown",
		"ws-col-prev": "mod+alt+shift+arrowleft",
		"ws-col-next": "mod+alt+shift+arrowright",
		"ws-focus-1": "mod+alt+1",
		"ws-focus-2": "mod+alt+2",
		"ws-focus-3": "mod+alt+3",
		"ws-focus-4": "mod+alt+4",
		"ws-focus-5": "mod+alt+5",
		"ws-focus-6": "mod+alt+6",
		"ws-focus-7": "mod+alt+7",
		"ws-focus-8": "mod+alt+8",
		"ws-focus-9": "mod+alt+9",
		"ws-close": "mod+alt+w",
		"ws-toggle-float": "mod+alt+f",
	};

	it("both surfaces register a Workspace group holding every workspace action", () => {
		const actions = KEYBOARD_ACTIONS.filter((action) => action.scope === "workspace");
		assert.deepEqual(actions.map((action) => action.id), Object.keys(EXPECTED));
		for (const def of actions) {
			assert.equal(def.binding, EXPECTED[def.id], def.id);
			assert.ok(def.label.length > 0, def.id);
			assert.equal(def.displayOnly, undefined, `${def.id} must be rebindable`);
		}
		assert.ok(CHEAT_SHEET_SCOPES.includes("workspace"));
		assert.ok(SCOPES.some((entry) => entry.scope === "workspace" && entry.label === "Workspace"));
	});
});
