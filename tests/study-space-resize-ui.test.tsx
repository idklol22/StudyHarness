/**
 * 01-T140 — UI pointer gestures for exact-pixel column resize.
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

function keyEvent(key: string): Event {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: key });
	return event;
}

it("column separators are keyboard-operable and expose their current width", async () => {
	const base = emptyStudySpace();
	const state: StudySpaceState = {
		...base,
		columns: [{ id: "col-1", width: "full", split: 0.5, pxWidth: 400,
			groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }] }],
		tiles: { a: tile("a") },
		focusedTileId: "a",
	};
	const { actions, unmount } = await renderStrip(state);
	try {
		const right = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-col-1"]')!;
		const left = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-left-col-1"]')!;
		for (const handle of [right, left]) {
			assert.equal(handle.getAttribute("tabindex"), "0", "the separator is in the tab order");
			assert.equal(handle.getAttribute("aria-valuenow"), "400", "its current width is exposed");
		}
		await act(async () => {
			right.dispatchEvent(keyEvent("ArrowRight"));
			right.dispatchEvent(keyEvent("ArrowLeft"));
		});
		const widths = actions.filter((a): a is Extract<StudySpaceAction, { type: "setColumnPxWidth" }> =>
			a.type === "setColumnPxWidth");
		assert.deepEqual(widths.map((a) => a.width), [410, 390]);

		await act(async () => { left.dispatchEvent(keyEvent("ArrowLeft")); });
		const afterLeft = actions.filter((a): a is Extract<StudySpaceAction, { type: "setColumnPxWidth" }> =>
			a.type === "setColumnPxWidth");
		assert.equal(afterLeft.at(-1)?.width, 410, "the left handle grows toward the left");
	} finally {
		await unmount();
	}
});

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

it("dragging a column's left-edge handle trades pixels with its left neighbour, floored at 240", async () => {
	const base = emptyStudySpace();
	const state: StudySpaceState = {
		...base,
		columns: [
			{ id: "col-1", width: "half", groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }], split: 0.5, pxWidth: 500 },
			{ id: "col-2", width: "half", groups: [{ id: "g-2", tabIds: ["b"], activeTabId: "b" }], split: 0.5, pxWidth: 500 },
		],
		tiles: { a: tile("a"), b: tile("b") },
		focusedTileId: "b",
	};
	const { actions, unmount } = await renderStrip(state);
	try {
		// Every column has both edges; the first column's left edge too.
		for (const id of ["col-1", "col-2"]) {
			assert.ok(dom.document.querySelector(`[data-testid="column-resize-${id}"]`), `${id} right handle`);
			assert.ok(dom.document.querySelector(`[data-testid="column-resize-left-${id}"]`), `${id} left handle`);
		}
		const handle = dom.document.querySelector<HTMLElement>('[data-testid="column-resize-left-col-2"]');
		assert.ok(handle, "the left-edge handle is rendered");

		await act(async () => {
			handle!.dispatchEvent(pointer("pointerdown", { clientX: 400 }));
			handle!.dispatchEvent(pointer("pointermove", { clientX: 460, buttons: 1 }));
			handle!.dispatchEvent(pointer("pointerup", { clientX: 460 }));
		});
		await flush();

		const widthsOf = () => actions.filter((a): a is Extract<StudySpaceAction, { type: "setColumnPxWidth" }> =>
			a.type === "setColumnPxWidth");
		assert.deepEqual(widthsOf().map((a) => [a.columnId, a.width]), [
			["col-2", 440], ["col-1", 560],
		]);

		// A far drag clamps the dragged column at the 240px floor; the left
		// neighbour takes all the remaining pixels.
		await act(async () => {
			handle!.dispatchEvent(pointer("pointerdown", { clientX: 400 }));
			handle!.dispatchEvent(pointer("pointermove", { clientX: 1400, buttons: 1 }));
			handle!.dispatchEvent(pointer("pointerup", { clientX: 1400 }));
		});
		await flush();
		const later = widthsOf();
		assert.equal(later.filter((a) => a.columnId === "col-2").at(-1)?.width, 240,
			"the dragged column floors at 240px");
		assert.ok(later.filter((a) => a.columnId === "col-1").every((a) => a.width >= 240),
			"the left neighbour never drops below 240px");
	} finally {
		await unmount();
	}
});
