import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { act, createElement } from "react";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
	dragDecisionFor, workspaceStorageKey, workspaceReducer,
	type DragDecision, type DragDecisionInput, type Frame, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SideThreadPopover } from "../components/side-thread.tsx";
import { Workspace } from "../components/workspace.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";

// ─── Pure seam ────────────────────────────────────────────────────────────────

const area = { left: 100, top: 50, width: 1000, height: 600 };
const start: Frame = { x: 200, y: 90, width: 900, height: 300 }; // wider than the 800 px viewport
const offset = { x: 25, y: 15 };
const id = "followup:t";
const baseInput: DragDecisionInput = {
	pointer: { x: 600, y: 350, shiftKey: false },
	bounds: area, start, offset,
	inside: true, columnId: "col-a", index: 2, width: 480, moved: true,
};
const decide = (over: Partial<DragDecisionInput> = {}): DragDecision => dragDecisionFor({
	...baseInput, ...over,
	pointer: { ...baseInput.pointer, ...(over.pointer ?? {}) },
});
const slotIds = (layout: WorkspaceLayout): string[] => layout.columns.flatMap((column) =>
	(column.slots ?? column.windows.map((window) => [window])).flat());
const floatingLayout = (): WorkspaceLayout => ({
	columns: [], floating: { [id]: { ...start } }, focusedId: id, collapsed: {},
});

function commit(layout: WorkspaceLayout, decision: DragDecision): WorkspaceLayout {
	if (!decision) return layout;
	if (decision.kind === "dock") return workspaceReducer(layout, {
		type: "dock", id, edge: decision.edge, width: decision.width, columnId: decision.columnId,
	});
	if (decision.kind === "move") return workspaceReducer(layout, {
		type: "move", id, columnId: decision.columnId, index: decision.index,
	});
	return workspaceReducer(layout, { type: "undock", id, frame: decision.frame });
}

describe("dragDecisionFor — pure 24px snap / move / exact-free decision", () => {
	it("snaps at 23/24px from an edge and moves at 25px outside the band", () => {
		assert.deepEqual(decide({ pointer: { x: 123, y: 350, shiftKey: false } }),
			{ kind: "dock", edge: "left", columnId: "col-a", width: 480 });
		assert.deepEqual(decide({ pointer: { x: 124, y: 350, shiftKey: false } }),
			{ kind: "dock", edge: "left", columnId: "col-a", width: 480 });
		assert.deepEqual(decide({ pointer: { x: 125, y: 350, shiftKey: false } }),
			{ kind: "move", columnId: "col-a", index: 2 });
	});

	it("25px outside the band with no column lands on the exact frame", () => {
		assert.deepEqual(decide({ pointer: { x: 125, y: 350, shiftKey: false }, columnId: undefined }),
			{ kind: "undock", frame: { x: 100, y: 335, width: 900, height: 300 } });
	});

	it("Shift inside the snap band forces the exact frame", () => {
		assert.deepEqual(decide({ pointer: { x: 123, y: 350, shiftKey: true } }),
			{ kind: "undock", frame: { x: 98, y: 335, width: 900, height: 300 } });
	});

	it("shortAxis suppresses only top and bottom, keeping left/right snap", () => {
		assert.deepEqual(decide({ pointer: { x: 600, y: 73, shiftKey: false }, shortAxis: true }),
			{ kind: "move", columnId: "col-a", index: 2 });
		assert.deepEqual(decide({ pointer: { x: 600, y: 627, shiftKey: false }, shortAxis: true }),
			{ kind: "move", columnId: "col-a", index: 2 });
		assert.deepEqual(decide({ pointer: { x: 600, y: 73, shiftKey: false }, shortAxis: false }),
			{ kind: "dock", edge: "top", columnId: "col-a", width: 480 });
		assert.deepEqual(decide({ pointer: { x: 123, y: 350, shiftKey: false }, shortAxis: true }),
			{ kind: "dock", edge: "left", columnId: "col-a", width: 480 });
	});

	it("keeps a negative origin and an oversized width verbatim", () => {
		assert.deepEqual(decide({
			pointer: { x: -40, y: 20, shiftKey: false }, inside: false, columnId: undefined,
		}), { kind: "undock", frame: { x: -65, y: 5, width: 900, height: 300 } });
	});

	it("never mutates its input", () => {
		const input: DragDecisionInput = {
			...baseInput,
			pointer: { ...baseInput.pointer }, offset: { ...offset }, start: { ...start },
		};
		const snapshot = JSON.stringify(input);
		Object.freeze(input.pointer);
		Object.freeze(input.offset);
		Object.freeze(input.start);
		Object.freeze(input);
		dragDecisionFor(input);
		assert.equal(JSON.stringify(input), snapshot);
	});
});

