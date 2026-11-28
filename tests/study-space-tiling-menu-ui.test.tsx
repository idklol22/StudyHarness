/**
 * T158 review fix 8 — the ⋯ menu keeps its old window controls at the top
 * level, groups the 17 tiling shortcuts in a Tiling submenu, and shows only
 * Close for floating tiles (where every tiling action is guarded to no-op).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { registerTileKind } from "../components/study-space/tile-registry.tsx";
import type { ShortcutId, TileComponentProps } from "../src/core";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
		}
		return nextLoad(url, context);
	},
});

const { TileWindow } = await import("../components/study-space/tile-window.tsx");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document,
	Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
registerTileKind("pdf", ((props: TileComponentProps) =>
	React.createElement("div", { "data-testid": "body-pdf" }, props.tile.title)) as never);

const tile = { id: "a", kind: "pdf" as const, subjectId: "s1", title: "Paper A" };
const byTest = (id: string) => dom.document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = () => {
	const event = new dom.window.Event("click", { bubbles: true });
	Object.defineProperty(event, "button", { value: 0 });
	return event;
};

async function mount(floating: boolean, onRun: (id: ShortcutId) => void, onClose: () => void) {
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const root: Root = createRoot(host as unknown as HTMLElement);
	await act(async () => {
		root.render(React.createElement(TileWindow, {
			tile, focused: true, floating,
			onFocus: () => {}, onClose, onCycleWidth: () => {},
			onMoveNewColumn: () => {}, onStackPrevious: () => {},
			onSetState: () => {}, onOpenTile: () => {}, onRunShortcut: onRun,
		}));
	});
	return {
		root,
		dispose: async () => { await act(async () => root.unmount()); host.remove(); },
	};
}

describe("T158 review 8 — tiling menu grouping", () => {
	it("docked windows get a Tiling submenu whose items run the gallery actions", async () => {
		const runs: ShortcutId[] = [];
		const view = await mount(false, (id) => runs.push(id), () => {});
		try {
			await act(async () => { byTest("tile-a")!.querySelector('[aria-label="Tile options"]')!.dispatchEvent(click()); });
			assert.ok(byTest("tiling-menu-a"), "Tiling submenu toggle is visible");
			assert.ok(dom.document.querySelector('[role="menuitem"]')!.textContent?.includes("Move to new column"));
			assert.equal(byTest("tile-menu-ws-fullscreen-a"), null, "tiling items stay out of the top level");

			await act(async () => { byTest("tiling-menu-a")!.dispatchEvent(click()); });
			const tilingIds = [
				"ws-join-left", "ws-join-right", "ws-split-out",
				"ws-stack-above", "ws-stack-below", "ws-gather", "ws-spread",
				"ws-quarter-1", "ws-quarter-2", "ws-quarter-3", "ws-quarter-4",
				"ws-quarter-left", "ws-quarter-right", "ws-quarter-up", "ws-quarter-down",
				"ws-width-prev", "ws-width-next", "ws-fullscreen",
			] as const satisfies readonly ShortcutId[];
			for (const id of tilingIds) {
				assert.ok(byTest(`tile-menu-${id}-a`), `submenu item ${id} renders`);
			}
			await act(async () => { byTest("tile-menu-ws-fullscreen-a")!.dispatchEvent(click()); });
			assert.deepEqual(runs, ["ws-fullscreen"]);
			assert.equal(byTest("tiling-menu-a"), null, "the menu closes after a run");
		} finally {
			await view.dispose();
		}
	});

	it("floating windows get no tiling items at all — only Close", async () => {
		let closed = 0;
		const view = await mount(true, () => { assert.fail("no tiling action may run from a float"); }, () => { closed++; });
		try {
			await act(async () => { byTest("tile-a")!.querySelector('[aria-label="Tile options"]')!.dispatchEvent(click()); });
			assert.equal(byTest("tiling-menu-a"), null);
			assert.equal(byTest("tile-menu-ws-fullscreen-a"), null);
			const items = Array.from(dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
				.map((element) => element.textContent);
			assert.deepEqual(items, ["Close"]);
			await act(async () => { byTest("tile-menu-close-a")!.dispatchEvent(click()); });
			assert.equal(closed, 1);
		} finally {
			await view.dispose();
		}
	});
});
