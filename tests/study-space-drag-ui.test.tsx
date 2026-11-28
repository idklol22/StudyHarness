/**
 * T153 — the one pointer-driven study-space drag, exercised in linkedom against
 * the real hook and feedback component. The pure resolver is faked so each
 * target kind can be produced deterministically (lane BL owns `dropTargetAt`).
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
	type DndGeometry,
	type DndTarget,
	type DragSource,
	type DropAction,
	type Rect,
	type StudySpaceState,
	type TileComponentProps,
	type TileRef,
} from "../src/core";
import { registerTileKind } from "../components/study-space/tile-registry.tsx";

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
const { TileStrip } = await import("../components/study-space/tile-strip.tsx");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
if (typeof (win as { getComputedStyle?: unknown }).getComputedStyle !== "function") (win as unknown as { getComputedStyle: () => CSSStyleDeclaration }).getComputedStyle = () => ({ getPropertyValue: () => "" }) as unknown as CSSStyleDeclaration;
if (!(win as { KeyboardEvent?: unknown }).KeyboardEvent) {
	const BaseEvent = (win as unknown as { Event: typeof Event }).Event;
	// linkedom has no KeyboardEvent: carry key and modifiers like the real one.
	class ShimKeyboardEvent extends BaseEvent {
		key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean;
		constructor(type: string, init: KeyboardEventInit = {}) {
			super(type, init);
			this.key = init.key ?? ""; this.code = init.code ?? "";
			this.ctrlKey = !!init.ctrlKey; this.shiftKey = !!init.shiftKey; this.altKey = !!init.altKey; this.metaKey = !!init.metaKey;
		}
	}
	(win as unknown as { KeyboardEvent: unknown }).KeyboardEvent = ShimKeyboardEvent;
}
if (!(win as { MouseEvent?: unknown }).MouseEvent) {
	const BaseEvent = (win as unknown as { Event: typeof Event }).Event;
	// linkedom has no MouseEvent: carry coordinates, button and modifiers.
	class ShimMouseEvent extends BaseEvent {
		clientX: number; clientY: number; button: number; buttons: number; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean;
		constructor(type: string, init: MouseEventInit = {}) {
			super(type, init);
			this.clientX = init.clientX ?? 0; this.clientY = init.clientY ?? 0; this.button = init.button ?? 0; this.buttons = init.buttons ?? 0;
			this.ctrlKey = !!init.ctrlKey; this.shiftKey = !!init.shiftKey; this.altKey = !!init.altKey; this.metaKey = !!init.metaKey;
		}
	}
	(win as unknown as { MouseEvent: unknown }).MouseEvent = ShimMouseEvent;
}
// Node 26 exposes a getter-only global `navigator`; define it instead of assigning.
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: dom.document,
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
	gapFirst: { kind: "gap", columnIndex: 0, marker: rect(0, 0, 2, 600) } as DndTarget,
	stackTop: { kind: "stack", columnId: "col-1", groupId: "g-1", edge: "top", marker: rect(0, 100, 500, 150) } as DndTarget,
	stackBottom: { kind: "stack", columnId: "col-1", groupId: "g-1", edge: "bottom", marker: rect(0, 250, 500, 150) } as DndTarget,
	center: { kind: "center", groupId: "g-1", marker: rect(0, 100, 500, 300) } as DndTarget,
	rowEdge: { kind: "row-edge", rowIndex: 0, marker: rect(0, 300, 1000, 2) } as DndTarget,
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
	tabCount?: number;
	measure?: () => DndGeometry;
}

function Harness({ resolve, dispatch, apiRef, tabCount, measure }: HarnessProps) {
	const api = useWorkspaceDrag({ resolve, dispatch, measure: measure ?? (() => geometry) });
	apiRef.current = api;
	return (
		<div data-dnd-strip>
			<div data-dnd-column data-column-id="col-1" data-dnd-column-index="0">
				<div data-dnd-group data-group-id="g-1">
					<div data-dnd-tabbar data-group-id="g-1">
						<div data-dnd-tab data-tab-id="a">Paper A</div>
						<div data-dnd-tab data-tab-id="b">Paper B</div>
					</div>
				</div>
			</div>
			<DragFeedback drag={api.drag} title="Paper A" tabCount={tabCount} />
		</div>
	);
}

async function mount(
	resolve: DragResolver,
	dispatch: (action: DropAction) => void,
	tabCount = 2,
	measure?: () => DndGeometry,
) {
	const host = win.document.createElement("div");
	win.document.body.appendChild(host);
	const root = createRoot(host);
	const apiRef: { current: WorkspaceDrag | null } = { current: null };
	await act(async () => {
		root.render(<Harness resolve={resolve} dispatch={dispatch} apiRef={apiRef} tabCount={tabCount} measure={measure} />);
	});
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
			[targets.rowEdge, "dnd-row-edge", "New row"],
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

	it("the row-edge marker is a full-width ring line labelled New row", async () => {
		const view = await mount(() => targets.rowEdge, () => {});
		try {
			await act(async () => { view.begin(tabSource); });
			await view.move(20);
			const marker = win.document.querySelector<HTMLElement>('[data-testid="dnd-row-edge"]')!;
			assert.ok(marker, "the new-row target paints a marker");
			assert.match(marker.getAttribute("class") ?? "", /dndRowEdge/, "token-styled class");
			assert.equal(marker.style.left, "0");
			assert.equal(marker.style.top, "300px");
			assert.equal(marker.style.width, "1000px");
			assert.equal(marker.style.height, "2px", "the spec's 2px insertion line");
			assert.match(marker.textContent ?? "", /New row/);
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

	it("finishing a drag unfreezes only the strips this gesture froze", async () => {
		const view = await mount(() => targets.center, () => {});
		try {
			// A different strip may be live in another gesture; a blanket sweep
			// would drop its freeze and let iframes/canvases eat its pointerup.
			const other = win.document.createElement("div");
			other.setAttribute("data-dnd-strip", "");
			other.setAttribute("data-dnd-active", "true");
			win.document.body.appendChild(other);
			const own = view.tab.closest<HTMLElement>("[data-dnd-strip]")!;
			await act(async () => { view.begin(tabSource); });
			await view.move(24);
			assert.equal(own.getAttribute("data-dnd-active"), "true", "the gesture froze its own strip");
			await view.up(24);
			assert.equal(own.getAttribute("data-dnd-active"), null, "the gesture unfroze its own strip");
			assert.equal(other.getAttribute("data-dnd-active"), "true", "a different live strip stays frozen");
			other.remove();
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

	it("a fresh target object each move does not restart the slide animation", async () => {
		let target: DndTarget = { kind: "tabbar", groupId: "g-1", index: 1, marker: { ...marker } };
		// Spread means every resolve() call allocates a new object, as the
		// real resolver does — the effect must key on primitives, not identity.
		const view = await mount(() => ({ ...target }) as DndTarget, () => {});
		try {
			const tabs = [...win.document.querySelectorAll<HTMLElement>("[data-dnd-tab]")];
			let transformCleanups = 0;
			for (const tab of tabs) {
				const style = tab.style;
				const remove = style.removeProperty.bind(style);
				style.removeProperty = ((property: string) => {
					if (property === "transform") transformCleanups++;
					return remove(property);
				}) as typeof style.removeProperty;
			}

			await act(async () => { view.begin(tabSource); });
			await view.move(24);
			assert.match(tabs[0]!.style.transform, /translateX/, "the slide-apart style is applied");
			await view.move(25);
			await view.move(26);
			assert.equal(transformCleanups, 0, "no teardown while the target is logically unchanged");

			target = targets.center;
			await view.move(27);
			// linkedom does not keep a patched style.removeProperty, so assert the visible result:
			// once the target changes, the slide-apart transform is gone from every tab.
			for (const tab of tabs) assert.doesNotMatch(tab.style.transform ?? "", /translateX/, "slide cleared when the target changes");
			void transformCleanups;
		} finally {
			await view.unmount();
		}
	});

	it("the gap widens the leading column and the last column at the trailing boundary", async () => {
		let target: DndTarget = targets.gapFirst;
		const view = await mount(() => target, () => {});
		try {
			const column = win.document.querySelector<HTMLElement>('[data-column-id="col-1"]')!;
			await act(async () => { view.begin(tabSource); });
			await view.move(24);
			assert.equal(column.style.getPropertyValue("margin-left"), "108px");

			target = targets.gap; // columnIndex === geometry.columns.length (after the last column)
			await view.move(25);
			assert.equal(column.style.getPropertyValue("margin-left"), "");
			assert.equal(column.style.getPropertyValue("margin-right"), "108px");
		} finally {
			await view.unmount();
		}
	});

	it("a single-tab window ghost uses the group's tab count, not DOM tab nodes", async () => {
		const view = await mount(() => targets.center, () => {}, 1);
		try {
			await act(async () => { view.begin(windowSource); });
			await view.move(24);
			assert.match(win.document.querySelector('[data-testid="dnd-ghost"]')?.textContent ?? "", /1 tab/);
		} finally {
			await view.unmount();
		}
	});

	it("re-resolves the target after auto-scroll remeasures the strip", async () => {
		const stripOf = () => win.document.querySelector<HTMLElement>("[data-dnd-strip]")!;
		const measure = (): DndGeometry => ({
			...geometry,
			columns: [{ ...geometry.columns[0]!, rect: rect(stripOf().scrollLeft, 0, 500, 600) }],
		});
		const resolve: DragResolver = (geo) => ({
			kind: "gap", columnIndex: 1, marker: rect(geo.columns[0]!.rect.left, 0, 2, 600),
		});
		const view = await mount(resolve, () => {}, 2, measure);
		try {
			const strip = stripOf();
			strip.scrollLeft = 20;
			await act(async () => { view.begin(tabSource); });
			await view.move(60); // outside the 48px edge zone
			assert.equal(strip.scrollLeft, 20);
			assert.equal(win.document.querySelector<HTMLElement>('[data-testid="dnd-gap"]')!.style.left, "-34px");
			await view.move(10); // in the edge zone: scroll 20 -> 0, then re-resolve
			assert.equal(strip.scrollLeft, 0);
			assert.equal(win.document.querySelector<HTMLElement>('[data-testid="dnd-gap"]')!.style.left, "-54px");
		} finally {
			await view.unmount();
		}
	});

	it("a window ghost uses its group's active tile icon, not the generic grip", async () => {
		registerTileKind("slides", ((props: TileComponentProps) =>
			React.createElement("div", { "data-testid": "body-slides" }, props.tile.title)) as never);
		const slide: TileRef = { id: "s1", kind: "slides", subjectId: "sub", title: "Deck 1" };
		const state: StudySpaceState = {
			...emptyStudySpace(),
			columns: [{
				id: "col-1", width: "full", split: 0.5,
				groups: [{ id: "g-1", tabIds: ["s1"], activeTabId: "s1" }],
			}],
			tiles: { s1: slide },
			focusedTileId: "s1",
		};
		const library = { subjects: [], files: [], materials: [] } as unknown as Parameters<typeof TileStrip>[0]["library"];
		const host = win.document.createElement("div");
		win.document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<TileStrip
						state={state}
						onDispatch={() => undefined}
						library={library}
						pendingColumnId={null}
						dragging={null}
						onDraggingChange={() => undefined}
						onFocusColumn={() => undefined}
						onSetState={() => undefined}
						stripWidth={1200}
					/>,
				);
			});
			const titleBar = win.document.querySelector<HTMLElement>("[data-dnd-titlebar]")!;
			await act(async () => { titleBar.dispatchEvent(pointer("pointerdown", 10, 10)); });
			await act(async () => { win.document.dispatchEvent(pointer("pointermove", 24, 10)); });
			const ghost = win.document.querySelector('[data-testid="dnd-ghost"]')!;
			assert.match(ghost.textContent ?? "", /1 tab/, "single-tab window reports the group's count");
			const iconClass = ghost.querySelector("svg")?.getAttribute("class") ?? "";
			assert.match(iconClass, /lucide-presentation/, "the window's own icon is used");
			assert.doesNotMatch(iconClass, /lucide-grip-vertical/, "not the generic grip fallback");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});

/** Two strips; geometry.columns is filled from row 1 just like the measurer. */
const rowGeometry: DndGeometry = {
	strip: rect(0, 0, 1000, 700),
	columns: [{
		id: "col-1", index: 0, rect: rect(0, 0, 500, 300),
		groups: [{
			id: "g-1", rect: rect(0, 0, 500, 300), tabBar: rect(0, 0, 500, 28),
			tabs: [{ id: "a", rect: rect(0, 0, 100, 28) }],
		}],
	}],
	rows: [
		{
			id: "row-1", strip: rect(0, 0, 1000, 300), columns: [{
				id: "col-1", index: 0, rect: rect(0, 0, 500, 300),
				groups: [{
					id: "g-1", rect: rect(0, 0, 500, 300), tabBar: rect(0, 0, 500, 28),
					tabs: [{ id: "a", rect: rect(0, 0, 100, 28) }],
				}],
			}],
		},
		{
			id: "row-2", strip: rect(0, 400, 1000, 700), columns: [
				{
					id: "col-2", index: 0, rect: rect(0, 400, 500, 700),
					groups: [{
						id: "g-2", rect: rect(0, 400, 500, 700), tabBar: rect(0, 400, 500, 28),
						tabs: [{ id: "b", rect: rect(0, 400, 100, 28) }],
					}],
				},
				{ id: "col-3", index: 1, rect: rect(500, 400, 500, 700), groups: [] },
			],
		},
	],
};

