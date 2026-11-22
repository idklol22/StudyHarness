import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { Workspace } from "../components/workspace.tsx";
import { clampPanelFraction, PANEL_WIDTH_KEY, resizePanelByPixels } from "../components/panel/panel-store.ts";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import {
	assertWorkspaceInvariant, emptyWorkspaceLayout, resizeMainColumn, resizeTargetId,
	serializeWorkspaceLayout, workspaceReducer, workspaceStorageKey,
	type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const column = (id: string, windows: string[], width = 480): WorkspaceColumn => ({
	id, width, windows, slots: windows.map((window) => [window]),
});
const layout = (columns: WorkspaceColumn[]): WorkspaceLayout => ({
	columns, floating: {}, focusedId: null, collapsed: {},
});

describe("T59 — resize works with 0, 1 and N right-side windows", () => {
	it("0 windows: the layout resize stays total and the host split moves instead", () => {
		const empty = emptyWorkspaceLayout();
		const snapshot = JSON.stringify(empty);
		assert.equal(resizeMainColumn(empty, 80), empty, "no column to resize is a safe no-op");
		assert.equal(workspaceReducer(empty, { type: "resizeColumn", index: 0, dx: 80 }), empty);
		assert.equal(resizeTargetId(empty), null, "no docked window for the chords to target");
		assert.equal(JSON.stringify(empty), snapshot, "input untouched");

		const grown = resizePanelByPixels(0.5, 80, 1400);
		assert.ok(grown > 0.5, `empty right side still grows: ${grown}`);
		assert.equal(resizePanelByPixels(0.5, -100_000, 1400), clampPanelFraction(0, 1400), "clamped");
		assert.equal(resizePanelByPixels(0.5, Number.NaN, 1400), 0.5, "non-finite dx is a no-op");
	});

	it("1 window: the lone right column grows and is still a chord target", () => {
		const start = layout([column("col-chat", ["chat:a"], 400)]);
		const next = workspaceReducer(start, { type: "resizeColumn", index: 0, dx: 80 });
		assert.equal(next.columns[0]?.width, 480);
		assert.deepEqual(next.sizes, { "chat:a": { width: 480 } });
		assert.equal(resizeTargetId(next), "chat:a");
		assertWorkspaceInvariant(next);
	});

	it("N windows: the rightmost main column grows through the same reducer", () => {
		const start = layout([
			column("a", ["chat:a"], 400),
			column("b", ["reader:pdf:m1"], 400),
			column("c", ["followup:t1"], 400),
		]);
		const next = workspaceReducer(start, { type: "resizeColumn", index: 2, dx: 60 });
		assert.deepEqual(next.columns.map((entry) => entry.width), [400, 400, 460]);
		assert.deepEqual(next.sizes, { "followup:t1": { width: 460 } });
		assert.deepEqual(resizeMainColumn(start, -40).columns.map((entry) => entry.width), [400, 400, 360]);
		assertWorkspaceInvariant(next);
	});
});

// ── Mounted behavior ────────────────────────────────────────────────────────
// The pure helpers above cannot catch a hidden divider or a chord listener
// that refuses to fire when the registry is empty. Mount the real Workspace
// with a zero-window layout on a linkedom host.

let pendingUnmount: (() => Promise<void>) | undefined;
afterEach(async () => {
	const dispose = pendingUnmount;
	pendingUnmount = undefined;
	if (dispose) await dispose();
});

type ResizeAction = "ws-grow-width" | "ws-shrink-width";
interface EmptyFixture {
	hostWidth(): number;
	divider(): HTMLElement;
	fire(action: ResizeAction): void;
	dispose(): Promise<void>;
	storage: Map<string, string>;
}

async function mountEmptyWorkspace(): Promise<EmptyFixture> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const storage = new Map<string, string>([
		[workspaceStorageKey("fixture"), serializeWorkspaceLayout(emptyWorkspaceLayout())],
	]);
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => { storage.set(key, value); },
			removeItem: (key: string) => { storage.delete(key); },
		},
	});
	Object.assign(dom.window, { innerWidth: 1400, innerHeight: 800 });
	const clientWidth = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "clientWidth");
	const rect = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "getBoundingClientRect");
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1400 });
	Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", {
		configurable: true,
		value: () => ({ left: 0, top: 0, right: 1400, bottom: 800, width: 1400, height: 800 }),
	});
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
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreGlobals = () => {
		if (clientWidth) Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", clientWidth);
		else Reflect.deleteProperty(dom.window.HTMLElement.prototype, "clientWidth");
		if (rect) Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", rect);
		else Reflect.deleteProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect");
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const router = {
		bfcacheId: "t59-empty-fixture",
		push() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, replace() {},
	};
	const root = createRoot(dom.document.querySelector<HTMLElement>("#root")!);
	await act(async () => {
		root.render(createElement(AppRouterContext.Provider, { value: router },
			createElement(InteractionLayersProvider, null,
				createElement(Workspace, { chatId: "fixture", workspaceChats: {}, renderChat: () => null }))));
	});
	pendingUnmount = async () => { await act(async () => root.unmount()); restoreGlobals(); };
	return {
		storage,
		hostWidth() {
			const style = document.querySelector<HTMLElement>('[data-testid="workspace-host"]')!.getAttribute("style") ?? "";
			const match = /width:\s*([\d.]+)%/.exec(style);
			assert.ok(match, style);
			return Number(match![1]);
		},
		divider() {
			const divider = document.querySelector<HTMLElement>('[data-testid="workspace-divider"]');
			assert.ok(divider, "the empty right side still has a draggable divider");
			return divider;
		},
		fire(action) {
			act(() => { window.dispatchEvent(new CustomEvent(kbdEventForAction(action))); });
		},
		async dispose() {
			const dispose = pendingUnmount;
			pendingUnmount = undefined;
			if (dispose) await dispose();
		},
	};
}

describe("T59 — an empty right side is not a dead split", () => {
	it("keeps the divider and resizes the chat column on a drag", async () => {
		const f = await mountEmptyWorkspace();
		try {
			assert.equal(f.hostWidth(), 50);
			const divider = f.divider();
			// linkedom has no pointer-capture implementation.
			(divider as HTMLElement & { setPointerCapture?: (id: number) => void }).setPointerCapture = () => {};
			const pointer = (type: string, clientX: number) => {
				const event = new Event(type, { bubbles: true, cancelable: true });
				Object.assign(event, { pointerId: 1, button: 0, clientX, clientY: 10 });
				act(() => { divider.dispatchEvent(event); });
			};
			pointer("pointerdown", 700);
			pointer("pointermove", 600); // drag left → the right side grows
			pointer("pointerup", 600);
			assert.ok(f.hostWidth() > 50, `chat column shrank: ${f.hostWidth()}%`);
			assert.ok(Number(f.storage.get(PANEL_WIDTH_KEY)) > 0.5, "the new split is persisted");
		} finally { await f.dispose(); }
	});

	it("width chords still resize the split with zero windows", async () => {
		const f = await mountEmptyWorkspace();
		try {
			assert.equal(f.hostWidth(), 50);
			f.fire("ws-grow-width");
			assert.ok(f.hostWidth() > 50, `grow-width moves the split: ${f.hostWidth()}%`);
			f.fire("ws-shrink-width");
			assert.ok(Math.abs(f.hostWidth() - 50) < 0.001, `shrink-width returns it: ${f.hostWidth()}%`);
		} finally { await f.dispose(); }
	});
});
