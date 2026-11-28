/**
 * 01-T156 — UI guards for the 2D grid of row strips (linkedom, never jsdom).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { emptyStudySpace, type StudySpaceAction, type StudySpaceState, type TileRef } from "../src/core/study-space/layout.ts";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module", shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const dom = parseHTML("<!doctype html><html><body></body></html>");
installModalDom(dom);
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.defineProperty(dom.document, "onchange", { configurable: true, value: null });
let active: Element = dom.document.body;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
Object.defineProperty(dom.window.HTMLElement.prototype, "focus", {
	configurable: true, writable: true,
	value(this: HTMLElement) { active = this; this.dispatchEvent(new dom.window.Event("focusin", { bubbles: true })); },
});
Object.defineProperty(dom.window.HTMLElement.prototype, "blur", {
	configurable: true, writable: true,
	value(this: HTMLElement) { active = dom.document.body; this.dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); },
});
const capturedPointers = new Set<number>();
Object.assign(dom.window.HTMLElement.prototype, {
	setPointerCapture(id: number) { capturedPointers.add(id); },
	releasePointerCapture(id: number) { capturedPointers.delete(id); },
	hasPointerCapture(id: number) { return capturedPointers.has(id); },
});
Object.assign(globalThis, {
	window: dom.window,
	self: dom.window, document: dom.document,
	Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	Node: dom.window.Node, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px", getPropertyValue: () => "" }),
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({
	matches: false, media: "", onchange: null,
	addListener: () => {}, removeListener: () => {},
	addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
});

const { TileStrip } = await import("../components/study-space/tile-strip.tsx");
const { StudySpaceView } = await import("../components/study-space/study-space.tsx");

const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];
const noop = () => undefined;
const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const column = (id: string, tabIds: string[], rowId: string) => ({
	id, width: "full" as const,
	groups: [{ id: `g-${id}`, tabIds, activeTabId: tabIds[0]! }],
	split: 0.5, rowId,
});
const twoRows = (focusedTileId: string | null = null): StudySpaceState => ({
	...emptyStudySpace(),
	rows: [{ id: "row-1" }, { id: "row-2" }],
	columns: [column("col-1", ["a"], "row-1"), column("col-2", ["b"], "row-2")],
	tiles: { a: tile("a"), b: tile("b") },
	focusedTileId,
});

async function render(state: StudySpaceState, onDispatch: (a: StudySpaceAction) => void = noop) {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	const draw = async (next: StudySpaceState) => {
		await act(async () => {
			root.render(<TileStrip state={next} onDispatch={onDispatch} library={emptyLibrary}
				pendingColumnId={null} dragging={null} onDraggingChange={noop}
				onFocusColumn={noop} onSetState={noop} stripWidth={1200} />);
		});
		await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
	};
	await draw(state);
	return { draw, async unmount() { await act(async () => { root.unmount(); }); host.remove(); } };
}

function wheel(element: Element, deltaX: number, deltaY: number, shiftKey = false) {
	const event = new dom.window.Event("wheel", { bubbles: true, cancelable: true });
	Object.assign(event, { deltaX, deltaY, shiftKey, clientX: 200, clientY: 100 });
	act(() => { element.dispatchEvent(event); });
	return event;
}

function pointer(type: string, clientX: number, clientY: number) {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		button: { value: 0 }, buttons: { value: 1 },
		clientX: { value: clientX }, clientY: { value: clientY },
		pointerId: { value: 1 }, shiftKey: { value: false },
	});
	return event;
}

function rectOf(el: Element, left: number, top: number, right: number, bottom: number) {
	(el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
		({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

describe("01-T156 UI: 2D grid of row strips", () => {
	it("renders one strip per row and a gutter button for each", async () => {
		const view = await render(twoRows());
		try {
			assert.equal(dom.document.querySelectorAll('[data-testid="study-grid"]').length, 1);
			const strips = [...dom.document.querySelectorAll<HTMLElement>("main[data-row-id]")];
			assert.deepEqual(strips.map((s) => s.dataset.rowId), ["row-1", "row-2"]);
			assert.equal(strips[0]!.getAttribute("data-testid"), "study-strip");
			assert.equal(strips[1]!.getAttribute("data-testid"), "study-strip-row-2");
			const buttons = [...dom.document.querySelectorAll<HTMLElement>('button[aria-label^="Remove row"]')];
			assert.equal(buttons.length, 2);
			assert.ok(buttons.every((b) => b.hasAttribute("disabled")));
		} finally { await view.unmount(); }
	});

	it("pans only the hovered row on a two-axis wheel", async () => {
		const view = await render(twoRows());
		try {
			const strips = [...dom.document.querySelectorAll<HTMLElement>("main[data-row-id]")];
			for (const strip of strips) Object.assign(strip, { scrollWidth: 2400, clientWidth: 1200, scrollLeft: 100 });
			wheel(strips[1]!, 50, 0);
			assert.equal(strips[1]!.scrollLeft, 150);
			assert.equal(strips[0]!.scrollLeft, 100);
			assert.equal(wheel(strips[1]!, 0, 120).defaultPrevented, false, "vertical grid scroll stays native");
		} finally { await view.unmount(); }
	});

	it("does not steal a wheel from scrollable tile content", async () => {
		const view = await render(twoRows());
		try {
			const strip = dom.document.querySelector<HTMLElement>('main[data-row-id="row-2"]')!;
			Object.assign(strip, { scrollWidth: 2400, clientWidth: 1200, scrollLeft: 100 });
			const scroller = strip.querySelector<HTMLElement>("[data-tile-scroll]")!;
			assert.ok(scroller);
			Object.assign(scroller, { scrollHeight: 1000, clientHeight: 100, scrollWidth: 200, clientWidth: 200 });
			wheel(scroller, 40, 120);
			assert.equal(strip.scrollLeft, 100);
			const shift = wheel(scroller, 0, 120, true);
			assert.equal(shift.defaultPrevented, true, "Shift+wheel always pans the row");
			assert.equal(strip.scrollLeft, 220);
		} finally { await view.unmount(); }
	});

	it("dispatches removeRow from an empty row's gutter button", async () => {
		const actions: StudySpaceAction[] = [];
		const state: StudySpaceState = {
			...twoRows(),
			rows: [{ id: "row-1" }, { id: "row-2", scratch: true }],
			columns: [column("col-1", ["a"], "row-1")],
			tiles: { a: tile("a") },
		};
		const view = await render(state, (a) => { actions.push(a); });
		try {
			const button = dom.document.querySelector<HTMLElement>('button[aria-label="Remove row 2"]')!;
			assert.equal(button.hasAttribute("disabled"), false);
			act(() => { button.click(); });
			assert.deepEqual(actions, [{ type: "removeRow", rowId: "row-2" }]);
		} finally { await view.unmount(); }
	});

	it("the shell's Add row button dispatches addRow", async () => {
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		const filesPanel = {
			width: 280, collapsed: false, query: "", loading: false, narrow: false,
			onQueryChange: noop, onToggleCollapsed: noop, onResize: noop,
			onResetWidth: noop, onClose: noop, onNewNote: noop,
		};
		try {
			await act(async () => {
				root.render(<StudySpaceView library={emptyLibrary} state={twoRows()} filesPanel={filesPanel}
					dragging={null} pendingColumnId={null} onOpenFile={noop} onNewNote={noop}
					onOpenChat={noop} onFocusColumn={noop} onSetState={noop} onOpenTile={noop}
					onDispatch={(a) => { actions.push(a); }} onDraggingChange={noop} />);
			});
			const button = dom.document.querySelector<HTMLElement>('button[aria-label="Add row"]')!;
			assert.ok(button);
			act(() => { button.click(); });
			assert.deepEqual(actions, [{ type: "addRow" }]);
		} finally { await act(async () => { root.unmount(); }); host.remove(); }
	});
});

describe("per-row strip width measurement", () => {
	it("only row 0 inherits the shell width; later rows measure themselves", async () => {
		const previous = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		const callbacks: Array<(entries: unknown[]) => void> = [];
		Object.defineProperty(globalThis, "ResizeObserver", {
			configurable: true, writable: true,
			value: class {
				observe() {}
				unobserve() {}
				disconnect() {}
				constructor(callback: () => void) { callbacks.push(callback); }
			},
		});
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<TileStrip state={twoRows()} onDispatch={noop} library={emptyLibrary}
					pendingColumnId={null} dragging={null} onDraggingChange={noop}
					onFocusColumn={noop} onSetState={noop} stripWidth={800} />);
			});
			const strips = [...dom.document.querySelectorAll<HTMLElement>("main[data-row-id]")];
			assert.equal(strips[0]!.dataset.stripWidth, "800", "row 0 uses the shell's measured width");
			assert.equal(strips[1]!.dataset.stripWidth, "1200", "row 2 starts from its own fallback");
			// A real resize of row 2 updates only that row.
			Object.assign(strips[1]!, { clientWidth: 500 });
			await act(async () => { for (const callback of callbacks) callback([]); });
			assert.equal(strips[1]!.dataset.stripWidth, "500");
			assert.equal(strips[0]!.dataset.stripWidth, "800", "row 0 keeps the shell width");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
			if (previous) Object.defineProperty(globalThis, "ResizeObserver", previous);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});
});
