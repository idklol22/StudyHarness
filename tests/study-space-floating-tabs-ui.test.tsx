/**
 * 04-T143 — UI contract for free floating + tab docking. linkedom +
 * createRoot with the same CSS-module load hook as tests/today-screen.test.tsx;
 * tsx uses the classic JSX transform so `React` must be a global.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { registerTileKind } from "../components/study-space/tile-registry.tsx";
import { emptyStudySpace, overviewBoxes, overviewFloatBoxes, type StudySpaceAction, type StudySpaceState, type TileComponentProps, type TileRef } from "../src/core";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { TileWindow } = await import("../components/study-space/tile-window.tsx");
const { TileStrip } = await import("../components/study-space/tile-strip.tsx");
const { Overview } = await import("../components/study-space/overview.tsx");

const dom = parseHTML("<html><body></body></html>");
const win = dom.window as unknown as {
	Event: typeof Event;
	innerWidth: number;
	innerHeight: number;
	matchMedia?: (query: string) => { matches: boolean };
};
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
});
win.innerWidth = 1280;
win.innerHeight = 800;
win.matchMedia = () => ({ matches: false });
Object.assign(dom.window.HTMLElement.prototype, {
	setPointerCapture() {},
	releasePointerCapture() {},
	hasPointerCapture() { return false; },
});
registerTileKind("pdf", ((props: TileComponentProps) =>
	React.createElement("div", { "data-testid": "body-pdf" }, props.tile.title)) as never);

const tile = (id: string, title = `Paper ${id}`): TileRef => ({ id, kind: "pdf", subjectId: "s1", title });
const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];

function mouse(type: string, button = 0): Event {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "button", { value: button });
	return event;
}

function pointer(type: string, init: { button?: number; buttons?: number; clientX?: number; clientY?: number; pointerId?: number } = {}): Event {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		button: { value: init.button ?? 0 },
		buttons: { value: init.buttons ?? (type === "pointermove" ? 1 : 0) },
		clientX: { value: init.clientX ?? 0 },
		clientY: { value: init.clientY ?? 0 },
		pointerId: { value: init.pointerId ?? 1 },
		shiftKey: { value: false },
	});
	return event;
}

async function flush() {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}

async function mount(element: React.ReactElement) {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root: Root = createRoot(host);
	await act(async () => { root.render(element); });
	await flush();
	return {
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

const windowProps = {
	focused: true,
	onCloseTab: () => {},
	onReorderTab: () => {},
	onFocus: () => {},
	onClose: () => {},
	onCycleWidth: () => {},
	onMoveNewColumn: () => {},
	onStackPrevious: () => {},
	onSetState: () => {},
	onOpenTile: () => {},
	onTitlePointerDown: () => {},
	onTitlePointerMove: () => {},
	onTitlePointerUp: () => {},
};

describe("TileWindow title-bar float/dock toggle", () => {
	it("a docked tile renders Float window and forwards the click to onFloat", async () => {
		const calls: string[] = [];
		const mounted = await mount(React.createElement(TileWindow, {
			...windowProps,
			tile: tile("a"),
			onFloat: () => calls.push("float"),
		}));
		try {
			const button = dom.document.querySelector<HTMLElement>('[aria-label="Float window"]');
			assert.ok(button, "the docked tile has a Float button");
			await act(async () => { button!.dispatchEvent(mouse("click")); });
			await flush();
			assert.deepEqual(calls, ["float"]);
		} finally {
			await mounted.unmount();
		}
	});

	it("a floating group renders Dock window, a real tab strip and eight resize grips", async () => {
		const mounted = await mount(React.createElement(TileWindow, {
			...windowProps,
			tile: tile("a"),
			floating: true,
			tabs: [tile("a"), tile("b"), tile("c")],
			activeTabId: "b",
			groupId: "g-1",
			onDock: () => {},
			onTabFloat: () => {},
			onTabDockOn: () => {},
		}));
		try {
			assert.ok(dom.document.querySelector('[aria-label="Dock window"]'), "floats show Dock instead");
			assert.equal(dom.document.querySelector('[aria-label="Float window"]'), null);
			assert.equal(dom.document.querySelectorAll("[data-tab-id]").length, 3, "the floating group has a real tab strip");
			assert.equal(dom.document.querySelector('[data-testid="tab-b"]')?.getAttribute("aria-selected"), "true");
			const grips = [...dom.document.querySelectorAll<HTMLElement>('[data-testid^="float-resize-"]')];
			assert.equal(grips.length, 8);
			for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
				assert.ok(dom.document.querySelector(`[data-testid="float-resize-${edge}-a"]`), `${edge} grip exists`);
			}
		} finally {
			await mounted.unmount();
		}
	});
});

describe("TileStrip floating integration", () => {
	const floatingState = (): StudySpaceState => ({
		...emptyStudySpace(),
		columns: [{
			id: "col-1", width: "full", split: 0.5,
			groups: [{ id: "g-1", tabIds: ["a", "b"], activeTabId: "a" }],
		}],
		tiles: { a: tile("a"), b: tile("b") },
		focusedTileId: "a",
		floating: {
			b: {
				x: 80, y: 64, width: 480, height: 320, z: 3,
				groupId: "g-1", tabIds: ["b"], activeTabId: "b", originColumnId: "col-1", index: 0,
			},
		},
	});

	async function renderStrip(state: StudySpaceState) {
		const actions: StudySpaceAction[] = [];
		const mounted = await mount(React.createElement(TileStrip, {
			state,
			onDispatch: (action) => actions.push(action),
			library: emptyLibrary,
			pendingColumnId: null,
			dragging: null,
			onDraggingChange: () => undefined,
			onFocusColumn: () => undefined,
			onSetState: () => undefined,
		}));
		return { actions, ...mounted };
	}

	it("clicking a floating window raises it and keeps the 40+z stacking", async () => {
		const rendered = await renderStrip(floatingState());
		try {
			const shell = dom.document.querySelector<HTMLElement>('[data-testid="floating-b"]');
			assert.ok(shell, "the float shell rendered");
			assert.equal(shell!.style.zIndex, "43", "40 + z");
			await act(async () => { shell!.dispatchEvent(pointer("pointerdown", { clientX: 100, clientY: 80 })); });
			await flush();
			assert.ok(rendered.actions.some((a) => a.type === "raiseFloat" && a.id === "b"), "raiseFloat was dispatched");
			assert.ok(rendered.actions.some((a) => a.type === "focus" && a.id === "b"), "focus was dispatched");
			assert.ok(dom.document.querySelector('[aria-label="Dock window"]'), "the float's title bar has a Dock button");
		} finally {
			await rendered.unmount();
		}
	});

	it("a floating group renders its tab strip from the float's tabIds", async () => {
		const state = floatingState();
		state.floating.b!.tabIds = ["a", "b"];
		state.floating.b!.activeTabId = "b";
		const rendered = await renderStrip(state);
		try {
			const shell = dom.document.querySelector<HTMLElement>('[data-testid="floating-b"]');
			assert.equal(shell?.querySelectorAll("[data-tab-id]").length, 2, "the floating window has its own tab strip");
			assert.equal(shell?.querySelector('[data-testid="tab-b"]')?.getAttribute("aria-selected"), "true");
		} finally {
			await rendered.unmount();
		}
	});

	it("a docked tile's Float button dispatches floatTab with a measured rect", async () => {
		const rendered = await renderStrip(floatingState());
		try {
			const button = dom.document.querySelector<HTMLElement>('[aria-label="Float window"]');
			assert.ok(button, "the docked tile's Float button exists");
			await act(async () => { button!.dispatchEvent(mouse("click")); });
			await flush();
			const floated = rendered.actions.find((a): a is Extract<StudySpaceAction, { type: "floatTab" }> => a.type === "floatTab");
			assert.equal(floated?.id, "a");
			assert.ok(floated?.rect && Number.isFinite(floated.rect.width));
		} finally {
			await rendered.unmount();
		}
	});
});

function dataTransferEvent(type: string, tabId: string): Event {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", {
		value: { getData: (_format: string) => tabId, setData: () => {} },
	});
	return event;
}

describe("review 2 — one tab drag has one outcome", () => {
	it("a native dragstart cancels the pointer float and the drop owns the dock", async () => {
		const floats: string[] = [];
		const docks: string[] = [];
		const mounted = await mount(React.createElement(TileWindow, {
			...windowProps,
			tile: tile("a"),
			tabs: [tile("a"), tile("b")],
			activeTabId: "a",
			onTabFloat: (id) => floats.push(id),
			onTabDockOn: (id, onto) => docks.push(`${id}->${onto}`),
		}));
		try {
			const tab = dom.document.querySelector<HTMLElement>('[data-testid="tab-b"]');
			assert.ok(tab, "the dragged tab exists");
			await act(async () => { tab!.dispatchEvent(pointer("pointerdown", { clientX: 10, clientY: 10, buttons: 1 })); });
			await act(async () => { tab!.dispatchEvent(pointer("pointermove", { clientX: 60, clientY: 60, buttons: 1 })); });
			await act(async () => { tab!.dispatchEvent(dataTransferEvent("dragstart", "b")); });
			await act(async () => { tab!.dispatchEvent(pointer("pointerup", { clientX: 60, clientY: 60 })); });
			await flush();
			assert.deepEqual(floats, [], "the pointer path stands down once dragstart fires");
			const bar = dom.document.querySelector<HTMLElement>('[data-tab-bar-id]');
			assert.ok(bar, "the tab bar is a drop target");
			await act(async () => { bar!.dispatchEvent(dataTransferEvent("drop", "b")); });
			await flush();
			assert.deepEqual(docks, ["b->a"], "the native drop docks the tab once");
			assert.deepEqual(floats, [], "the drop does not also float the tab");
		} finally {
			await mounted.unmount();
		}
	});
});

describe("review 5 — narrow viewport clamps the whole frame", () => {
	it("width and height shrink before the origin is clamped", async () => {
		const prevMatchMedia = win.matchMedia;
		win.matchMedia = () => ({ matches: true });
		win.innerWidth = 600;
		win.innerHeight = 500;
		const state: StudySpaceState = {
			...emptyStudySpace(),
			columns: [{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-1", tabIds: ["a", "b"], activeTabId: "a" }] }],
			tiles: { a: tile("a"), b: tile("b") },
			focusedTileId: "a",
			floating: { b: { x: 500, y: 400, width: 800, height: 600, z: 3, tabIds: ["b"], activeTabId: "b" } },
		};
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(React.createElement(TileStrip, {
					state, onDispatch: (action) => actions.push(action), library: emptyLibrary,
					pendingColumnId: null, dragging: null, onDraggingChange: () => undefined,
					onFocusColumn: () => undefined, onSetState: () => undefined,
				}));
			});
			await flush();
			const shell = dom.document.querySelector<HTMLElement>('[data-testid="floating-b"]');
			assert.ok(shell);
			assert.equal(shell!.style.width, "600px", "the oversized width is clamped to the viewport");
			assert.equal(shell!.style.height, "500px", "the oversized height is clamped to the viewport");
			assert.equal(shell!.style.left, "0", "the origin is clamped after the size");
			assert.equal(shell!.style.top, "0");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
			win.matchMedia = prevMatchMedia;
			win.innerWidth = 1280;
			win.innerHeight = 800;
		}
	});
});

describe("review 3 — overview raises the float carrying a non-key tab", () => {
	it("clicking a carried tab card raises the float's map key", async () => {
		const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
		(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => cb();
		const actions: StudySpaceAction[] = [];
		const state = emptyStudySpace();
		state.tiles = { a: tile("a"), b: tile("b") };
		state.columns = [{ id: "col-1", width: "full", split: 0.5, groups: [] }];
		state.floating = {
			a: { x: 10, y: 10, width: 400, height: 300, z: 2, tabIds: ["a", "b"], activeTabId: "b" },
		};
		const mounted = await mount(React.createElement(Overview, {
			state,
			onDispatch: (action) => actions.push(action),
			stripPaneRef: { current: null },
		}));
		try {
			const card = dom.document.querySelector<HTMLElement>('[data-overview-tile-id="b"]');
			assert.ok(card, "the non-key tab has an overview card");
			await act(async () => { card!.dispatchEvent(pointer("pointerdown", { clientX: 10, clientY: 10, buttons: 1 })); });
			await act(async () => { card!.dispatchEvent(pointer("pointerup", { clientX: 10, clientY: 10 })); });
			await flush();
			assert.ok(actions.some((action) => action.type === "raiseFloat" && action.id === "a"),
				"raiseFloat receives the float key, not the carried tab id");
			assert.ok(actions.some((action) => action.type === "focus" && action.id === "b"));
		} finally {
			await mounted.unmount();
			(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
		}
	});
});

describe("review 8 — overview float cards dock onto each other", () => {
	it("dragging one float card onto another dispatches dockTile with ontoId", async () => {
		const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
		(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => cb();
		const actions: StudySpaceAction[] = [];
		const state = emptyStudySpace();
		state.tiles = { a: tile("a"), b: tile("b"), c: tile("c") };
		state.columns = [{
			id: "col-1", width: "full", split: 0.5,
			groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }],
		}];
		state.floating = {
			b: { x: 10, y: 10, width: 400, height: 300, z: 1, tabIds: ["b"], activeTabId: "b" },
			c: { x: 40, y: 40, width: 400, height: 300, z: 2, tabIds: ["c"], activeTabId: "c" },
		};
		const boxes = overviewBoxes(state, 480, 400, 12);
		const floats = overviewFloatBoxes(state, boxes);
		const source = floats.find((box) => box.tabId === "b")!;
		const target = floats.find((box) => box.tabId === "c")!;
		const mounted = await mount(React.createElement(Overview, {
			state,
			onDispatch: (action) => actions.push(action),
			stripPaneRef: { current: null },
		}));
		try {
			const card = dom.document.querySelector<HTMLElement>('[data-overview-tile-id="b"]');
			assert.ok(card, "the source float card exists");
			await act(async () => { card!.dispatchEvent(pointer("pointerdown", { clientX: source.x + 10, clientY: source.y + 10, buttons: 1 })); });
			await act(async () => { card!.dispatchEvent(pointer("pointermove", { clientX: target.x + 10, clientY: target.y + 10, buttons: 1 })); });
			await flush();
			await act(async () => { card!.dispatchEvent(pointer("pointerup", { clientX: target.x + 10, clientY: target.y + 10 })); });
			await flush();
			const dock = actions.find((a): a is Extract<StudySpaceAction, { type: "dockTile" }> => a.type === "dockTile");
			assert.ok(dock, "a float dropped on another float docks");
			assert.equal(dock!.id, "b");
			assert.equal(dock!.ontoId, "c");
			assert.equal(dock!.activeTabId, "b");
		} finally {
			await mounted.unmount();
			(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
		}
	});
});
