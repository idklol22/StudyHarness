/**
 * T154 — jsdom render of a stacked column: two windows in ONE column with a
 * draggable divider, whose drag persists floored per-group heights.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
	GROUP_MIN_HEIGHT,
	type StudySpaceAction,
	type StudySpaceState,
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

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
const win = dom.window;
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: win.document,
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
	floating: {},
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

describe("T154 — stacked column render", () => {
	it("renders two groups in one column with a draggable divider", async () => {
		const actions: StudySpaceAction[] = [];
		const host = win.document.createElement("div");
		win.document.body.appendChild(host);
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
			const columns = win.document.querySelectorAll("[data-dnd-column]");
			assert.equal(columns.length, 1, "one column");
			const groups = win.document.querySelectorAll("[data-dnd-group]");
			assert.equal(groups.length, 2, "two stacked windows in that column");
			assert.deepEqual(
				Array.from(groups).map((element) => element.getAttribute("data-group-id")),
				["g-a", "g-b"],
				"top to bottom order",
			);
			const divider = win.document.querySelector<HTMLElement>('[data-testid="split-col-1"]');
			assert.ok(divider, "the divider between the two windows is rendered");
			assert.equal(divider!.getAttribute("role"), "separator");
			assert.match(divider!.getAttribute("aria-label") ?? "", /Resize stacked groups/);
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
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});
