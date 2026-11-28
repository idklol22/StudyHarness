/**
 * T153 — the one pointer-driven study-space drag, exercised in jsdom against
 * the real hook and feedback component. The pure resolver is faked so each
 * target kind can be produced deterministically (lane BL owns `dropTargetAt`).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import type { DndGeometry, DndTarget, DragSource, DropAction, Rect } from "../src/core";

// CSS modules are class-name only in these tests; keep the real imports intact.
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

import type { DragResolver, WorkspaceDrag } from "../components/study-space/use-workspace-drag.tsx";

const { DragFeedback } = await import("../components/study-space/drag-feedback.tsx");
const { useWorkspaceDrag } = await import("../components/study-space/use-workspace-drag.tsx");

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
const win = dom.window;
// Node 26 exposes a getter-only global `navigator`; define it instead of assigning.
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: win.document,
	Element: win.Element,
	HTMLElement: win.HTMLElement,
	Node: win.Node,
	Event: win.Event,
	KeyboardEvent: win.KeyboardEvent,
	CustomEvent: win.CustomEvent,
	getComputedStyle: win.getComputedStyle.bind(win),
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	IS_REACT_ACT_ENVIRONMENT: true,
});
win.matchMedia = ((query: string) => ({
	matches: false,
	media: query,
	onchange: null,
	addListener: () => {},
	removeListener: () => {},
	addEventListener: () => {},
	removeEventListener: () => {},
	dispatchEvent: () => false,
})) as unknown as typeof win.matchMedia;

const rect = (left: number, top: number, width: number, height: number): Rect => ({
	left, top, right: left + width, bottom: top + height, width, height,
});

const geometry: DndGeometry = {
	strip: rect(0, 0, 1000, 600),
	columns: [{
		id: "col-1", index: 0, rect: rect(0, 0, 500, 600),
		groups: [{
			id: "g-1", rect: rect(0, 0, 500, 300), tabBar: rect(0, 0, 500, 28),
			tabs: [{ id: "a", rect: rect(0, 0, 120, 28) }, { id: "b", rect: rect(120, 0, 120, 28) }],
		}],
	}],
};

const marker = rect(120, 0, 2, 28);
const targets = {
	none: { kind: "none" } as DndTarget,
	tabbar: { kind: "tabbar", groupId: "g-1", index: 1, marker } as DndTarget,
	gap: { kind: "gap", columnIndex: 1, marker: rect(500, 0, 2, 600) } as DndTarget,
	stackTop: { kind: "stack", columnId: "col-1", groupId: "g-1", edge: "top", marker: rect(0, 100, 500, 150) } as DndTarget,
	stackBottom: { kind: "stack", columnId: "col-1", groupId: "g-1", edge: "bottom", marker: rect(0, 250, 500, 150) } as DndTarget,
	center: { kind: "center", groupId: "g-1", marker: rect(0, 100, 500, 300) } as DndTarget,
};

const tabSource: DragSource = { kind: "tab", tabId: "a", fromGroupId: "g-1" };
const windowSource: DragSource = { kind: "window", groupId: "g-1" };

function pointer(type: string, x: number, y: number, extra: { pointerId?: number; buttons?: number; key?: string } = {}): Event {
	const event = new win.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		clientX: { value: x },
		clientY: { value: y },
		pointerId: { value: extra.pointerId ?? 1 },
		button: { value: 0 },
		buttons: { value: extra.buttons ?? 1 },
		key: { value: extra.key ?? "" },
	});
	return event;
}

interface HarnessProps {
	resolve: DragResolver;
	dispatch: (action: DropAction) => void;
	apiRef: { current: WorkspaceDrag | null };
}

function Harness({ resolve, dispatch, apiRef }: HarnessProps) {
	const api = useWorkspaceDrag({ resolve, dispatch, measure: () => geometry });
	apiRef.current = api;
	return (
		<div data-dnd-strip>
			<div data-dnd-tab data-tab-id="a">Paper A</div>
			<DragFeedback drag={api.drag} title="Paper A" />
		</div>
	);
}

async function mount(resolve: DragResolver, dispatch: (action: DropAction) => void) {
	const host = win.document.createElement("div");
	win.document.body.appendChild(host);
	const root = createRoot(host);
	const apiRef: { current: WorkspaceDrag | null } = { current: null };
	await act(async () => { root.render(<Harness resolve={resolve} dispatch={dispatch} apiRef={apiRef} />); });
	const tab = win.document.querySelector<HTMLElement>("[data-tab-id='a']")!;
	const begin = (source: DragSource, x = 10, y = 10) => {
		apiRef.current!.begin(source, {
			clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1,
			currentTarget: tab, preventDefault: () => {},
		});
	};
	return {
		apiRef, tab,
		begin,
		async move(x: number, y = 10) { await act(async () => { win.document.dispatchEvent(pointer("pointermove", x, y)); }); },
		async up(x: number, y = 10) { await act(async () => { win.document.dispatchEvent(pointer("pointerup", x, y)); }); },
		async escape() {
			await act(async () => { win.document.dispatchEvent(pointer("keydown", 0, 0, { key: "Escape" })); });
		},
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

describe("T153 — pointer drag start, feedback and commit", () => {
	it("a drag starts only after 4px of travel", async () => {
		let target: DndTarget = targets.tabbar;
		const view = await mount(() => target, () => {});
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(13); // 3px
			assert.equal(win.document.querySelector('[data-testid="dnd-ghost"]'), null);
			await view.move(14); // 4px
			assert.ok(win.document.querySelector('[data-testid="dnd-ghost"]'));
		} finally {
			await view.unmount();
		}
	});

	it("each target kind paints its feedback element and label", async () => {
		let target: DndTarget = targets.none;
		const view = await mount(() => target, () => {});
		const cases: Array<[DndTarget, string, string]> = [
			[targets.tabbar, "dnd-tabbar", ""],
			[targets.gap, "dnd-gap", "New column"],
			[targets.stackTop, "dnd-stack", "Stack above"],
			[targets.stackBottom, "dnd-stack", "Stack below"],
			[targets.center, "dnd-center", "Add as tab"],
		];
		try {
			await act(async () => { view.begin(tabSource); });
			for (const [index, [next, testId, label]] of cases.entries()) {
				target = next;
				await view.move(20 + index);
				const element = win.document.querySelector(`[data-testid="${testId}"]`);
				assert.ok(element, `${testId} is rendered for ${next.kind}`);
				if (label) assert.match(element!.textContent ?? "", new RegExp(label));
			}
		} finally {
			await view.unmount();
		}
	});

	it("release dispatches a drop with the source and resolved target", async () => {
		const actions: DropAction[] = [];
		const view = await mount(() => targets.center, (action) => actions.push(action));
		try {
			await act(async () => { view.begin(windowSource, 100, 100); });
			await view.move(140, 100);
			await view.up(140, 100);
			assert.deepEqual(actions, [{ type: "drop", source: windowSource, target: targets.center }]);
		} finally {
			await view.unmount();
		}
	});

	it("Escape and a release on none cancel without dispatching", async () => {
		const actions: DropAction[] = [];
		let target: DndTarget = targets.gap;
		const view = await mount(() => target, (action) => actions.push(action));
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(40);
			await view.escape();
			await view.up(40);
			assert.deepEqual(actions, [], "Escape cancels the armed gesture");

			await act(async () => { view.begin(tabSource); });
			target = targets.none;
			await view.move(40);
			await view.up(40);
			assert.deepEqual(actions, [], "a drop on none cancels");
		} finally {
			await view.unmount();
		}
	});

	it("the source tab dims while dragging and recovers afterwards", async () => {
		const view = await mount(() => targets.tabbar, () => {});
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(24);
			assert.equal(view.tab.style.opacity, "0.4");
			assert.equal(view.tab.getAttribute("data-drag-source"), "tab");
			assert.equal(win.document.querySelector("[data-dnd-strip]")?.getAttribute("data-dnd-active"), "true");
			await view.up(24);
			assert.equal(view.tab.style.opacity, "");
			assert.equal(view.tab.getAttribute("data-drag-source"), null);
		} finally {
			await view.unmount();
		}
	});

	it("the ghost shows a tab's title and a window's tab count", async () => {
		const view = await mount(() => targets.center, () => {});
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(24);
			const ghost = win.document.querySelector('[data-testid="dnd-ghost"]');
			assert.match(ghost?.textContent ?? "", /Paper A/);

			await view.up(24);
			await act(async () => { view.begin(windowSource); });
			await view.move(24);
			assert.match(win.document.querySelector('[data-testid="dnd-ghost"]')?.textContent ?? "", /2 tabs/);
		} finally {
			await view.unmount();
		}
	});

	it("auto-scrolls the strip when the pointer nears an edge and remeasures", async () => {
		const view = await mount(() => targets.center, () => {});
		const strip = win.document.querySelector<HTMLElement>("[data-dnd-strip]")!;
		strip.scrollLeft = 100;
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(60); // cross the 4px threshold outside the edge zone
			assert.equal(strip.scrollLeft, 100);
			await view.move(10); // hover the left auto-scroll edge
			assert.equal(strip.scrollLeft, 80);
			assert.equal(view.apiRef.current!.drag.geometry, geometry);
		} finally {
			await view.unmount();
		}
	});
});
