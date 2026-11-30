import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { CHEAT_SHEET_SCOPES, KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { SCOPES } from "../components/settings/keyboard-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { Workspace } from "../components/workspace.tsx";
import {
	actionForBinding,
	eventBinding,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
	workspaceActionForBinding,
	workspaceFocusOrder,
	type KeyAction,
	type KeymapOverrides,
} from "../src/core/keyboard.ts";
import {
	serializeWorkspaceLayout, workspaceStorageKey,
	type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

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

	it("Ctrl+Alt+1 and Meta+Alt+1 both normalize to mod+alt+1 and resolve to ws-focus-1", () => {
		const ctrl = eventBinding(press({ key: "1", code: "Digit1", ctrlKey: true, altKey: true }));
		const meta = eventBinding(press({ key: "1", code: "Digit1", metaKey: true, altKey: true }));
		assert.equal(ctrl, "mod+alt+1");
		assert.equal(meta, "mod+alt+1");
		assert.equal(actionForBinding(ctrl), "ws-focus-1");
		assert.equal(actionForBinding(meta), "ws-focus-1");
	});

	it("⌥/AltGr digits fall back to e.code so the focus chords work on macOS and non-US layouts", () => {
		const cases: [key: string, code: string, action: KeyAction][] = [
			["¡", "Digit1", "ws-focus-1"],  // ⌥1 on a US Mac
			["²", "Digit2", "ws-focus-2"],  // AltGr+2
			["¹", "Numpad1", "ws-focus-1"], // numpad key with numlock off
		];
		for (const [key, code, action] of cases) {
			const binding = eventBinding(press({ key, code, ctrlKey: true, altKey: true }));
			assert.equal(binding, `mod+alt+${code.slice(-1)}`, `${key}/${code}`);
			assert.equal(actionForBinding(binding), action, `${key}/${code}`);
		}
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
		"ws-scroll-prev": "mod+alt+pageup",
		"ws-scroll-next": "mod+alt+pagedown",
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
		"ws-grow-width": "mod+alt+equal",
		"ws-shrink-width": "mod+alt+minus",
		"ws-grow-height": "mod+alt+shift+equal",
		"ws-shrink-height": "mod+alt+shift+minus",
		"ws-reset-size": "mod+alt+0",
		"ws-prev-tab": "alt+bracketleft",
		"ws-next-tab": "alt+bracketright",
		"ws-overview": "mod+alt+o",
		"ws-stack": "mod+alt+s",
		"ws-split-tab": "mod+alt+shift+s",
		"ws-move-up": "mod+shift+arrowup",
		"ws-move-down": "mod+shift+arrowdown",
		"ws-row-move-up": "mod+shift+pageup",
		"ws-row-move-down": "mod+shift+pagedown",
		"ws-focus-prev-window": "alt+shift+arrowup",
		"ws-focus-next-window": "alt+shift+arrowdown",
		"ws-scale-up": "alt+equal",
		"ws-scale-down": "alt+minus",
		"ws-pane-move-left": "alt+arrowleft",
		"ws-pane-move-right": "alt+arrowright",
		"ws-pane-move-up": "alt+arrowup",
		"ws-pane-move-down": "alt+arrowdown",
		"ws-new-chat": "mod+alt+n",
		"ws-new-note": "mod+shift+n",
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

// ── Mounted behavior ────────────────────────────────────────────────────────
// The registry table alone cannot catch a listener that never reaches the
// reducer. These mount the real Workspace on a linkedom host, seed the layout
// through `lh:workspace:fixture`, and dispatch the same window events the
// dispatcher emits.
interface MountedFixture {
	dom: ReturnType<typeof parseHTML>;
	root: Root;
	replaced: string[];
	fire(action: KeyAction): void;
	firePrevented(action: KeyAction): void;
	keydown(target: HTMLElement, key: string, extra?: Record<string, unknown>): Event;
	dispose(): Promise<void>;
}

const column = (id: string, slots: string[][], width = 480): WorkspaceColumn => ({
	id, width, slots, windows: slots.map((slot) => slot[0]!),
});
const tiles = () => document.querySelectorAll<HTMLElement>('[data-testid="workspace-window"]');
const columns = () => document.querySelectorAll('[data-testid^="workspace-column-"]').length;

let pendingUnmount: (() => Promise<void>) | undefined;
afterEach(async () => {
	const dispose = pendingUnmount;
	pendingUnmount = undefined;
	if (dispose) await dispose();
});

async function mountWorkspace(start: WorkspaceLayout, withShortcuts = false): Promise<MountedFixture> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const store = new Map<string, string>([[workspaceStorageKey("fixture"), serializeWorkspaceLayout(start)]]);
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, value); },
			removeItem: (key: string) => { store.delete(key); },
		},
	});
	Object.assign(dom.window, { innerWidth: 1200, innerHeight: 800 });
	// linkedom has no layout engine: a missing clientWidth turns the maximize
	// host-width math into NaN, which the reducer (correctly) rejects.
	const widthDescriptor = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "clientWidth");
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1400 });
	const globals: Record<string, unknown> = {
		window: dom.window,
		document: dom.document,
		navigator: globalThis.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const restoreGlobals = () => {
		if (widthDescriptor) Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", widthDescriptor);
		else Reflect.deleteProperty(dom.window.HTMLElement.prototype, "clientWidth");
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const replaced: string[] = [];
	const router = {
		bfcacheId: "workspace-shortcuts-fixture",
		push() {}, refresh() {}, back() {}, forward() {}, prefetch() {},
		replace(path: string) { replaced.push(path); },
	};
	const chatIds = [...start.columns.flatMap((c) => c.slots ?? c.windows.map((id) => [id])).flat(), ...Object.keys(start.floating)]
		.filter((id) => id.startsWith("chat:"))
		.map((id) => id.slice("chat:".length));
	const workspaceChats = Object.fromEntries(chatIds.map((id) => [id, { id, title: id, initialMessages: [] }]));
	const root = createRoot(dom.document.querySelector<HTMLElement>("#root")!);
	await act(async () => {
		root.render(createElement(AppRouterContext.Provider, { value: router },
			createElement(InteractionLayersProvider, null,
				withShortcuts ? createElement(KeyboardShortcuts) : null,
				createElement(Workspace, { chatId: "fixture", workspaceChats, renderChat: () => null }),
			)));
	});
	pendingUnmount = async () => { await act(async () => root.unmount()); restoreGlobals(); };
	return {
		dom, root, replaced,
		fire(action) {
			act(() => { window.dispatchEvent(new CustomEvent(kbdEventForAction(action))); });
		},
		firePrevented(action) {
			const event = new CustomEvent(kbdEventForAction(action), { cancelable: true });
			event.preventDefault();
			act(() => { window.dispatchEvent(event); });
		},
		keydown(target, key, extra = {}) {
			const event = new Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key, ...extra });
			act(() => { target.dispatchEvent(event); });
			return event;
		},
		async dispose() {
			const dispose = pendingUnmount;
			pendingUnmount = undefined;
			if (dispose) await dispose();
		},
	};
}

