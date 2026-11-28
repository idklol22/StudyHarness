/**
 * FIX C — fullscreen must exit from a text tile and show only the focused
 * window. Never jsdom (repo UI-test convention); linkedom render only.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	emptyStudySpace,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
	type WorkflowAction,
	type WorkflowState,
} from "../src/core";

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

const { StudySpaceView, handleWorkflowKeyDown } = await import("../components/study-space/study-space.tsx");

const dom = parseHTML("<!doctype html><html><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: win.Element,
	HTMLElement: win.HTMLElement,
	Node: win.Node,
	Event: win.Event,
	getComputedStyle: () => ({ getPropertyValue: () => "", paddingLeft: "", paddingRight: "" }),
	IS_REACT_ACT_ENVIRONMENT: true,
});

const tile = (id: string): TileRef => ({ id, kind: "note", subjectId: "s1", title: `Tile ${id}` });
const grid: StudySpaceState = {
	...emptyStudySpace(),
	columns: [{
		id: "col-1", width: "full", split: 0.5,
		groups: [{ id: "g-a", tabIds: ["a", "b"], activeTabId: "a" }],
	}],
	tiles: { a: tile("a"), b: tile("b") },
	focusedTileId: "b",
	fullscreenTileId: "b",
};
const root: WorkflowState = {
	workflows: [{ id: "wf-1", name: "Workflow 1", grid }],
	activeWorkflowId: "wf-1",
	zoom: "grid",
};

function keyEvent(target: EventTarget | null) {
	let prevented = false;
	return {
		key: "Escape",
		target,
		ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
		preventDefault() { prevented = true; },
		stopPropagation() {},
		get defaultPrevented() { return prevented; },
	} as unknown as KeyboardEvent;
}

describe("FIX C — fullscreen", () => {
	it("v2 Esc exits fullscreen even while a textarea owns focus", () => {
		const actions: WorkflowAction[] = [];
		const event = keyEvent({ tagName: "TEXTAREA" } as unknown as EventTarget);
		handleWorkflowKeyDown(event, root, (action) => actions.push(action));
		assert.deepEqual(actions, [{ type: "grid", action: { type: "setFullscreen", id: null } }]);
		assert.equal(event.defaultPrevented, true);
	});

	it("v2 typing guard still swallows other Escape keys", () => {
		const actions: WorkflowAction[] = [];
		const event = keyEvent({ tagName: "TEXTAREA" } as unknown as EventTarget);
		handleWorkflowKeyDown(event, { ...root, workflows: [{ ...root.workflows[0]!, grid: { ...grid, fullscreenTileId: null } }] },
			(action) => actions.push(action));
		assert.deepEqual(actions, []);
		assert.equal(event.defaultPrevented, false);
	});

	it("renders only the focused window; its sibling tabs stay in the source layout", async () => {
		const actions: StudySpaceAction[] = [];
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const reactRoot = createRoot(host);
		const filesPanel = {
			width: 280, collapsed: false, query: "", loading: false, narrow: false,
			onQueryChange: () => undefined, onToggleCollapsed: () => undefined, onResize: () => undefined,
			onResetWidth: () => undefined, onClose: () => undefined, onNewNote: () => undefined,
		};
		await act(async () => {
			reactRoot.render(<StudySpaceView library={{ subjects: [], files: [], materials: [] } as never}
				state={root} filesPanel={filesPanel} dragging={null} pendingColumnId={null}
				onOpenFile={() => undefined} onNewNote={() => undefined} onOpenChat={() => undefined}
				onFocusColumn={() => undefined} onSetState={() => undefined} onOpenTile={() => undefined}
				onDispatch={(action) => actions.push(action)} onDraggingChange={() => undefined} />);
		});
		try {
			const groups = Array.from(dom.document.querySelectorAll<HTMLElement>("[data-dnd-group]"));
			assert.equal(groups.length, 1, "only one window renders in fullscreen");
			assert.equal(groups[0]!.getAttribute("data-group-id"), "g-a");
			assert.equal(groups[0]!.querySelectorAll<HTMLElement>('[role="tab"]').length, 0,
				"the sibling tab has no tab bar to click");
			assert.equal(grid.columns[0]!.groups[0]!.tabIds.length, 2,
				"the untouched layout still owns both tabs");
			const exit = dom.document.querySelector<HTMLElement>('[data-testid="exit-fullscreen"]')!;
			act(() => { exit.click(); });
			assert.deepEqual(actions, [{ type: "setFullscreen", id: null }]);
		} finally {
			await act(async () => { reactRoot.unmount(); });
			host.remove();
		}
	});
});
