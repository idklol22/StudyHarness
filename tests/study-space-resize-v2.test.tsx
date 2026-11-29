/**
 * FIX QRESIZE — integration coverage for the full gesture path:
 *   pointer gesture → v2 WorkflowAction root → reducer → fillStripWidths → rendered flex.
 * The old tests only collected dispatched actions; they never applied them.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	activeWorkflow,
	workflowReducer,
	workflowStateFromV1,
	type WorkflowState,
} from "../src/core/study-space/workflows.ts";
import { fillStripWidths } from "../src/core/study-space/fill.ts";
import {
	emptyStudySpace,
	serializeStudySpace,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";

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
const win = dom.window as unknown as { innerWidth: number; innerHeight: number; matchMedia?: (query: string) => { matches: boolean } };
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
});
const captured = new Set<number>();
Object.assign(dom.window.HTMLElement.prototype, {
	setPointerCapture(id: number) { captured.add(id); },
	releasePointerCapture(id: number) { captured.delete(id); },
	hasPointerCapture(id: number) { return captured.has(id); },
});
win.innerWidth = 1280;
win.innerHeight = 800;
win.matchMedia = () => ({ matches: false });

const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];
const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });

function pointer(type: string, init: { button?: number; buttons?: number; clientX?: number; pointerId?: number } = {}) {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		button: { value: init.button ?? 0 },
		buttons: { value: init.buttons ?? (type === "pointermove" ? 1 : 0) },
		clientX: { value: init.clientX ?? 0 },
		clientY: { value: 0 },
		pointerId: { value: init.pointerId ?? 1 },
		shiftKey: { value: false },
	});
	return event;
}

function gridWith(columns: StudySpaceState["columns"]): StudySpaceState {
	const ids = columns.flatMap((column) => column.groups.flatMap((group) => group.tabIds));
	return {
		...emptyStudySpace(),
		columns,
		tiles: Object.fromEntries(ids.map((id) => [id, tile(id)])),
		focusedTileId: ids.at(-1) ?? null,
	};
}

/** Mount the strip and apply every action through the v2 root reducer. */
async function mount(grid: StudySpaceState) {
	let root: WorkflowState = workflowStateFromV1(serializeStudySpace(grid));
	const actions: StudySpaceAction[] = [];
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const reactRoot: Root = createRoot(host);
	const render = async () => {
		await act(async () => {
			reactRoot.render(
				<TileStrip
					state={activeWorkflow(root).grid}
					onDispatch={(action) => {
						actions.push(action);
						root = workflowReducer(root, { type: "grid", action });
					}}
					library={emptyLibrary}
					pendingColumnId={null}
					dragging={null}
					onDraggingChange={() => undefined}
					onFocusColumn={() => undefined}
					onSetState={() => undefined}
				/>,
			);
		});
	};
	const flush = async () => { await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); }); };
	await render();
	await flush();
	return {
		actions,
		root: () => root,
		async rerender() { await render(); await flush(); },
		flexOf(id: string): string | undefined {
			return host.querySelector<HTMLElement>(`[data-column-id="${id}"]`)?.style.flex;
		},
		async unmount() { await act(async () => { reactRoot.unmount(); }); host.remove(); },
	};
}

it("a last-column right-edge drag tracks the pointer through the v2 root", async () => {
	const grid = gridWith([
		{ id: "col-1", width: "half", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.5, pxWidth: 500 },
		{ id: "col-2", width: "half", groups: [{ id: "g-2", tabIds: ["b"], activeTabId: "b" }], split: 0.5, pxWidth: 500 },
	]);
	const view = await mount(grid);
	try {
		const handle = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-col-2"]');
		assert.ok(handle, "the last column has a right-edge handle");
		await act(async () => {
			handle!.dispatchEvent(pointer("pointerdown", { clientX: 500 }));
			handle!.dispatchEvent(pointer("pointermove", { clientX: 560, buttons: 1 }));
			handle!.dispatchEvent(pointer("pointerup", { clientX: 560 }));
		});
		await view.rerender();

		const widths = view.actions.filter((a) => a.type === "setColumnPxWidth");
		assert.deepEqual(widths.map((a) => [a.columnId, a.width]), [["col-2", 560]],
			"only the last column changes — no fabricated neighbour");
		const stored = activeWorkflow(view.root()).grid.columns[1]!.pxWidth;
		assert.equal(stored, 560);
		const columns = activeWorkflow(view.root()).grid.columns;
		assert.deepEqual(fillStripWidths(columns, 1200), [500, 560],
			"dragged widths are rendered exactly, without re-filling the strip");
		assert.equal(view.flexOf("col-2"), "0 0 560px");
	} finally {
		await view.unmount();
	}
});

it("a lone workflow column resizes instead of being ignored", async () => {
	const grid = gridWith([{ id: "col-1", width: "full", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.5 }]);
	const view = await mount(grid);
	try {
		const handle = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-col-1"]');
		assert.ok(handle);
		await act(async () => {
			handle!.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
			handle!.dispatchEvent(pointer("pointermove", { clientX: 160, buttons: 1 }));
			handle!.dispatchEvent(pointer("pointerup", { clientX: 160 }));
		});
		await view.rerender();
		const stored = activeWorkflow(view.root()).grid.columns[0]!.pxWidth;
		assert.equal(stored, 1260, "start width 1200 + 60px drag");
		assert.equal(view.flexOf("col-1"), "0 0 1260px");
	} finally {
		await view.unmount();
	}
});
