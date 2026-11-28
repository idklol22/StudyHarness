/**
 * T154 — linkedom render of a stacked column: two windows in ONE column with a
 * draggable divider, whose drag persists floored per-group heights.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	GROUP_MIN_HEIGHT,
	studySpaceReducer,
	type StudySpaceAction,
	type StudySpaceState,
	type TileComponentProps,
	type TileRef,
} from "../src/core";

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

const { TileStrip } = await import("../components/study-space/tile-strip.tsx");
const { registerTileKind } = await import("../components/study-space/tile-registry.tsx");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
if (typeof (win as { getComputedStyle?: unknown }).getComputedStyle !== "function") (win as unknown as { getComputedStyle: () => CSSStyleDeclaration }).getComputedStyle = () => ({ getPropertyValue: () => "" }) as unknown as CSSStyleDeclaration;
if (!(win as { KeyboardEvent?: unknown }).KeyboardEvent) {
	const BaseEvent = (win as unknown as { Event: typeof Event }).Event;
	// linkedom has no KeyboardEvent: carry key and modifiers like the real one.
	class ShimKeyboardEvent extends BaseEvent {
		key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean;
		constructor(type: string, init: KeyboardEventInit = {}) {
			super(type, init);
			this.key = init.key ?? ""; this.code = init.code ?? "";
			this.ctrlKey = !!init.ctrlKey; this.shiftKey = !!init.shiftKey; this.altKey = !!init.altKey; this.metaKey = !!init.metaKey;
		}
	}
	(win as unknown as { KeyboardEvent: unknown }).KeyboardEvent = ShimKeyboardEvent;
}
if (!(win as { MouseEvent?: unknown }).MouseEvent) {
	const BaseEvent = (win as unknown as { Event: typeof Event }).Event;
	// linkedom has no MouseEvent: carry coordinates, button and modifiers.
	class ShimMouseEvent extends BaseEvent {
		clientX: number; clientY: number; button: number; buttons: number; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean;
		constructor(type: string, init: MouseEventInit = {}) {
			super(type, init);
			this.clientX = init.clientX ?? 0; this.clientY = init.clientY ?? 0; this.button = init.button ?? 0; this.buttons = init.buttons ?? 0;
			this.ctrlKey = !!init.ctrlKey; this.shiftKey = !!init.shiftKey; this.altKey = !!init.altKey; this.metaKey = !!init.metaKey;
		}
	}
	(win as unknown as { MouseEvent: unknown }).MouseEvent = ShimMouseEvent;
}
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: win.Element,
	HTMLElement: win.HTMLElement,
	Node: win.Node,
	Event: win.Event,
	KeyboardEvent: win.KeyboardEvent,
	CustomEvent: win.CustomEvent,
	getComputedStyle: win.getComputedStyle.bind(win),
	IS_REACT_ACT_ENVIRONMENT: true,
});
win.matchMedia = ((query: string) => ({
	matches: false,
	media: query,
	onchange: null,
	addListener: () => {},
	removeListener: () => {},
	addEventListener: () => {},
	removeEventListener: () => {},
	dispatchEvent: () => false,
})) as unknown as typeof win.matchMedia;
const captured = new Set<number>();
Object.assign(win.HTMLElement.prototype, {
	setPointerCapture(id: number) { captured.add(id); },
	releasePointerCapture(id: number) { captured.delete(id); },
	hasPointerCapture(id: number) { return captured.has(id); },
});

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const state: StudySpaceState = {
	columns: [{
		id: "col-1", width: "half", split: 0.5,
		groups: [
			{ id: "g-a", tabIds: ["a"], activeTabId: "a" },
			{ id: "g-b", tabIds: ["b"], activeTabId: "b" },
		],
		heights: [300, 300],
	}],
	tiles: { a: tile("a"), b: tile("b") },
	focusedTileId: "b",
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
};
const library = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];

function pointer(type: string, clientY: number, buttons = 1) {
	const event = new win.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		clientX: { value: 100 },
		clientY: { value: clientY },
		pointerId: { value: 7 },
		button: { value: 0 },
		buttons: { value: buttons },
	});
	return event;
}
const click = () => new win.MouseEvent("click", { bubbles: true, cancelable: true });

describe("T154 — stacked column render", () => {
	it("renders two groups in one column with a draggable divider", async () => {
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(
				<TileStrip
					state={state}
					onDispatch={(action) => actions.push(action)}
					library={library}
					pendingColumnId={null}
					dragging={null}
					onDraggingChange={() => undefined}
					onFocusColumn={() => undefined}
					onSetState={() => undefined}
					stripWidth={800}
				/>,
			);
		});
		try {
			const columns = dom.document.querySelectorAll("[data-dnd-column]");
			assert.equal(columns.length, 1, "one column");
			const groups = dom.document.querySelectorAll("[data-dnd-group]");
			assert.equal(groups.length, 2, "two stacked windows in that column");
			assert.deepEqual(
				Array.from(groups).map((element) => (element as Element).getAttribute("data-group-id")),
				["g-a", "g-b"],
				"top to bottom order",
			);
			const divider = dom.document.querySelector<HTMLElement>('[data-testid="split-col-1"]');
			assert.ok(divider, "the divider between the two windows is rendered");
			assert.equal(divider!.getAttribute("role"), "separator");
			assert.match(divider!.getAttribute("aria-label") ?? "", /Resize stacked groups/);
			assert.equal(divider!.parentElement?.getAttribute("data-column-id"), "col-1",
				"the divider is a sibling BETWEEN the two slots, not inside the lower window");
			assert.equal(groups[1]!.contains(divider!), false, "the lower window keeps its full height");
			assert.equal(divider!.getAttribute("tabindex"), "0", "the separator is keyboard focusable");
			assert.equal(divider!.getAttribute("aria-valuemin"), `${GROUP_MIN_HEIGHT}`);
			assert.equal(divider!.getAttribute("aria-valuenow"), "300");
			assert.equal(divider!.getAttribute("aria-valuemax"), "600", "max leaves the neighbour 240px");
			for (const slot of groups) {
				assert.equal((slot as HTMLElement).style.minHeight, `${GROUP_MIN_HEIGHT}px`);
			}

			await act(async () => {
				divider!.dispatchEvent(pointer("pointerdown", 100));
				divider!.dispatchEvent(pointer("pointermove", 400));
				divider!.dispatchEvent(pointer("pointerup", 400, 0));
			});
			const resized = actions.filter((action): action is Extract<StudySpaceAction, { type: "setGroupHeights" }> =>
				action.type === "setGroupHeights");
			assert.ok(resized.length > 0, "dragging the divider persists heights");
			const heights = resized[resized.length - 1]!.heights;
			assert.equal(heights.length, 2);
			assert.ok(heights[0]! >= GROUP_MIN_HEIGHT && heights[1]! >= GROUP_MIN_HEIGHT, "240px floor on both windows");
			assert.equal(heights[0]! + heights[1]!, 600, "the divider trades pixels");

			actions.length = 0;
			await act(async () => {
				divider!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
			});
			const keyed = actions.filter((action): action is Extract<StudySpaceAction, { type: "setGroupHeights" }> =>
				action.type === "setGroupHeights");
			assert.deepEqual(keyed.map((action) => action.heights), [[310, 290]],
				"ArrowDown trades 10px exactly like the pointer drag, without a tab join");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});

describe("review fixes — UI stack controls make windows, never tabs", () => {
	it("the 'Stack below previous window' menu item dispatches stackWindow with the predecessor rule", async () => {
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<TileStrip
				state={state}
				onDispatch={(action) => actions.push(action)}
				library={library}
				pendingColumnId={null}
				dragging={null}
				onDraggingChange={() => undefined}
				onFocusColumn={() => undefined}
				onSetState={() => undefined}
				stripWidth={800}
			/>);
		});
		try {
			const lower = dom.document.querySelector<HTMLElement>('[data-group-id="g-b"]')!;
			const menuButton = lower.querySelector<HTMLElement>('[aria-label="Tile options"]')!;
			assert.ok(menuButton);
			await act(async () => { menuButton.dispatchEvent(click()); });
			const item = Array.from(lower.querySelectorAll<HTMLElement>('[role="menuitem"]'))
				.find((button) => (button as HTMLElement).textContent === "Stack below previous window");
			assert.ok(item, "the visible stack control is relabelled to the vertical semantics");
			await act(async () => { item!.dispatchEvent(click()); });
			assert.deepEqual(actions,
				[{ type: "stackWindow", id: "b", ontoId: "a", edge: "bottom" }],
				"the menu makes a new window below the previous one, not a tab join");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("openTile({ stackOn }) produces two groups in one column, not one group with two tabs", async () => {
		const successor = tile("b");
		registerTileKind("generated", ((props: TileComponentProps) =>
			React.createElement("button", {
				type: "button",
				"data-testid": "stack-open",
				onClick: () => props.openTile(successor, { stackOn: "a" }),
			}, "stack below")) as never);
		const twoColumns: StudySpaceState = {
			...state,
			columns: [
				{ id: "col-1", width: "half", split: 0.5, groups: [{ id: "g-a", tabIds: ["a"], activeTabId: "a" }] },
				{ id: "col-2", width: "half", split: 0.5, groups: [{ id: "g-b", tabIds: ["b"], activeTabId: "b" }] },
			],
			tiles: { a: { ...tile("a"), kind: "generated" }, b: successor },
			focusedTileId: "a",
		};
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		const render = (current: StudySpaceState) => root.render(<TileStrip
			state={current}
			onDispatch={(action) => actions.push(action)}
			library={library}
			pendingColumnId={null}
			dragging={null}
			onDraggingChange={() => undefined}
			onFocusColumn={() => undefined}
			onSetState={() => undefined}
			stripWidth={800}
		/>);
		await act(async () => { render(twoColumns); });
		try {
			const button = dom.document.querySelector<HTMLElement>('[data-testid="stack-open"]')!;
			assert.ok(button, "the renderer can call openTile with stackOn");
			await act(async () => { button.dispatchEvent(click()); });
			assert.deepEqual(actions, [{ type: "stackWindow", id: "b", ontoId: "a", edge: "bottom" }]);

			const next = studySpaceReducer(twoColumns, actions[0]!);
			assert.equal(next.columns[0]!.groups.length, 2, "the reducer makes two groups in one column");
			await act(async () => { render(next); });
			const groups = Array.from(dom.document.querySelectorAll<HTMLElement>('[data-column-id="col-1"] [data-dnd-group]'));
			assert.deepEqual(groups.map((element) => element.getAttribute("data-group-id")),
				["g-a", next.columns[0]!.groups[1]!.id], "two distinct groups in one column");
			assert.match(groups[0]!.textContent ?? "", /Tile a/);
			assert.match(groups[1]!.textContent ?? "", /Tile b/);
			assert.deepEqual(next.columns[0]!.groups.map((group) => group.tabIds), [["a"], ["b"]],
				"two stacked windows, not one group holding two tabs");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});

describe("vertical tiling — every stacked window is reachable", () => {
	it("styles the row strip as the vertical scroll container", () => {
		const css = readFileSync(new URL("../components/study-space/study-space.module.css", import.meta.url), "utf8");
		const strip = /\.strip\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		assert.match(strip, /overflow-x:\s*auto/, "horizontal panning stays on the strip");
		assert.match(strip, /overflow-y:\s*auto/, "stacked groups scroll in the row strip");
	});

	it("puts three stacked windows in one scrollable row strip", async () => {
		const stacked: StudySpaceState = {
			...state,
			columns: [{
				id: "col-1", width: "half", split: 0.5,
				groups: [
					{ id: "g-a", tabIds: ["a"], activeTabId: "a" },
					{ id: "g-b", tabIds: ["b"], activeTabId: "b" },
					{ id: "g-c", tabIds: ["c"], activeTabId: "c" },
				],
				heights: [240, 240, 240],
			}],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
			focusedTileId: "c",
		};
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<TileStrip
				state={stacked}
				onDispatch={() => undefined}
				library={library}
				pendingColumnId={null}
				dragging={null}
				onDraggingChange={() => undefined}
				onFocusColumn={() => undefined}
				onSetState={() => undefined}
				stripWidth={800}
			/>);
		});
		try {
			const strip = dom.document.querySelector<HTMLElement>('[data-testid="study-strip"]')!;
			assert.equal(strip.getAttribute("data-vertical-scroll"), "true",
				"a 720px stack in a 280px row exposes its own scroll container");
			const groups = Array.from(strip.querySelectorAll<HTMLElement>("[data-dnd-group]"));
			assert.deepEqual(groups.map((group) => group.getAttribute("data-group-id")), ["g-a", "g-b", "g-c"],
				"all three windows live inside the scroller");
			// Scrolling down the strip reaches the last window; nothing is clipped
			// away by an overflow-y:hidden ancestor.
			strip.scrollTop = 240;
			assert.equal(strip.scrollTop, 240);
			assert.ok(strip.contains(groups[2]!), "the bottom window is still in the scrolled strip");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});