describe("a follow-up decision applied through workspaceReducer", () => {
	it("dock removes the float and docks the id exactly once", () => {
		const layout = floatingLayout();
		const snapshot = JSON.stringify(layout);
		const docked = commit(layout, decide({ pointer: { x: 123, y: 350, shiftKey: false } }));
		assert.deepEqual(docked.floating, {});
		assert.deepEqual(slotIds(docked), [id]);
		assert.equal(docked.columns[0]?.width, 480);
		assert.equal(JSON.stringify(layout), snapshot, "input unchanged");
	});

	it("undock writes pointer-minus-offset into floating", () => {
		const layout = floatingLayout();
		const undocked = commit(layout, decide({
			pointer: { x: -40, y: 20, shiftKey: false }, inside: false, columnId: undefined,
		}));
		assert.deepEqual(undocked.floating[id], { x: -65, y: 5, width: 900, height: 300 });
		assert.deepEqual(slotIds(undocked), []);
	});

	it("no committed decision (pointercancel) leaves the layout byte-identical", () => {
		const layout = floatingLayout();
		const original = JSON.stringify(layout);
		// A dock would have been produced mid-gesture, but cancel never commits it.
		assert.equal(decide({ pointer: { x: 112, y: 300, shiftKey: false } })!.kind, "dock");
		assert.equal(JSON.stringify(layout), original);
		assert.deepEqual(layout.floating[id], start);
	});
});

// ─── Mounted gestures ─────────────────────────────────────────────────────────

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const store = new Map<string, string>();
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;

const floatFrame: Frame = { x: 600, y: 100, width: 320, height: 240 };
const mountedLayout: WorkspaceLayout = {
	columns: [{ id: "col-a", width: 480, slots: [["chat:a"]], windows: ["chat:a"] }],
	floating: { [id]: { ...floatFrame } },
	focusedId: id,
	collapsed: {},
};
const state: SideThreadState = {
	threadId: "t", segmentId: "lesson",
	messages: [{ id: "q", role: "user", text: "Why?", at: "2026-11-21T00:00:00Z" }],
	answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" },
};

before(async () => {
	const numberAttr = (element: HTMLElement, name: string, fallback: number): number => {
		const raw = element.getAttribute(name);
		return raw === null ? fallback : Number(raw);
	};
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, value); },
			removeItem: (key: string) => { store.delete(key); },
		},
	});
	Object.assign(dom.window, { innerWidth: 1200, innerHeight: 800 });
	const proto = dom.window.HTMLElement.prototype;
	Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return numberAttr(this, "data-cw", 800); } });
	Object.defineProperty(proto, "clientHeight", { configurable: true, get() { return numberAttr(this, "data-ch", 600); } });
	proto.getBoundingClientRect = function (this: HTMLElement) {
		const [left = 0, top = 0, right = 0, bottom = 0] = (this.getAttribute("data-rect") ?? "").split(",").map(Number);
		return { left, top, right, bottom, width: right - left, height: bottom - top,
			x: left, y: top, toJSON() {} } as DOMRect;
	};
	Object.assign(dom.document, { elementFromPoint: () => null, elementsFromPoint: () => [] });

	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	({ createRoot } = await import("react-dom/client"));
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globals, key);
	}
});

interface MountedWorkspace {
	pointer(type: string, x: number, y: number, shiftKey?: boolean, buttons?: number): void;
	header(): HTMLElement;
	float(): HTMLElement | null;
	/** T52: compare only the frame properties of an inline style string. */
	frameStyle(style: string): Record<string, string>;
	frames: Frame[];
	dispose(): Promise<void>;
}