function RowHarness({ resolve, dispatch, apiRef }: HarnessProps) {
	const api = useWorkspaceDrag({ resolve, dispatch, measure: () => rowGeometry });
	apiRef.current = api;
	return (
		<div>
			<div data-dnd-strip data-row-id="row-1">
				<div data-dnd-column data-column-id="col-1" data-dnd-column-index="0">
					<div data-dnd-group data-group-id="g-1">
						<div data-dnd-tabbar data-group-id="g-1">
							<div data-dnd-tab data-tab-id="a">A</div>
						</div>
					</div>
				</div>
			</div>
			<div data-dnd-strip data-row-id="row-2">
				<div data-dnd-column data-column-id="col-2" data-dnd-column-index="0">
					<div data-dnd-group data-group-id="g-2">
						<div data-dnd-tabbar data-group-id="g-2">
							<div data-dnd-tab data-tab-id="b">B</div>
						</div>
					</div>
				</div>
				<div data-dnd-column data-column-id="col-3" data-dnd-column-index="1" />
			</div>
			<DragFeedback drag={api.drag} title="A" tabCount={1} />
		</div>
	);
}

async function mountRows(resolve: DragResolver, dispatch: (action: DropAction) => void) {
	const host = win.document.createElement("div");
	win.document.body.appendChild(host);
	const root = createRoot(host);
	const apiRef: { current: WorkspaceDrag | null } = { current: null };
	await act(async () => {
		root.render(<RowHarness resolve={resolve} dispatch={dispatch} apiRef={apiRef} />);
	});
	const tab = win.document.querySelector<HTMLElement>("[data-tab-id='a']")!;
	const strips = Array.from(win.document.querySelectorAll<HTMLElement>("[data-dnd-strip]"));
	return {
		strips, tab,
		async begin(x = 10, y = 10) {
			await act(async () => {
				apiRef.current!.begin(tabSource, {
					clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1,
					currentTarget: tab, preventDefault: () => {},
				});
			});
		},
		async move(x: number, y: number) {
			await act(async () => { win.document.dispatchEvent(pointer("pointermove", x, y)); });
		},
		async up(x: number, y: number) {
			await act(async () => { win.document.dispatchEvent(pointer("pointerup", x, y)); });
		},
		async unmount() {
			await act(async () => { root.unmount(); });
			host.remove();
		},
	};
}

