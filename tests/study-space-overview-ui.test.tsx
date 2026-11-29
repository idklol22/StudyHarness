/**
 * The overview is a pure projection of the grid. When the grid is empty it
 * used to render a blank scrim; this pins the empty state and its absence once
 * a tile exists. linkedom + the repo's CSS-module proxy hook.
 */
import React, { act, createRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { emptyStudySpace, type StudySpaceState, type TileRef } from "../src/core";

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

const { Overview } = await import("../components/study-space/overview.tsx");

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	Node: dom.window.Node,
	Event: dom.window.Event,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
	IS_REACT_ACT_ENVIRONMENT: true,
});

const tile: TileRef = { id: "a", kind: "note", subjectId: "s1", title: "Note A" };
const withTile: StudySpaceState = {
	...emptyStudySpace(),
	columns: [{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }] }],
	tiles: { a: tile },
	focusedTileId: "a",
};

async function render(state: StudySpaceState) {
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(<Overview state={state} onDispatch={() => undefined} stripPaneRef={createRef<HTMLElement>()} />);
	});
	return {
		empty: dom.document.querySelector('[data-testid="study-overview-empty"]'),
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

it("an empty workspace shows a quiet message instead of a blank overview", async () => {
	const view = await render(emptyStudySpace());
	try {
		assert.ok(view.empty, "the empty state is rendered");
		assert.match(view.empty!.textContent ?? "", /No open windows/);
	} finally {
		await view.unmount();
	}
});

it("a workspace with a tile renders cards and no empty message", async () => {
	const view = await render(withTile);
	try {
		assert.equal(view.empty, null);
		assert.ok(dom.document.querySelector('[data-overview-tile-id="a"]'), "the tile card is rendered");
	} finally {
		await view.unmount();
	}
});