async function mountFollowupWorkspace(): Promise<MountedWorkspace> {
	store.clear();
	store.set(workspaceStorageKey("fixture"), JSON.stringify(mountedLayout));
	const frames: Frame[] = [];
	const followups = [{
		state,
		depth: 1,
		onAsk: async () => true,
		onStop() {},
		onExpand() {},
		onFloat() {},
		onClose() {},
		onFrame: (next: Frame) => { frames.push({ ...next }); },
	}];
	const router = { bfcacheId: "followup-fixture", push() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, replace() {} };
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(createElement(AppRouterContext.Provider, { value: router },
			createElement(InteractionLayersProvider, null,
				createElement(Workspace, {
					chatId: "fixture",
					workspaceChats: { a: { id: "a", title: "Chat A", initialMessages: [] } },
					followups,
					renderChat: () => null,
				}))));
	});
	const area = document.querySelector<HTMLElement>('[data-testid="workspace"]')!;
	area.setAttribute("data-rect", "0,0,1000,600");

	const element = (selector: string): HTMLElement => {
		const found = document.querySelector<HTMLElement>(selector);
		assert.ok(found, selector);
		return found;
	};
	const header = (): HTMLElement => {
		const found = element('[data-testid="side-thread-header"]');
		found.setPointerCapture = () => {};
		return found;
	};
	/** T52: the idle fade writes inline opacity on the float root. The drag
	 *  guarantee is about the FRAME, so compare only those properties instead
	 *  of pinning the whole style string. */
	const frameStyle = (style: string): Record<string, string> => Object.fromEntries(
		style.split(";").map((part) => part.trim()).filter(Boolean)
			.filter((part) => /^(left|top|width|height)\s*:/.test(part))
			.map((part) => { const at = part.indexOf(":"); return [part.slice(0, at).trim(), part.slice(at + 1).trim()]; }),
	);
	return {
		frames,
		header,
		frameStyle,
		float() { return document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]'); },
		pointer(type, x, y, shiftKey = false,
			buttons = type === "pointerup" || type === "pointercancel" ? 0 : 1) {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { pointerId: 1, button: 0, buttons, clientX: x, clientY: y, shiftKey });
			act(() => { header().dispatchEvent(event); });
		},
		async dispose() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

describe("mounted follow-up header uses the single snap-aware drag path", () => {
	it("pointerdown → move into the top snap band → up docks it, with no earlier frame write", async () => {
		const f = await mountFollowupWorkspace();
		try {
			assert.deepEqual(JSON.parse(store.get(workspaceStorageKey("fixture"))!), mountedLayout);
			const before = f.float()!.getAttribute("style")!;
			assert.match(before, /left:\s*600px/);
			assert.match(before, /top:\s*100px/);

			f.pointer("pointerdown", 700, 110);             // grab offset (100, 10)
			f.pointer("pointermove", 500, 10);             // 10 px from the top bar → dock
			assert.ok(document.querySelector('[data-testid="workspace-snap-preview"]'), "the shared 24 px preview shows");
			assert.equal(f.frames.length, 0, "no local frame move before pointerup");
			assert.deepEqual(f.frameStyle(f.float()!.getAttribute("style") ?? ""), f.frameStyle(before), "the float frame has not moved yet");

			f.pointer("pointerup", 500, 10);
			assert.equal(f.float(), null, "the float is gone after the drop");
			const docked = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-window"]'))
				.some((node) => node.getAttribute("data-window-id") === id);
			assert.equal(docked, true, "the follow-up now sits in a column");
			assert.deepEqual(f.frames, [], "docking never writes a frame");
		} finally { await f.dispose(); }
	});

	it("Shift mid-drag keeps it floating at the exact frame and writes only on up", async () => {
		const f = await mountFollowupWorkspace();
		try {
			const before = f.float()!.getAttribute("style")!;
			f.pointer("pointerdown", 700, 110);
			f.pointer("pointermove", 500, 10, true);       // inside the top band, but Shift → free
			assert.equal(document.querySelector('[data-testid="workspace-snap-preview"]'), null, "no snap preview with Shift");
			assert.equal(f.frames.length, 0, "no local frame move before pointerup");
			assert.deepEqual(f.frameStyle(f.float()!.getAttribute("style") ?? ""), f.frameStyle(before), "the float frame has not moved yet");

			f.pointer("pointerup", 500, 10, true);
			assert.ok(f.float(), "still floating");
			// The drop goes straight through workspaceReducer (undock), not
			// through the popover's resize-only onFrame mirror.
			const style = f.float()!.getAttribute("style")!;
			assert.match(style, /left:\s*400px/);  // 500 - grab offset 100
			assert.match(style, /top:\s*0(?:px)?;/); // 10 - grab offset 10
			assert.deepEqual(f.frames, [], "the drag itself still wrote no frame via onFrame");
		} finally { await f.dispose(); }
	});

	it("a drop inside the board outside the top band keeps the exact free frame", async () => {
		const f = await mountFollowupWorkspace();
		try {
			const before = f.float()!.getAttribute("style")!;
			f.pointer("pointerdown", 700, 110);
			f.pointer("pointermove", 130, 300);             // inside the board, outside the top band
			assert.equal(document.querySelector('[data-testid="workspace-snap-preview"]'), null, "no preview away from the top");
			assert.equal(f.frames.length, 0);
			assert.deepEqual(f.frameStyle(f.float()!.getAttribute("style") ?? ""), f.frameStyle(before));
			f.pointer("pointerup", 130, 300);
			assert.ok(f.float(), "a floating window never docks outside the top band");
			const style = f.float()!.getAttribute("style")!;
			assert.match(style, /left:\s*30px/);   // 130 - grab offset 100
			assert.match(style, /top:\s*290px/);   // 300 - grab offset 10
			assert.deepEqual(f.frames, []);
			assert.ok(document.querySelector('[data-testid="workspace-column-col-a"]'), "the docked column is untouched");
		} finally { await f.dispose(); }
	});
});