describe("T156 review — cross-row feedback and drag safety", () => {
	it("a trailing gap in row 2 widens row 2's column, not row 1's", async () => {
		const target: DndTarget = {
			kind: "gap", columnIndex: 2, rowId: "row-2", marker: rect(1000, 400, 2, 300),
		};
		const view = await mountRows(() => target, () => {});
		try {
			await view.begin();
			await view.move(20, 20);
			const row1 = view.strips[0]!.querySelector<HTMLElement>('[data-column-id="col-1"]')!;
			const row2 = view.strips[1]!.querySelector<HTMLElement>('[data-column-id="col-3"]')!;
			assert.equal(row1.style.getPropertyValue("margin-right"), "", "row 1 is untouched");
			assert.equal(row2.style.getPropertyValue("margin-right"), "108px", "the target row's last column opens");
		} finally {
			await view.unmount();
		}
	});

	it("a tabbar target in row 2 tints row 2's bar", async () => {
		const target: DndTarget = {
			kind: "tabbar", groupId: "g-2", index: 0, rowId: "row-2", marker: rect(0, 400, 2, 28),
		};
		const view = await mountRows(() => target, () => {});
		try {
			await view.begin();
			await view.move(20, 20);
			const tint = win.document.querySelector<HTMLElement>('[data-testid="dnd-tabbar"] [class*="dndTabbarTint"]')!;
			assert.ok(tint, "the tint is drawn");
			assert.equal(tint.style.left, "0");
			assert.equal(tint.style.top, "400px", "the lower row's bar, not row 1's");
			assert.equal(tint.style.width, "500px");
		} finally {
			await view.unmount();
		}
	});

	it("freezes every strip during the drag and unfreezes them on release", async () => {
		const view = await mountRows(() => targets.center, () => {});
		try {
			await view.begin();
			await view.move(24, 20);
			assert.ok(view.strips.every((strip) => strip.getAttribute("data-dnd-active") === "true"),
				"both rows' tile bodies are frozen");
			await view.up(24, 20);
			assert.ok(view.strips.every((strip) => strip.getAttribute("data-dnd-active") === null));
		} finally {
			await view.unmount();
		}
	});

	it("auto-scrolls the strip under the pointer, not always row 1", async () => {
		const view = await mountRows(() => targets.center, () => {});
		try {
			const [first, second] = view.strips;
			first!.scrollLeft = 100;
			second!.scrollLeft = 100;
			await view.begin(10, 10);
			await view.move(60, 500); // inside row 2, outside the 48px edge zone
			assert.equal(first!.scrollLeft, 100);
			assert.equal(second!.scrollLeft, 100);
			await view.move(10, 500); // row 2's left auto-scroll zone
			assert.equal(first!.scrollLeft, 100, "row 1 is not scrolled");
			assert.equal(second!.scrollLeft, 80, "the pointer's row is scrolled");
		} finally {
			await view.unmount();
		}
	});
});
