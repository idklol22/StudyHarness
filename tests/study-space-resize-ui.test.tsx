/**
 * 01-T140 — UI pointer gestures for exact-pixel column and floating resize.
 * linkedom + react-dom/client with the same CSS-module load hook as
 * tests/today-screen.test.tsx. tsx uses the classic JSX transform, so `React`
 * must be a resolvable global.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	emptyStudySpace,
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
const win = dom.window as unknown as {
	Event: typeof Event;
	PointerEvent?: unknown;
	innerWidth: number;
	innerHeight: number;
	matchMedia?: (query: string) => { matches: boolean };
};
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
});
// linkedom has no Pointer Events capture API; stub the three methods the
// gesture handlers call so pointerdown/move/up can be dispatched in node.
const capturedPointers = new Set<number>();
Object.assign(dom.window.HTMLElement.prototype, {
	setPointerCapture(id: number) { capturedPointers.add(id); },
	releasePointerCapture(id: number) { capturedPointers.delete(id); },
	hasPointerCapture(id: number) { return capturedPointers.has(id); },
});
win.innerWidth = 1280;
win.innerHeight = 800;
win.matchMedia = () => ({ matches: false });

const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];

const tile = (id: string): TileRef => ({
	id, kind: "pdf", subjectId: "s1", title: `Tile ${id}`,
});

async function flush() {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}

/** Minimal pointer event carrying the fields the gesture handlers read. */
function pointer(type: string, init: { button?: number; buttons?: number; clientX?: number; clientY?: number; pointerId?: number } = {}) {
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

async function renderStrip(state: StudySpaceState) {
	const actions: StudySpaceAction[] = [];
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root: Root = createRoot(host);
	await act(async () => {
		root.render(
			<TileStrip
				state={state}
				onDispatch={(action) => actions.push(action)}
				library={emptyLibrary}
				pendingColumnId={null}
				dragging={null}
				onDraggingChange={() => undefined}
				onFocusColumn={() => undefined}
				onSetState={() => undefined}
			/>,
		);
	});
	await flush();
	return {
		actions,
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

it("dragging a column's right-edge handle dispatches an exact, clamped px width", async () => {
	const base = emptyStudySpace(); // one empty col-1 column
	// A tile must exist anywhere in the map for the strip to render columns at
	// all; keeping it out of every column leaves col-1 genuinely empty.
	const state: StudySpaceState = { ...base, tiles: { orphan: tile("orphan") } };
	const { actions, unmount } = await renderStrip(state);
	try {
		const handle = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-col-1"]');
		assert.ok(handle, "the empty column still renders its resize handle");

		await act(async () => {
			handle!.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
			handle!.dispatchEvent(pointer("pointermove", { clientX: 180, buttons: 1 }));
			handle!.dispatchEvent(pointer("pointerup", { clientX: 180 }));
		});
		await flush();

		const widths = actions.filter((a): a is Extract<StudySpaceAction, { type: "setColumnPxWidth" }> =>
			a.type === "setColumnPxWidth");
		assert.ok(widths.length > 0, "a setColumnPxWidth action was dispatched");
		for (const action of widths) {
			assert.equal(action.columnId, "col-1");
			assert.ok(Number.isFinite(action.width), "width is finite");
			assert.ok(action.width >= 240, "width is clamped at the 240px floor");
		}
	} finally {
		await unmount();
	}
});

it("a floating window exposes eight grips and dragging e dispatches resizeFloat edge e", async () => {
	const base = emptyStudySpace();
	const withTile: StudySpaceState = {
		...base,
		columns: [{ id: "col-1", width: "full", tileIds: ["f1"], split: 0.5 }],
		tiles: { f1: tile("f1") },
		focusedTileId: "f1",
		floating: {
			f1: { x: 80, y: 80, width: 480, height: 320, z: 1, originColumnId: "col-1", index: 0 },
		},
	};
	const { actions, unmount } = await renderStrip(withTile);
	try {
		const grips = [...dom.document.querySelectorAll<HTMLElement>('[data-testid^="float-resize-"]')];
		assert.equal(grips.length, 8, "4 edges + 4 corners");
		for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
			assert.ok(dom.document.querySelector(`[data-testid="float-resize-${edge}-f1"]`), `${edge} handle exists`);
		}

		const east = dom.document.querySelector<HTMLElement>('[data-testid="float-resize-e-f1"]')!;
		await act(async () => {
			east.dispatchEvent(pointer("pointerdown", { clientX: 500, clientY: 100 }));
			east.dispatchEvent(pointer("pointermove", { clientX: 560, clientY: 100, buttons: 1 }));
			east.dispatchEvent(pointer("pointerup", { clientX: 560, clientY: 100 }));
		});
		await flush();

		const resizes = actions.filter((a): a is Extract<StudySpaceAction, { type: "resizeFloat" }> =>
			a.type === "resizeFloat");
		assert.ok(resizes.length > 0, "a resizeFloat action was dispatched");
		assert.ok(resizes.some((a) => a.id === "f1" && a.edge === "e"), "edge e was dispatched with the tile id");
	} finally {
		await unmount();
	}
});