describe("mounted follow-up header — T45 held-button reproducer", () => {
	it("hover with no pointerdown never previews, writes a frame or persists a layout", async () => {
		const f = await mountFollowupWorkspace();
		try {
			const before = f.float()!.getAttribute("style")!;
			const beforeStore = store.get(workspaceStorageKey("fixture"));
			f.pointer("pointermove", 10, 300, false, 0);  // left edge, no button, no pointerdown
			f.pointer("pointermove", 500, 10, false, 0);  // top edge, still no button
			assert.equal(document.querySelector('[data-testid="workspace-snap-preview"]'), null, "no snap preview on hover");
			assert.equal(f.frames.length, 0);
			assert.equal(f.float()!.getAttribute("style"), before, "no frame write");
			assert.equal(store.get(workspaceStorageKey("fixture")), beforeStore, "no persisted layout change");
		} finally { await f.dispose(); }
	});

	it("a stale armed session is cancelled by a buttonless hover so no later up can dock", async () => {
		const f = await mountFollowupWorkspace();
		try {
			const before = f.float()!.getAttribute("style")!;
			const beforeStore = store.get(workspaceStorageKey("fixture"));

			f.pointer("pointerdown", 700, 110, false, 1);  // arm the gesture
			f.pointer("pointermove", 10, 300, false, 0);   // lost pointerup, then a hover with no button
			assert.equal(document.querySelector('[data-testid="workspace-snap-preview"]'), null,
				"no preview: the old code docked here on an ordinary hover");
			assert.equal(f.float()!.getAttribute("style"), before);

			// The listeners were detached, so neither event can commit a snap.
			f.pointer("pointermove", 10, 300, false, 1);
			f.pointer("pointerup", 10, 300, false, 1);
			assert.ok(f.float(), "still floating — no dock from the cancelled session");
			assert.equal(f.float()!.getAttribute("style"), before, "the original frame is unchanged");
			assert.equal(document.querySelector('[data-testid="workspace-snap-preview"]'), null);
			assert.equal(f.frames.length, 0);
			assert.equal(store.get(workspaceStorageKey("fixture")), beforeStore);
		} finally { await f.dispose(); }
	});
});

describe("mounted standalone follow-up popover has no drag path but keeps resize", () => {
	it("renders the header without grip/cursor-grab and all eight resize handles", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const onFrame: Frame[] = [];
		try {
			await act(async () => {
				root.render(createElement(SideThreadPopover, {
					state,
					chatId: "fixture",
					composer: () => null,
					frame: { ...floatFrame },
					onFrame: (next) => { onFrame.push({ ...next }); },
					onAsk: async () => true,
					onStop() {},
					onExpand() {},
					onFloat() {},
					onClose() {},
				}));
			});
			const header = document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
			assert.ok(header, "header still renders");
			assert.equal(header.querySelector(".lucide-grip-vertical"), null, "no grip without a workspace drag");
			assert.equal(header.className.includes("cursor-grab"), false);
			assert.equal(document.querySelectorAll('[data-testid^="side-thread-resize"]').length, 8);

			// Resize remains the local frame writer: a south-edge drag reports
			// the resized frame through onFrame.
			const handle = document.querySelector<HTMLElement>('[data-testid="side-thread-resize"]')!;
			handle.setPointerCapture = () => {};
			const down = new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
			Object.assign(down, { pointerId: 2, button: 0, clientX: 700, clientY: 340 });
			act(() => { handle.dispatchEvent(down); });
			const move = new dom.window.Event("pointermove", { bubbles: true, cancelable: true });
			Object.assign(move, { pointerId: 2, clientX: 700, clientY: 380 });
			act(() => { handle.dispatchEvent(move); });
			assert.equal(onFrame.length, 2, "initial frame + resized frame");
			assert.equal(onFrame.at(-1)!.height, 280);
			assert.equal(onFrame.at(-1)!.width, 320);
			const up = new dom.window.Event("pointerup", { bubbles: true, cancelable: true });
			act(() => { handle.dispatchEvent(up); });
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});
