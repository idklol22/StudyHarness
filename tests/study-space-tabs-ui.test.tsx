/**
 * 03-T142 — the Chrome-style tab strip rendered by TileWindow. linkedom +
 * createRoot (same CSS-module load hook as today-screen.test.tsx) so the real
 * production component is exercised without a browser.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { registerTileKind } from "../components/study-space/tile-registry.tsx";
import type { TileComponentProps } from "../src/core";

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
const { emptyStudySpace, studySpaceReducer } = await import("../src/core/study-space/layout.ts");

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});
registerTileKind("pdf", ((props: TileComponentProps) =>
	React.createElement("div", { "data-testid": "body-pdf" }, props.tile.title)) as never);

const tile = (id: string, title: string) => ({ id, kind: "pdf" as const, subjectId: "s1", title });

/** linkedom has no MouseEvent constructor: a plain Event with a `button`
 *  property is enough for React's synthetic mouse-event interface. */
function mouseEvent(type: string, button: number): Event {
	const event = new dom.window.Event(type, { bubbles: true });
	Object.defineProperty(event, "button", { value: button });
	return event;
}

it("a 3-tab group renders three tab buttons and no body chrome is duplicated", async () => {
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root: Root = createRoot(host as unknown as HTMLElement);
	const actions: string[] = [];
	try {
		await act(async () => {
			root.render(React.createElement(TileWindow, {
				tile: tile("a", "Paper A"),
				focused: true,
				tabs: [tile("a", "Paper A"), tile("b", "Paper B"), tile("c", "Paper C")],
				activeTabId: "a",
				onSetActiveTab: (id: string) => actions.push(`setActiveTab:${id}`),
				onCloseTab: (id: string) => actions.push(`close:${id}`),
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
			}));
		});
		assert.equal(dom.document.querySelectorAll("[data-tab-id]").length, 3);
		assert.equal(dom.document.querySelector('[data-testid="tab-b"]')?.getAttribute("data-tab-id"), "b");
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});

it("clicking tab 2 asks for setActiveTab, middle-click asks for close, and a body click emits no action", async () => {
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root: Root = createRoot(host as unknown as HTMLElement);
	const actions: Array<{ label: string }> = [];
	try {
		await act(async () => {
			root.render(React.createElement(TileWindow, {
				tile: tile("a", "Paper A"),
				focused: true,
				tabs: [tile("a", "Paper A"), tile("b", "Paper B"), tile("c", "Paper C")],
				activeTabId: "a",
				onSetActiveTab: (id: string) => actions.push({ label: `setActiveTab:${id}` }),
				onCloseTab: (id: string) => actions.push({ label: `close:${id}` }),
				onReorderTab: () => {},
				onFocus: () => actions.push({ label: "focus" }),
				onClose: () => actions.push({ label: "close-a" }),
				onCycleWidth: () => {},
				onMoveNewColumn: () => {},
				onStackPrevious: () => {},
				onSetState: () => {},
				onOpenTile: () => {},
				onTitlePointerDown: () => {},
				onTitlePointerMove: () => {},
				onTitlePointerUp: () => {},
			}));
		});
		const tabB = dom.document.querySelector('[data-testid="tab-b"]') as HTMLElement;
		await act(async () => {
			tabB.dispatchEvent(mouseEvent("click", 0));
		});
		assert.deepEqual(actions.map((a) => a.label), ["setActiveTab:b"]);

		actions.length = 0;
		await act(async () => {
			tabB.dispatchEvent(mouseEvent("auxclick", 1));
		});
		assert.deepEqual(actions.map((a) => a.label), ["close:b"]);

		actions.length = 0;
		const body = dom.document.querySelector('[data-testid="body-pdf"]') as HTMLElement;
		await act(async () => {
			body.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		assert.deepEqual(actions, [], "a body click is layout-neutral");
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});

function keyEvent(key: string): Event {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: key });
	return event;
}

it("tabs are keyboard operable with a roving tabindex and an associated panel", async () => {
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root: Root = createRoot(host as unknown as HTMLElement);
	const actions: string[] = [];
	try {
		await act(async () => {
			root.render(React.createElement(TileWindow, {
				tile: tile("a", "Paper A"),
				focused: true,
				tabs: [tile("a", "Paper A"), tile("b", "Paper B"), tile("c", "Paper C")],
				activeTabId: "a",
				onSetActiveTab: (id: string) => actions.push(`setActiveTab:${id}`),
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
			}));
		});
		const tabA = dom.document.querySelector<HTMLElement>('[data-testid="tab-a"]')!;
		const tabB = dom.document.querySelector<HTMLElement>('[data-testid="tab-b"]')!;
		assert.equal(tabA.getAttribute("tabindex"), "0", "the active tab is in the tab order");
		assert.equal(tabB.getAttribute("tabindex"), "-1", "inactive tabs are reached with arrow keys");
		assert.equal(tabA.getAttribute("aria-controls"), "tabpanel-a");
		const panel = dom.document.querySelector<HTMLElement>("[role='tabpanel']")!;
		assert.equal(panel.getAttribute("role"), "tabpanel");
		assert.equal(panel.id, "tabpanel-a");

		await act(async () => { tabA.dispatchEvent(keyEvent("ArrowRight")); });
		await act(async () => { tabA.dispatchEvent(keyEvent("End")); });
		await act(async () => { tabA.dispatchEvent(keyEvent("ArrowLeft")); });
		assert.deepEqual(actions, ["setActiveTab:b", "setActiveTab:c", "setActiveTab:c"],
			"Right steps forward, End jumps to the last tab, Left wraps around");
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});

it("setActiveTab never reorders or removes tabs", () => {
	let state = emptyStudySpace();
	state = studySpaceReducer(state, { type: "open", tile: tile("a", "Paper A") });
	state = studySpaceReducer(state, { type: "open", tile: tile("b", "Paper B") });
	state = studySpaceReducer(state, { type: "open", tile: tile("c", "Paper C") });
	const group = state.columns[0]!.groups[0]!;
	assert.deepEqual(group.tabIds, ["a", "b", "c"]);
	const next = studySpaceReducer(state, { type: "setActiveTab", groupId: group.id, tabId: "b" });
	assert.deepEqual(next.columns[0]!.groups[0]!.tabIds, ["a", "b", "c"]);
	assert.equal(next.columns[0]!.groups[0]!.activeTabId, "b");
	assert.equal(next.focusedTileId, "b");
});
