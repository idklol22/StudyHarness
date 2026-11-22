import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { Workspace, type TiledChatPayload, type WorkspaceFollowup } from "../components/workspace.tsx";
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
// The pure helpers above cannot catch a hidden divider, a chord listener that
// refuses to fire, or a chord that resizes a hidden tile. Mount the real
// Workspace on a linkedom host for those cases.

let pendingUnmount: (() => Promise<void>) | undefined;
afterEach(async () => {
	const dispose = pendingUnmount;
	pendingUnmount = undefined;
	if (dispose) await dispose();
});

type ResizeAction = "ws-grow-width" | "ws-shrink-width";
interface MountOptions {
	layout?: WorkspaceLayout;
	workspaceChats?: Record<string, TiledChatPayload>;
	followups?: readonly WorkspaceFollowup[];
	/** Host width at mount; may be changed later with `setHostWidth`. */
	width?: number;
	/** Seed the persisted split (clamped by the host at render time). */
	storedFraction?: number;
}
interface EmptyFixture {
	hostWidth(): number;
	divider(): HTMLElement;
	fire(action: ResizeAction): void;
	setHostWidth(width: number): void;
	dispose(): Promise<void>;
	storage: Map<string, string>;
}

async function mountEmptyWorkspace(options: MountOptions = {}): Promise<EmptyFixture> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const width = { current: options.width ?? 1400 };
	const storage = new Map<string, string>([
		[workspaceStorageKey("fixture"), serializeWorkspaceLayout(options.layout ?? emptyWorkspaceLayout())],
	]);
	if (options.storedFraction !== undefined) storage.set(PANEL_WIDTH_KEY, String(options.storedFraction));
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => { storage.set(key, value); },
			removeItem: (key: string) => { storage.delete(key); },
		},
	});
	Object.assign(dom.window, { innerWidth: width.current, innerHeight: 800 });
	const clientWidth = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "clientWidth");
	const rect = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "getBoundingClientRect");
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width.current });
	Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", {
		configurable: true,
		value: () => ({ left: 0, top: 0, right: width.current, bottom: 800, width: width.current, height: 800 }),
	});
	// Capture the host's measure callback so a viewport change can be applied
	// after mount without a real ResizeObserver in linkedom.
	let measure: (() => void) | null = null;
	class TestResizeObserver {
		constructor(callback: () => void) { measure = callback; }
		observe() {}
		unobserve() {}
		disconnect() { measure = null; }
	}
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
		ResizeObserver: TestResizeObserver,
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
				createElement(Workspace, {
					chatId: "fixture",
					workspaceChats: options.workspaceChats ?? {},
					followups: options.followups,
					renderChat: () => null,
				}))));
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
		setHostWidth(next) {
			width.current = next;
			dom.window.innerWidth = next;
			act(() => { measure?.(); });
		},
		async dispose() {
			const dispose = pendingUnmount;
			pendingUnmount = undefined;
			if (dispose) await dispose();
		},
	};
}

/** A collapsed follow-up: its id stays in the registry and its slot in the
 *  layout, but no tile/float is rendered — Chat draws its bottom-left pill. */
const collapsedFollowup = (threadId: string): WorkspaceFollowup => ({
	state: {
		threadId, segmentId: `${threadId}-segment`, messages: [], answering: false,
		streamText: "", mode: "popover", anchor: { kind: "composer" },
	},
	depth: 0,
	collapsed: true,
	onAsk: async () => false,
	onStop: () => {},
	onExpand: () => {},
	onFloat: () => {},
	onClose: () => {},
});

describe("T59 — an empty right side is not a dead split", () => {
	it("keeps the divider and resizes the chat column on a drag", async () => {
		const f = await mountEmptyWorkspace();
		try {
			assert.equal(f.hostWidth(), 50);
			const divider = f.divider();
			// The only resize affordance with zero windows must be visible,
			// focusable and described for assistive tech (review item 3).
			assert.match(divider.className, /bg-border/);
			assert.match(divider.className, /focus-visible:outline/);
			assert.equal(divider.getAttribute("tabindex"), "0");
			assert.ok(divider.hasAttribute("aria-valuenow"));
			assert.ok(divider.hasAttribute("aria-valuemin"));
			assert.ok(divider.hasAttribute("aria-valuemax"));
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

	it("a collapsed follow-up keeps its slot but the chords move the split", async () => {
		const f = await mountEmptyWorkspace({
			layout: {
				columns: [column("followup-col", ["followup:t1"], 480)],
				floating: {}, focusedId: "followup:t1", collapsed: { "followup:t1": true },
			},
			followups: [collapsedFollowup("t1")],
		});
		try {
			assert.equal(f.hostWidth(), 50);
			assert.equal(document.querySelector('[data-testid="workspace-window"]'), null,
				"the collapsed follow-up draws no tile");
			f.fire("ws-grow-width");
			assert.ok(f.hostWidth() > 50, `no hidden tile was resized: ${f.hostWidth()}%`);
			assert.ok(Number(f.storage.get(PANEL_WIDTH_KEY)) > 0.5, "the split is persisted");
			f.fire("ws-shrink-width");
			assert.ok(Math.abs(f.hostWidth() - 50) < 0.001, `shrink-width returns it: ${f.hostWidth()}%`);
		} finally { await f.dispose(); }
	});

	it("a float-only layout counts as zero docked windows", async () => {
		const f = await mountEmptyWorkspace({
			layout: {
				columns: [],
				floating: { "chat:float": { x: 40, y: 40, width: 320, height: 240 } },
				focusedId: "chat:float", collapsed: {},
			},
			workspaceChats: { float: { id: "float", title: "Float", initialMessages: [] } },
		});
		try {
			assert.ok(document.querySelector('[data-testid="workspace-float"]'), "the float is drawn");
			assert.equal(f.hostWidth(), 50);
			f.fire("ws-grow-width");
			assert.ok(f.hostWidth() > 50, `float-only chords move the split: ${f.hostWidth()}%`);
			f.fire("ws-shrink-width");
			assert.ok(Math.abs(f.hostWidth() - 50) < 0.001, `shrink-width returns it: ${f.hostWidth()}%`);
		} finally { await f.dispose(); }
	});

	it("a width chord after a viewport shrink starts from the clamped value", async () => {
		const f = await mountEmptyWorkspace({ width: 2800, storedFraction: 0.85 });
		try {
			assert.equal(f.hostWidth(), 85, "the wide host keeps 0.85");
			f.setHostWidth(1400);
			assert.equal(f.hostWidth(), 70, "the narrow host renders its clamped 0.7");
			f.fire("ws-shrink-width");
			assert.ok(f.hostWidth() < 70, `the first chord moves from 0.7: ${f.hostWidth()}%`);
			f.fire("ws-grow-width");
			assert.ok(Math.abs(f.hostWidth() - 70) < 0.001, `grow returns to 0.7: ${f.hostWidth()}%`);
			assert.ok(Math.abs(Number(f.storage.get(PANEL_WIDTH_KEY)) - 0.7) < 0.001, "the clamped base is persisted");
		} finally { await f.dispose(); }
	});
});