describe("workspace chords — dispatched reducer actions", () => {
	it("maximize → maximize → restore returns the original layout (snapshot not overwritten)", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]]), column("b", [["chat:b"]])],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			assert.equal(tiles().length, 2);
			f.fire("ws-maximize");
			assert.equal(tiles().length, 1, "one maximized column");
			f.fire("ws-maximize");
			assert.equal(tiles().length, 1, "second press is a visual no-op");
			f.fire("ws-restore");
			assert.equal(tiles().length, 2, "restores the pre-maximize two-column layout");
			assert.equal(columns(), 2);
		} finally { await f.dispose(); }
	});

	it("ws-focus-1 on a stacked slot outlines the rendered top tile", async () => {
		const stacked: WorkspaceLayout = {
			columns: [column("a", [["chat:a", "chat:b"]])],
			floating: {}, focusedId: "chat:b", collapsed: {},
		};
		const f = await mountWorkspace(stacked);
		try {
			assert.equal(tiles().length, 1, "a slot renders only its top id");
			assert.equal(tiles()[0]!.getAttribute("data-window-id"), "chat:a");
			assert.equal(tiles()[0]!.className.includes("outline"), false, "hidden tab leaves no outline initially");
			f.fire("ws-focus-1");
			assert.ok(tiles()[0]!.className.includes("outline"), "outline follows the rendered slot top");
		} finally { await f.dispose(); }
	});

	it("ws-col-prev/ws-col-next move one column and no-op at the ends", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]]), column("b", [["chat:b"]])],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			assert.equal(columns(), 2);
			f.fire("ws-col-prev");
			assert.equal(columns(), 2, "no-op at the first column");
			f.fire("ws-col-next");
			assert.equal(columns(), 1, "focused window moved into the next column; empty one pruned");
			f.fire("ws-col-next");
			assert.equal(columns(), 1, "no-op at the last column");
		} finally { await f.dispose(); }
	});

	it("ws-toggle-float floats a docked window and docks it again", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]])], floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			assert.equal(tiles().length, 1);
			f.fire("ws-toggle-float");
			assert.equal(tiles().length, 0);
			assert.ok(document.querySelector('[data-testid="workspace-float"]'), "centred floating frame");
			f.fire("ws-toggle-float");
			assert.equal(tiles().length, 1, "docked back into a column");
		} finally { await f.dispose(); }
	});

	it("T34 resize chords apply sizes to the focused tile; reset re-splits equally", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]])], floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			const width = () => document.querySelector<HTMLElement>('[data-testid^="workspace-column-"]')!.getAttribute("style")!;
			assert.ok(width().includes("480px"), width());
			f.fire("ws-grow-width");
			assert.ok(width().includes("520px"), width());
			f.fire("ws-grow-height");
			const tileStyle = document.querySelector<HTMLElement>('[data-testid="workspace-window"]')!.getAttribute("style") ?? "";
			assert.ok(tileStyle.includes("160px"), tileStyle);
			f.fire("ws-reset-size");
			assert.ok(width().includes("1400px"), width());
		} finally { await f.dispose(); }
	});

	it("T34 a divider drag still moves the column after a keyboard width resize", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]], 480), column("b", [["chat:b"]], 480)],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			const leftStyle = () => document.querySelector<HTMLElement>('[data-testid="workspace-column-a"]')!.getAttribute("style")!;
			assert.ok(leftStyle().includes("480px"), leftStyle());
			f.fire("ws-grow-width");
			assert.ok(leftStyle().includes("520px"), leftStyle());

			const divider = document.querySelector<HTMLElement>('[data-testid="workspace-divider-0"]')!;
			// linkedom has no pointer-capture implementation.
			(divider as HTMLElement & { setPointerCapture?: (id: number) => void }).setPointerCapture = () => {};
			const pointer = (type: string, clientX: number) => {
				const event = new Event(type, { bubbles: true, cancelable: true });
				Object.assign(event, { pointerId: 1, button: 0, clientX, clientY: 10 });
				act(() => { divider.dispatchEvent(event); });
			};
			pointer("pointerdown", 100);
			pointer("pointermove", 180); // +80 px on the rendered left edge
			pointer("pointerup", 180);
			assert.ok(leftStyle().includes("600px"), `the override the component renders follows the drag: ${leftStyle()}`);
		} finally { await f.dispose(); }
	});

	it("column separators are focusable, valued and arrow-operable", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]], 480), column("b", [["chat:b"]], 480)],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			const divider = document.querySelector<HTMLElement>('[data-testid="workspace-divider-0"]')!;
			assert.equal(divider.getAttribute("tabindex"), "0");
			assert.equal(divider.getAttribute("aria-valuenow"), "480");
			const leftStyle = () => document.querySelector<HTMLElement>('[data-testid="workspace-column-a"]')!.getAttribute("style")!;

			f.keydown(divider, "ArrowRight");
			assert.ok(leftStyle().includes("520px"), `ArrowRight grows the left column: ${leftStyle()}`);
			f.keydown(divider, "ArrowLeft");
			assert.ok(leftStyle().includes("480px"), `ArrowLeft shrinks it back: ${leftStyle()}`);

			const trailing = document.querySelector<HTMLElement>('[data-testid="workspace-trailing-divider"]')!;
			assert.equal(trailing.getAttribute("tabindex"), "0");
			assert.equal(trailing.getAttribute("aria-valuenow"), "480");
		} finally { await f.dispose(); }
	});

	it("T34 the first height nudge grows from the measured slot height", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]], 480)], floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			const tile = document.querySelector<HTMLElement>('[data-testid="workspace-window"]')!;
			tile.getBoundingClientRect = () => ({ height: 400 } as unknown as DOMRect);
			f.fire("ws-grow-height");
			const style = document.querySelector<HTMLElement>('[data-testid="workspace-window"]')!.getAttribute("style") ?? "";
			assert.ok(style.includes("440px"), `400px slot + 40, not the 120px floor: ${style}`);
		} finally { await f.dispose(); }
	});

	it("T46 resize chords fall back to the lone docked window when none is focused", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]])], floating: {}, focusedId: null, collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			const cell = document.querySelector<HTMLElement>('[data-testid^="workspace-column-"]')!;
			f.fire("ws-grow-width");
			assert.ok(cell.getAttribute("style")!.includes("520px"), cell.getAttribute("style")!);
			f.fire("ws-reset-size");
			assert.ok(cell.getAttribute("style")!.includes("1400px"), cell.getAttribute("style")!);
		} finally { await f.dispose(); }
	});

	it("T35 tab-cycle chords switch the active tab and wrap within the stack", async () => {
		const stacked: WorkspaceLayout = {
			columns: [column("a", [["chat:a", "chat:b", "chat:c"]])],
			floating: {}, focusedId: "chat:b", collapsed: {}, activeTab: { "chat:a": "chat:b" },
		};
		const f = await mountWorkspace(stacked);
		try {
			const rendered = () => document.querySelector<HTMLElement>('[data-testid="workspace-window"]')!.getAttribute("data-window-id");
			assert.equal(document.querySelectorAll('[data-testid="workspace-tab"]').length, 3);
			assert.equal(rendered(), "chat:b", "the active tab is the one rendered");
			f.fire("ws-next-tab");
			assert.equal(rendered(), "chat:c");
			f.fire("ws-next-tab");
			assert.equal(rendered(), "chat:a", "wraps to the first tab");
			f.fire("ws-prev-tab");
			assert.equal(rendered(), "chat:c", "wraps back to the last tab");
		} finally { await f.dispose(); }
	});

	it("ws-close goes through closeWindow's cleanup and ignores an already-claimed event", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]]), column("b", [["chat:b"]])],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original);
		try {
			f.firePrevented("ws-close");
			assert.deepEqual(f.replaced, [], "defaultPrevented keeps the event out of the workspace");
			assert.equal(tiles().length, 2);
			f.fire("ws-close");
			assert.deepEqual(f.replaced, ["/tiles?ids=b"], "chat cleanup navigates to the remaining tile");
			assert.equal(tiles().length, 1);
		} finally { await f.dispose(); }
	});

	it("KeyboardShortcuts claims a chord with preventDefault, but a leaf stopPropagation still wins", async () => {
		const original: WorkspaceLayout = {
			columns: [column("a", [["chat:a"]]), column("b", [["chat:b"]])],
			floating: {}, focusedId: "chat:a", collapsed: {},
		};
		const f = await mountWorkspace(original, true);
		let dispatches = 0;
		const onSnap = () => { dispatches++; };
		window.addEventListener(kbdEventForAction("ws-snap-left"), onSnap);
		try {
			const leaf = f.dom.document.createElement("div");
			f.dom.document.body.append(leaf);
			leaf.addEventListener("keydown", (event: Event) => event.stopPropagation());
			const firstColumn = () => document.querySelector('[data-testid^="workspace-column-"]')!.getAttribute("data-testid");
			const before = firstColumn();
			const chord = { code: "ArrowLeft", ctrlKey: true, altKey: true };

			const claimed = f.keydown(f.dom.document.body, "ArrowLeft", chord);
			assert.equal(claimed.defaultPrevented, true, "browser/Electron defaults are claimed");
			assert.equal(dispatches, 1);
			assert.notEqual(firstColumn(), before, "the mounted workspace answered the event");

			const stopped = f.keydown(leaf, "ArrowLeft", chord);
			assert.equal(stopped.defaultPrevented, false, "a leaf owner's stopPropagation keeps its chord");
			assert.equal(dispatches, 1, "no dispatch reached the window bubble listener");
		} finally {
			window.removeEventListener(kbdEventForAction("ws-snap-left"), onSnap);
			await f.dispose();
		}
	});
});
