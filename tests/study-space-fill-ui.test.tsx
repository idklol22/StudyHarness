/**
 * 02-T141 — UI guards for the always-filled, never-empty strip.
 * linkedom + react-dom/client with the CSS-module load hook from
 * tests/today-screen.test.tsx. `React` must be a resolvable global because
 * tsx uses the classic JSX transform. The strip width is injected through the
 * `stripWidth` test seam so the assertion is deterministic.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { emptyStudySpace, type StudySpaceState, type TileRef } from "../src/core/study-space/layout.ts";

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

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
});

const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];

const tile: TileRef = { id: "a", kind: "pdf", subjectId: "s1", title: "Tile a" };

/** One column with exactly one tile, the layout close/float leaves behind. */
const oneTileState: StudySpaceState = {
	...emptyStudySpace(),
	columns: [{ id: "col-1", width: "full", groups: ["a"].length ? [{ id: `g-${"col-1"}`, tabIds: [...["a"]], activeTabId: ["a"][0]! }] : [], split: 0.5 }],
	tiles: { a: tile },
	focusedTileId: "a",
};

async function render(state: StudySpaceState, dragging: Parameters<typeof TileStrip>[0]["dragging"] = null) {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<TileStrip
				state={state}
				onDispatch={() => undefined}
				library={emptyLibrary}
				pendingColumnId={null}
				dragging={dragging}
				onDraggingChange={() => undefined}
				onFocusColumn={() => undefined}
				onSetState={() => undefined}
				stripWidth={1200}
			/>,
		);
	});
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
	return {
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

describe("02-T141 UI: never an empty column or blank strip", () => {
	it("renders one full-width column, no placeholder button, and an authoritative flex width", async () => {
		const view = await render(oneTileState);
		try {
			const strip = document.querySelector<HTMLElement>('[data-testid="study-strip"]');
			assert.ok(strip, "the strip renders");
			assert.match(strip!.textContent ?? "", /^((?!Drop a file here).)*$/s, "no placeholder text");

			const columns = [...document.querySelectorAll<HTMLElement>("[data-column-id]")];
			assert.equal(columns.length, 1, "exactly one column section");
			assert.equal(columns[0]!.dataset.columnId, "col-1");
			assert.equal(columns[0]!.style.flex, "0 0 1200px", "fillStripWidths output is authoritative");

			// The T140 right-edge resize handle stays on the only column.
			assert.ok(document.querySelector('[data-testid="column-resize-col-1"]'), "resize handle survives");
		} finally {
			await view.unmount();
		}
	});

	it("shows no drag ghost or drop marker while dragging is null", async () => {
		const view = await render(oneTileState);
		try {
			const marked = [...document.querySelectorAll<HTMLElement>("*")]
				.filter((element) => element.style.zIndex === "61");
			assert.equal(marked.length, 0, "no 2px edge or 1px stack line without a drag");
			assert.equal(document.querySelectorAll('[data-testid="study-strip"] > div[style*="position: fixed"]').length, 0,
				"no ghost while idle");
		} finally {
			await view.unmount();
		}
	});

	it("renders no column sections at all for a zero-tile workspace (only the muted line)", async () => {
		const view = await render(emptyStudySpace());
		try {
			assert.equal(document.querySelectorAll("[data-column-id]").length, 0);
			const strip = document.querySelector<HTMLElement>('[data-testid="study-strip"]');
			assert.match(strip!.textContent ?? "", /Open a file from the left/);
			assert.doesNotMatch(strip!.textContent ?? "", /Drop a file here/);
		} finally {
			await view.unmount();
		}
	});
});
