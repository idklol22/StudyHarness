/**
 * FIX C — the pane view lifts only the focused window into its measured box.
 * linkedom render only (repo UI-test convention).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { emptyStudySpace, studySpaceReducer, type StudySpaceState, type TileRef } from "../src/core";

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

const { TileStrip } = await import("../components/study-space/tile-strip.tsx");
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	Node: dom.window.Node,
	Event: dom.window.Event,
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
	IS_REACT_ACT_ENVIRONMENT: true,
});

const tile = (id: string): TileRef => ({ id, kind: "note", subjectId: "s1", title: `Tile ${id}` });
const base: StudySpaceState = {
	...emptyStudySpace(),
	columns: [{
		id: "col-1", width: "full", split: 0.5,
		groups: [
			{ id: "g-a", tabIds: ["a", "b"], activeTabId: "b" },
			{ id: "g-c", tabIds: ["c"], activeTabId: "c" },
		],
	}],
	tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
	focusedTileId: "a",
};
const noop = () => undefined;

async function render(state: StudySpaceState, pane: Parameters<typeof TileStrip>[0]["pane"]) {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(<TileStrip state={state} onDispatch={noop}
			library={{ subjects: [], files: [], materials: [] } as never}
			pendingColumnId={null} dragging={null} onDraggingChange={noop}
			onFocusColumn={noop} onSetState={noop} stripWidth={800} pane={pane} />);
	});
	return {
		async unmount() { await act(async () => { root.unmount(); }); host.remove(); },
	};
}

describe("FIX C — pane visuals", () => {
	it("positions the focused quarter pane and leaves the rest of the strip alone", async () => {
		const view = await render(base, {
			tileId: "a", scale: "quarter", anchor: "top-right",
			rect: { left: 10, top: 20, width: 400, height: 300 },
		});
		try {
			const pane = dom.document.querySelector<HTMLElement>('[data-pane-scale="quarter"]')!;
			assert.ok(pane, "the focused group is marked as a pane");
			assert.equal(pane.getAttribute("data-pane-anchor"), "top-right");
			assert.equal(pane.style.position, "fixed");
			assert.equal(pane.style.left, "10px");
			assert.equal(pane.style.top, "20px");
			assert.equal(pane.style.width, "400px");
			assert.equal(pane.style.height, "300px");
			assert.match(pane.textContent ?? "", /Tile a/, "the FOCUSED tab is shown, not the last active one");
			assert.equal(pane.querySelectorAll('[role="tab"]').length, 0, "no sibling tab bar inside the pane");
			assert.equal(dom.document.querySelectorAll('[data-pane-scale="quarter"]').length, 1,
				"only one window is lifted");
			assert.deepEqual(base.columns[0]!.groups[0]!.tabIds, ["a", "b"], "store data is untouched");
		} finally { await view.unmount(); }
	});

	it("the shell computes the box with paneGeometry and passes it to the strip", () => {
		const source = readFileSync(new URL("../components/study-space/study-space.tsx", import.meta.url), "utf8");
		assert.match(source, /paneGeometry\(paneState\.scale, paneState\.anchor, paneBox\)/);
		assert.match(source, /pane=\{paneState && paneRect \? \{ \.\.\.paneState, rect: paneRect \} : null\}/);
	});

	it("requires the focused tile to exist", () => {
		const missing = studySpaceReducer(base, { type: "setPaneScale", mode: "half" });
		assert.equal(missing.pane?.tileId, "a");
		const noFocus = studySpaceReducer({ ...base, focusedTileId: "gone" }, { type: "setPaneScale", mode: "half" });
		assert.equal(noFocus.pane, undefined);
	});
});
