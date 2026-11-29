/**
 * 02-T148 — UI guards for the workflow switcher and the v2 shell.
 * linkedom + react-dom/client with the same CSS-module load hook the other
 * study-space UI tests use. `React` must be a global for the classic JSX
 * transform.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { emptyStudySpace } from "../src/core/study-space/layout.ts";
import {
	parseWorkflowState,
	serializeWorkflowState,
	type WorkflowAction,
	type WorkflowState,
} from "../src/core/study-space/workflows.ts";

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

const dom = parseHTML("<html><body></body></html>");

// React is imported before this synthetic DOM exists, so its legacy
// input-event fallback is active here. The modal DOM helper installs the
// attachEvent shims that fallback needs; focus/blur publish focusin/focusout.
installModalDom(dom);
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.defineProperty(dom.document, "onchange", { configurable: true, value: null });
let active: Element = dom.document.body;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
Object.defineProperty(dom.window.HTMLElement.prototype, "focus", {
	configurable: true,
	writable: true,
	value(this: HTMLElement) {
		active = this;
		this.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
	},
});
Object.defineProperty(dom.window.HTMLElement.prototype, "blur", {
	configurable: true,
	writable: true,
	value(this: HTMLElement) {
		active = dom.document.body;
		this.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
	},
});
Object.assign(dom.window, {
	getSelection: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }),
	matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
});
// React needs a browser-like input `type` to treat the field as a text control.
Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
	configurable: true,
	get() { return this.getAttribute("type") ?? "text"; },
	set(value: string) { this.setAttribute("type", value); },
});
(dom.document as unknown as Record<string, unknown>).elementFromPoint = () => null;

const shell = await import("../components/study-space/study-space.tsx");
const { WorkflowSwitcher, workflowThumbnailBands } = await import("../components/study-space/workflow-switcher.tsx");

Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	Node: dom.window.Node,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ paddingLeft: "0px", paddingRight: "0px" }),
});
// linkedom has no Pointer Events capture API; stub the methods drags use.
const capturedPointers = new Set<number>();
Object.assign(dom.window.HTMLElement.prototype, {
	setPointerCapture(id: number) { capturedPointers.add(id); },
	releasePointerCapture(id: number) { capturedPointers.delete(id); },
	hasPointerCapture(id: number) { return capturedPointers.has(id); },
});

const noop = () => undefined;
const emptyLibrary = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof shell.StudySpaceView>[0]["library"];
const filesPanel = {
	width: 280, collapsed: false, query: "", loading: false, narrow: false,
	onQueryChange: noop, onToggleCollapsed: noop, onResize: noop,
	onResetWidth: noop, onClose: noop, onNewNote: noop,
};
const tile = (id: string) => ({ id, kind: "pdf" as const, subjectId: "s1", title: `Tile ${id}` });
const gridWith = (ids: string[]) => ({
	...emptyStudySpace(),
	columns: [{ id: "col-1", width: "full" as const, groups: ids.length
		? [{ id: "g-1", tabIds: ids, activeTabId: ids[0]! }] : [], split: 0.5 }],
	tiles: Object.fromEntries(ids.map((id) => [id, tile(id)])),
});
const stateOf = (workflows: Array<[string, string, string[]]>, active = "wf-1", zoom: WorkflowState["zoom"] = "workflows"): WorkflowState =>
	parseWorkflowState(serializeWorkflowState({
		workflows: workflows.map(([id, name, ids]) => ({ id, name, grid: gridWith(ids) })),
		activeWorkflowId: active,
		zoom,
	}));

function mounted(node: React.ReactElement) {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	return {
		async render(element: React.ReactElement) {
			await act(async () => { root.render(element); });
			await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
		},
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
		initial: node,
	};
}

function pointer(type: string, clientX: number, clientY: number, pointerId = 1) {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		button: { value: 0 }, buttons: { value: 1 },
		clientX: { value: clientX }, clientY: { value: clientY },
		pointerId: { value: pointerId }, shiftKey: { value: false },
	});
	return event;
}

async function renderSwitcher(state: WorkflowState, onDispatch: (action: WorkflowAction) => void = noop) {
	const view = mounted(<WorkflowSwitcher state={state} onDispatch={onDispatch} />);
	await view.render(<WorkflowSwitcher state={state} onDispatch={onDispatch} />);
	return view;
}

describe("02-T148 UI: the v2 shell", () => {
	it("shows the active workflow name in the header and cycles the zoom button title", async () => {
		const actions: WorkflowAction[] = [];
		const view = mounted(<div />);
		const state = stateOf([["wf-1", "Research", ["a"]], ["wf-2", "Drafting", []]], "wf-2", "grid");
		const draw = async (zoom: WorkflowState["zoom"]) => {
			await view.render(
				<shell.StudySpaceView
					library={emptyLibrary}
					state={{ ...state, zoom }}
					filesPanel={filesPanel}
					dragging={null}
					pendingColumnId={null}
					onOpenFile={noop}
					onNewNote={noop}
					onOpenChat={noop}
					onFocusColumn={noop}
					onSetState={noop}
					onOpenTile={noop}
					onDispatch={noop}
					onWorkflowDispatch={(action) => { actions.push(action); }}
					onDraggingChange={noop}
				/>,
			);
		};
		try {
			await draw("grid");
			assert.equal(document.querySelector('[data-testid="workflow-name"]')?.textContent, "Workspace · Drafting");
			assert.equal(document.querySelector<HTMLElement>('button[aria-label="Overview"]')?.title, "Overview");
			act(() => { document.querySelector<HTMLElement>('button[aria-label="Overview"]')!.click(); });
			assert.deepEqual(actions[0], { type: "setZoom", zoom: "overview" });

			await draw("overview");
			assert.equal(document.querySelector<HTMLElement>('button[aria-label="Overview"]')?.title, "All workflows");
			await draw("workflows");
			assert.equal(document.querySelector<HTMLElement>('button[aria-label="Overview"]')?.title, "Back to grid");
			assert.ok(document.querySelector('[data-testid="workflow-switcher"]'), "switcher mounts at the third stage");
			assert.ok(!document.querySelector('[data-testid="overview-surface"]'), "overview does not mount at workflows");
		} finally {
			await view.unmount();
		}
	});

	it("Ctrl+Alt+Arrow moves the focused tile instead of switching workflow", () => {
		const actions: WorkflowAction[] = [];
		const state = stateOf([["wf-1", "A", ["a"]], ["wf-2", "B", []]], "wf-1", "grid");
		state.workflows[0]!.grid.focusedTileId = "a";
		let prevented = false;
		let stopped = false;
		const event = {
			key: "ArrowRight", ctrlKey: true, altKey: true, metaKey: false, shiftKey: false,
			target: null,
			preventDefault() { prevented = true; },
			stopPropagation() { stopped = true; },
		} as unknown as KeyboardEvent;
		shell.handleWorkflowKeyDown(event, state, (action) => { actions.push(action); });
		assert.deepEqual(actions, [{ type: "grid", action: { type: "swapWithNeighbour", id: "a", direction: 1 } }]);
		assert.equal(prevented, true, "the chord is consumed");
		assert.equal(stopped, true, "the global ws-snap registry cannot also fire");
	});
});

describe("02-T148 UI: workflow switcher", () => {
	it("renders one card per workflow, live bands and an empty state", async () => {
		const state = stateOf([["wf-1", "Research", ["a"]], ["wf-2", "Empty", []]], "wf-1");
		const view = await renderSwitcher(state);
		try {
			const dialog = document.querySelector('[data-testid="workflow-switcher"]')!;
			assert.equal(dialog.getAttribute("role"), "dialog");
			assert.equal(dialog.getAttribute("aria-label"), "Workflows");
			const cards = [...document.querySelectorAll('[data-testid="workflow-card"]')];
			assert.equal(cards.length, 2);
			assert.equal(cards[0]!.getAttribute("aria-current"), "true");
			assert.equal(document.querySelectorAll('[data-testid="workflow-tile-band"]').length, 1, "the live grid produces one band");
			assert.match(cards[1]!.textContent ?? "", /Empty workflow/);
			assert.ok(document.querySelector('[data-testid="workflow-new-card"]'), "trailing New workflow card");
		} finally {
			await view.unmount();
		}
	});

	it("edits a name on Enter, reverts on Esc and dispatches on blur", async () => {
		const actions: WorkflowAction[] = [];
		const state = stateOf([["wf-1", "Old", []]], "wf-1");
		const view = await renderSwitcher(state, (action) => { actions.push(action); });
		const type = async (input: HTMLInputElement, value: string) => {
			await act(async () => {
				input.focus();
				input.value = value;
				input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			});
		};
		const key = async (input: HTMLInputElement, name: string) => {
			await act(async () => {
				const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
				Object.defineProperty(event, "key", { value: name });
				input.dispatchEvent(event);
			});
		};
		try {
			await act(async () => { document.querySelector<HTMLElement>('[data-testid="workflow-card-name"]')!.click(); });
			const input = document.querySelector<HTMLInputElement>('input[aria-label="Workflow name"]')!;
			assert.ok(input, "the inline field appears");
			assert.equal(input.getAttribute("maxlength") ?? input.getAttribute("maxLength"), "60");
			await type(input, "  New name  ");
			await key(input, "Enter");
			assert.deepEqual(actions, [{ type: "renameWorkflow", id: "wf-1", name: "New name" }]);

			// Esc reverts without dispatching.
			actions.length = 0;
			await view.render(<WorkflowSwitcher state={state} onDispatch={(action) => { actions.push(action); }} />);
			await act(async () => { document.querySelector<HTMLElement>('[data-testid="workflow-card-name"]')!.click(); });
			const second = document.querySelector<HTMLInputElement>('input[aria-label="Workflow name"]')!;
			await type(second, "Discard");
			await key(second, "Escape");
			assert.deepEqual(actions, []);

			// Blur commits the trimmed draft too.
			await act(async () => { document.querySelector<HTMLElement>('[data-testid="workflow-card-name"]')!.click(); });
			const third = document.querySelector<HTMLInputElement>('input[aria-label="Workflow name"]')!;
			await type(third, "  Blurred  ");
			await act(async () => { third.blur(); });
			assert.deepEqual(actions, [{ type: "renameWorkflow", id: "wf-1", name: "Blurred" }]);
		} finally {
			await view.unmount();
		}
	});

	it("dispatches Duplicate, Delete and New from the footer", async () => {
		const actions: WorkflowAction[] = [];
		const state = stateOf([["wf-1", "A", []], ["wf-2", "B", []]], "wf-1");
		const view = await renderSwitcher(state, (action) => { actions.push(action); });
		try {
			const buttons = [...document.querySelectorAll<HTMLElement>("button")];
			const dup = buttons.find((button) => button.textContent === "Duplicate")!;
			const del = buttons.filter((button) => button.textContent === "Delete");
			assert.equal(del.length, 2);
			assert.ok(del.every((button) => !button.hasAttribute("disabled")),
				"both workflows are deletable while more than one remains");
			act(() => { dup.click(); });
			act(() => { del[0]!.click(); });
			act(() => { document.querySelector<HTMLElement>('[data-testid="workflow-new-card"]')!.click(); });
			assert.deepEqual(actions, [
				{ type: "duplicateWorkflow", id: "wf-1" },
				{ type: "deleteWorkflow", id: "wf-1" },
				{ type: "createWorkflow" },
			]);
		} finally {
			await view.unmount();
		}
	});

	it("only disables Delete when one workflow remains, not for the last card in the list", async () => {
		const actions: WorkflowAction[] = [];
		const three = stateOf([["wf-1", "A", []], ["wf-2", "B", []], ["wf-3", "C", []]], "wf-1");
		const view = await renderSwitcher(three, (action) => { actions.push(action); });
		try {
			const del = [...document.querySelectorAll<HTMLElement>("button")]
				.filter((button) => button.textContent === "Delete");
			assert.equal(del.length, 3);
			assert.ok(del.every((button) => !button.hasAttribute("disabled")),
				"the third/last card is deletable while three workflows remain");
			act(() => { del[2]!.click(); });
			assert.deepEqual(actions, [{ type: "deleteWorkflow", id: "wf-3" }]);
		} finally {
			await view.unmount();
		}

		const one = stateOf([["wf-1", "Only", []]], "wf-1");
		const single = await renderSwitcher(one);
		try {
			const del = [...document.querySelectorAll<HTMLElement>("button")]
				.find((button) => button.textContent === "Delete")!;
			assert.equal(del.hasAttribute("disabled"), true, "the last remaining workflow cannot be deleted");
		} finally {
			await single.unmount();
		}
	});

	it("dragging a tile band onto another card dispatches moveTileToWorkflow", async () => {
		const actions: WorkflowAction[] = [];
		const state = stateOf([["wf-1", "A", ["a"]], ["wf-2", "B", []]], "wf-1");
		const view = await renderSwitcher(state, (action) => { actions.push(action); });
		try {
			const band = document.querySelector<HTMLElement>('[data-tile-id="a"]') ?? document.querySelector<HTMLElement>('[data-testid="workflow-tile-band"]')!;
			const target = [...document.querySelectorAll<HTMLElement>('[data-testid="workflow-card"]')]
				.find((card) => card.getAttribute("data-workflow-card-id") === "wf-2")!;
			// A DOM shim: elementFromPoint resolves to the card under the pointer.
			(dom.document as unknown as Record<string, unknown>).elementFromPoint = () => target;
			act(() => { band.dispatchEvent(pointer("pointerdown", 100, 100)); });
			act(() => { band.dispatchEvent(pointer("pointermove", 140, 100)); });
			assert.ok(document.querySelector('[class*="overviewGhost"]'), "the drag ghost appears after 5px");
			act(() => { band.dispatchEvent(pointer("pointerup", 200, 120)); });
			assert.deepEqual(actions, [{
				type: "moveTileToWorkflow", tileId: "a", fromWorkflowId: "wf-1", toWorkflowId: "wf-2",
			}]);
		} finally {
			await view.unmount();
		}
	});

	it("a drop on empty space moves nothing and does not swallow the next click", async () => {
		const actions: WorkflowAction[] = [];
		const state = stateOf([["wf-1", "A", ["a"]], ["wf-2", "B", []]], "wf-1");
		const view = await renderSwitcher(state, (action) => { actions.push(action); });
		try {
			const band = document.querySelector<HTMLElement>('[data-testid="workflow-tile-band"]')!;
			const other = [...document.querySelectorAll<HTMLElement>('[data-testid="workflow-card"]')]
				.find((card) => card.getAttribute("data-workflow-card-id") === "wf-2")!;
			// A stale hover must not turn a drop on the scrim into a move.
			act(() => { other.dispatchEvent(pointer("pointerover", 50, 50)); });
			const scrim = document.querySelector<HTMLElement>('[data-testid="workflow-switcher"]')!;
			(dom.document as unknown as Record<string, unknown>).elementFromPoint = () => scrim;
			act(() => { band.dispatchEvent(pointer("pointerdown", 100, 100)); });
			act(() => { band.dispatchEvent(pointer("pointermove", 140, 100)); });
			act(() => { band.dispatchEvent(pointer("pointerup", 200, 120)); });
			assert.deepEqual(actions, [], "releasing over empty space is a no-op");

			// The one-shot click suppression is released at gesture end even
			// though no card click ever arrived for the cancelled drag.
			// The one-shot flag is released by a 0ms timer; wait on the same
			// clock (setImmediate can run before that timer in a quiet loop).
			await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
			act(() => { other.click(); });
			assert.deepEqual(actions, [{ type: "selectWorkflow", id: "wf-2" }]);
		} finally {
			await view.unmount();
		}
	});

	it("fits thumbnail bands inside the rendered thumbnail content box", () => {
		const bands = workflowThumbnailBands(gridWith(["a"]));
		assert.equal(bands.length, 1);
		const band = bands[0]!;
		assert.ok(band.left + band.width <= 262, `band fits in 262px: ${JSON.stringify(band)}`);
	});
});
