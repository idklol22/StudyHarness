/**
 * T42 — opt-in focus-follows-mouse for docked tiles/tabs and floating windows.
 *
 * The pure half pins the setting through all three layers (record, resolution,
 * PUT body) and the shared typing-surface predicate. The mounted half drives
 * React's delegated pointer-enter through the real Workspace component with a
 * fake `/api/settings`, checking that hover changes only focus/z-order and is
 * suppressed by click-to-focus (default), a text caret, and a saved OFF toggle.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { Workspace } from "../components/workspace.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { isTypingElement, isTypingSurface } from "../src/core/keyboard.ts";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import {
	serializeWorkspaceLayout, workspaceStorageKey,
	type Frame, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

// ── Pure layers ─────────────────────────────────────────────────────────────

describe("T42 — the general.focusFollowsMouse setting", () => {
	it("defaults to false in the factory, survives sanitizing only as a strict boolean", () => {
		assert.equal(FACTORY_SETTINGS.general.focusFollowsMouse, false);
		assert.deepEqual(FACTORY_SETTINGS.general, { autoUpdate: true, focusFollowsMouse: false });
		assert.deepEqual(sanitizeUserSettings({ version: 1, general: { focusFollowsMouse: true } })?.general,
			{ focusFollowsMouse: true });
		assert.deepEqual(sanitizeUserSettings({ version: 1, general: { focusFollowsMouse: "yes" } })?.general, {});
	});

	it("resolves to false without a record and honors an explicit value", () => {
		assert.equal(resolveSettings({ version: 1 }).general.focusFollowsMouse, false);
		assert.equal(resolveSettings(null).general.focusFollowsMouse, false);
		assert.equal(resolveSettings({ version: 1, general: { focusFollowsMouse: true } }).general.focusFollowsMouse, true);
	});

	it("the General PUT accepts a boolean and rejects a string", () => {
		assert.deepEqual(parseGeneralSettingsBody({ focusFollowsMouse: true }), {
			ok: true, settings: { focusFollowsMouse: true },
		});
		assert.equal(parseGeneralSettingsBody({ focusFollowsMouse: "yes" }).ok, false);
	});
});

describe("T42 — isTypingElement extracted from isTypingSurface", () => {
	const element = (tagName: string, isContentEditable = false): Element =>
		({ tagName, isContentEditable }) as unknown as Element;

	it("recognizes input/textarea/select/contentEditable, not a div or null", () => {
		for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(isTypingElement(element(tag)), true, tag);
		assert.equal(isTypingElement(element("DIV", true)), true, "contentEditable");
		assert.equal(isTypingElement(element("DIV")), false);
		assert.equal(isTypingElement(null), false);
	});

	it("keeps isTypingSurface's event signature and behaviour", () => {
		const event = (target: Element | null): KeyboardEvent => ({ target }) as KeyboardEvent;
		assert.equal(isTypingSurface(event(element("INPUT"))), true);
		assert.equal(isTypingSurface(event(element("TEXTAREA"))), true);
		assert.equal(isTypingSurface(event(element("SELECT"))), true);
		assert.equal(isTypingSurface(event(element("DIV", true))), true);
		assert.equal(isTypingSurface(event(element("DIV"))), false);
		assert.equal(isTypingSurface(event(null)), false);
	});
});

// ── Mounted workspace fixture ───────────────────────────────────────────────

interface Fixture {
	setEnabled(on: boolean): void;
	pointerEnter(target: HTMLElement): void;
	setActiveElement(target: HTMLElement | null): void;
	stored(): string | null;
	layout(): WorkspaceLayout | null;
	settle(): Promise<void>;
	dispose(): Promise<void>;
}

const column = (id: string, slots: string[][]): WorkspaceColumn => ({
	id, width: 480, slots, windows: slots.map((slot) => slot[0]!),
});
const frame = (x: number): Frame => ({ x, y: 20, width: 300, height: 200 });
const startLayout = (): WorkspaceLayout => ({
	columns: [column("a", [["chat:a", "chat:b"]]), column("b", [["chat:c"]])],
	floating: { "chat:d": frame(60), "chat:e": frame(120) },
	focusedId: "chat:a",
	collapsed: {},
	activeTab: { "chat:a": "chat:a" },
	zOrder: ["chat:d", "chat:e"],
});

const tab = (id: string): HTMLElement =>
	document.querySelector<HTMLElement>(`[data-testid="workspace-tab"][data-window-id="${id}"]`)!;
const tile = (id: string): HTMLElement =>
	document.querySelector<HTMLElement>(`[data-testid="workspace-window"][data-window-id="${id}"]`)!;
const float = (id: string): HTMLElement =>
	document.querySelector<HTMLElement>(`[data-testid="workspace-float"][aria-label="${id}"]`)!;
const renderedInColumnA = (): string | null => document
	.querySelector<HTMLElement>('[data-testid="workspace-column-a"] [data-testid="workspace-window"]')
	?.getAttribute("data-window-id") ?? null;
const floatOrder = (): (string | null)[] => Array.from(document
	.querySelectorAll<HTMLElement>('[data-testid="workspace-float"][aria-label]'))
	.map((element) => element.getAttribute("aria-label"));

async function mountWorkspace(start: WorkspaceLayout, enabled: boolean): Promise<Fixture> {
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
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1400 });
	dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
		return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
	};

	let settingEnabled = enabled;
	let activeElement: HTMLElement | null = null;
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
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => {},
		fetch: async () => Response.json({ settings: { version: 1, general: { focusFollowsMouse: settingEnabled } } }),
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const activeDescriptor = Object.getOwnPropertyDescriptor(dom.document, "activeElement");
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => activeElement });

	const chatIds = [...start.columns.flatMap((c) => c.slots ?? c.windows.map((id) => [id])).flat(), ...Object.keys(start.floating)]
		.filter((id) => id.startsWith("chat:"))
		.map((id) => id.slice("chat:".length));
	const workspaceChats = Object.fromEntries(chatIds.map((id) => [id, { id, title: id, initialMessages: [] }]));
	const router = { bfcacheId: "hover-focus-fixture", push() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, replace() {} };
	const root = createRoot(dom.document.querySelector<HTMLElement>("#root")!);
	try {
		await act(async () => {
			root.render(createElement(AppRouterContext.Provider, { value: router },
				createElement(InteractionLayersProvider, null,
					createElement(Workspace, { chatId: "fixture", workspaceChats, renderChat: () => null }))));
			// Let the post-mount /api/settings read resolve before the first hover.
			await Promise.resolve();
			await Promise.resolve();
		});
	} catch (error) {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
		throw error;
	}

	let disposed = false;
	return {
		setEnabled(on) { settingEnabled = on; },
		pointerEnter(target) {
			// React synthesizes onPointerEnter from delegated pointerover events.
			const event = new dom.window.Event("pointerover", { bubbles: true, cancelable: true });
			Object.assign(event, { pointerId: 1, button: 0, relatedTarget: null, clientX: 0, clientY: 0 });
			act(() => { target.dispatchEvent(event); });
		},
		setActiveElement(target) { activeElement = target; },
		stored() { return store.get(workspaceStorageKey("fixture")) ?? null; },
		layout() {
			const raw = store.get(workspaceStorageKey("fixture"));
			return raw ? JSON.parse(raw) as WorkspaceLayout : null;
		},
		async settle() {
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 180)); });
		},
		async dispose() {
			if (disposed) return;
			disposed = true;
			await act(async () => { root.unmount(); });
			if (activeDescriptor) Object.defineProperty(dom.document, "activeElement", activeDescriptor);
			else Reflect.deleteProperty(dom.document, "activeElement");
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

// ── Mounted behaviour ───────────────────────────────────────────────────────

describe("T42 — mounted Workspace hover focus", () => {
	it("with the flag ON, hovering a tab switches the active tab and rendered tile", async () => {
		const f = await mountWorkspace(startLayout(), true);
		try {
			assert.equal(renderedInColumnA(), "chat:a");
			assert.equal(tab("chat:a").getAttribute("aria-selected"), "true");
			f.pointerEnter(tab("chat:b"));
			await f.settle();
			assert.equal(renderedInColumnA(), "chat:b");
			assert.equal(tab("chat:b").getAttribute("aria-selected"), "true");
			assert.equal(tab("chat:a").getAttribute("aria-selected"), "false");
			assert.equal(f.layout()?.activeTab?.["chat:a"], "chat:b");
			assert.equal(f.layout()?.focusedId, "chat:b");
		} finally { await f.dispose(); }
	});

	it("with the flag ON, hovering another docked tile moves focusedId", async () => {
		const f = await mountWorkspace(startLayout(), true);
		try {
			f.pointerEnter(tile("chat:c"));
			await f.settle();
			assert.equal(f.layout()?.focusedId, "chat:c");
			assert.ok(tile("chat:c").className.includes("outline"));
			assert.equal(tile("chat:a").className.includes("outline"), false);
		} finally { await f.dispose(); }
	});

	it("with the flag ON, hovering a float moves it to the end of zOrder without changing its frame", async () => {
		const f = await mountWorkspace(startLayout(), true);
		try {
			await f.settle();
			assert.deepEqual(floatOrder(), ["d", "e"]);
			f.pointerEnter(float("d"));
			await f.settle();
			assert.deepEqual(floatOrder(), ["e", "d"]);
			assert.deepEqual(f.layout()?.zOrder, ["chat:e", "chat:d"]);
			// z-order/insertion order move; the frames themselves never do.
			assert.deepEqual(f.layout()?.floating?.["chat:d"], frame(60));
			assert.deepEqual(f.layout()?.floating?.["chat:e"], frame(120));
			assert.equal(f.layout()?.focusedId, "chat:d");
		} finally { await f.dispose(); }
	});

	it("with the flag OFF, the same pointer enters leave the layout byte-identical", async () => {
		const f = await mountWorkspace(startLayout(), false);
		try {
			await f.settle();
			const before = f.stored();
			f.pointerEnter(tab("chat:b"));
			f.pointerEnter(tile("chat:c"));
			f.pointerEnter(float("d"));
			await f.settle();
			assert.equal(f.stored(), before);
			assert.equal(renderedInColumnA(), "chat:a");
			assert.deepEqual(floatOrder(), ["d", "e"]);
		} finally { await f.dispose(); }
	});

	it("with the flag ON but a text field holding the caret, hover focus is fully suppressed", async () => {
		const f = await mountWorkspace(startLayout(), true);
		try {
			await f.settle();
			const input = domInput();
			f.setActiveElement(input);
			const before = f.stored();
			f.pointerEnter(tab("chat:b"));
			f.pointerEnter(tile("chat:c"));
			f.pointerEnter(float("d"));
			await f.settle();
			assert.equal(f.stored(), before);
			assert.equal(renderedInColumnA(), "chat:a");
			assert.deepEqual(floatOrder(), ["d", "e"]);
		} finally { await f.dispose(); }
	});

	it("a saved OFF toggle stops hover focus on the next pointer enter", async () => {
		const f = await mountWorkspace(startLayout(), true);
		try {
			f.pointerEnter(tab("chat:b"));
			await f.settle();
			assert.equal(renderedInColumnA(), "chat:b");

			f.setEnabled(false);
			await act(async () => {
				notifySettingsSaved("general");
				await Promise.resolve();
				await Promise.resolve();
			});
			const before = f.stored();
			f.pointerEnter(tile("chat:c"));
			await f.settle();
			assert.equal(f.stored(), before);
		} finally { await f.dispose(); }
	});
});

function domInput(): HTMLElement {
	return document.createElement("input");
}
