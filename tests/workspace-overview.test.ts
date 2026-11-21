import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";
import {
	assertWorkspaceInvariant, duplicateWorkspaceIds, isDoubleTap, overviewDropAction,
	workspaceReducer, type Frame, type OverviewDropTarget,
	type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { actionForBinding, eventBinding, KEYBOARD_ACTIONS, workspaceFocusOrder } from "../src/core/keyboard.ts";
import { CHEAT_SHEET_SCOPES } from "../components/keyboard-shortcuts.tsx";
import { SCOPES } from "../components/settings/keyboard-section.tsx";
import { mountWheelWorkspace, type WheelFixture } from "./helpers/wheel-workspace-fixture.tsx";

const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const col = (id: string, slots: string[][], width = 480): WorkspaceColumn => ({
	id, width, slots, windows: slots.map((slot) => slot[0]!),
});
const lay = (
	columns: WorkspaceColumn[],
	floating: Record<string, Frame> = {},
	focusedId: string | null = null,
	activeTab?: Record<string, string>,
): WorkspaceLayout => ({
	columns, floating, focusedId, collapsed: {}, ...(activeTab ? { activeTab } : {}),
});
const safe = (layout: WorkspaceLayout): void => {
	assert.deepEqual(duplicateWorkspaceIds(layout), []);
	assert.doesNotThrow(() => assertWorkspaceInvariant(layout));
};

const cardRect = { left: 100, top: 50, width: 180, height: 104 };
const dropPoint = { clientX: 300, clientY: 250 };

describe("isDoubleTap — pure 400 ms gate", () => {
	it("399 ms is inside, 400 and 401 ms are not", () => {
		assert.equal(isDoubleTap(null, 1000), false, "no first press");
		assert.equal(isDoubleTap(1000, 1399), true);
		assert.equal(isDoubleTap(1000, 1400), false);
		assert.equal(isDoubleTap(1000, 1401), false);
	});

	it("a reset (null last press) never doubles, even immediately", () => {
		assert.equal(isDoubleTap(null, 1000), false);
		assert.equal(isDoubleTap(null, 1000, 400), false);
		assert.equal(isDoubleTap(1000, 999), false, "a backwards clock is not a double");
		assert.equal(isDoubleTap(1000, 1500, 600), true, "custom window");
		assert.equal(isDoubleTap(1000, 1600, 600), false);
	});
});

describe("overviewDropAction — pure 01/06 action resolution", () => {
	it("a card drop stacks, and a self-drop is null", () => {
		assert.deepEqual(
			overviewDropAction("chat:a", dropPoint, cardRect, { kind: "card", id: "chat:b" }),
			{ type: "stack", id: "chat:a", ontoId: "chat:b" },
		);
		assert.equal(overviewDropAction("chat:a", dropPoint, cardRect, { kind: "card", id: "chat:a" }), null);
	});

	it("an edge drop docks with that edge", () => {
		for (const edge of ["left", "right", "top", "bottom"] as const) {
			assert.deepEqual(
				overviewDropAction("chat:a", dropPoint, cardRect, { kind: "edge", edge }),
				{ type: "dock", id: "chat:a", edge },
			);
		}
	});

	it("empty space floats with the card centre under the pointer", () => {
		assert.deepEqual(overviewDropAction("chat:a", dropPoint, cardRect), {
			type: "undock", id: "chat:a",
			frame: { x: 210, y: 198, width: 180, height: 104 },
		});
	});

	it("a same-column drop moves the underlying row", () => {
		assert.deepEqual(
			overviewDropAction("chat:a", dropPoint, cardRect,
				{ kind: "card", id: "chat:b", move: { columnId: "a", index: 1 } }),
			{ type: "move", id: "chat:a", columnId: "a", index: 1 },
		);
	});
});

describe("the overview chord — one registry row on both surfaces", () => {
	it("mod+alt+o maps to a rebindable workspace action", () => {
		const def = KEYBOARD_ACTIONS.find((action) => action.id === "ws-overview")!;
		assert.equal(def.binding, "mod+alt+o");
		assert.equal(def.scope, "workspace");
		assert.equal(def.displayOnly, undefined);
		assert.equal(actionForBinding("mod+alt+o"), "ws-overview");
		const press = (init: Record<string, unknown>): KeyboardEvent => ({
			ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init,
		} as KeyboardEvent);
		assert.equal(eventBinding(press({ key: "o", code: "KeyO", ctrlKey: true, altKey: true })), "mod+alt+o");
		assert.equal(eventBinding(press({ key: "o", code: "KeyO", metaKey: true, altKey: true })), "mod+alt+o");
		assert.ok(CHEAT_SHEET_SCOPES.includes("workspace"));
		assert.ok(SCOPES.some((entry) => entry.scope === "workspace" && entry.label === "Workspace"));
	});
});

describe("overview cards — focus order and the invariant", () => {
	const layout = lay(
		[col("a", [["chat:a", "chat:b"]]), col("b", [["chat:c"]])],
		{ "chat:d": frame(60, 60) },
		"chat:b",
		{ "chat:a": "chat:b" },
	);

	it("card order is workspaceFocusOrder (stacks and floating included)", () => {
		assert.deepEqual(workspaceFocusOrder(layout), ["chat:b", "chat:a", "chat:c", "chat:d"]);
	});

	it("every drop action keeps invariant (01) and never mutates its input", () => {
		const pristine = JSON.stringify(layout);
		const targets: (OverviewDropTarget | null)[] = [
			{ kind: "card", id: "chat:c" },                          // stack into another column
			{ kind: "edge", edge: "right" },                         // dock
			null,                                                    // float
			{ kind: "card", id: "chat:b", move: { columnId: "b", index: 0 } }, // move
		];
		const order = workspaceFocusOrder(layout);
		let current = layout;
		for (let index = 0; index < order.length; index++) {
			const action = overviewDropAction(order[index]!, dropPoint, cardRect, targets[index]!);
			assert.ok(action, `drop ${index} resolves to an action`);
			const before = JSON.stringify(current);
			current = workspaceReducer(current, action!);
			assert.notEqual(JSON.stringify(current), before, `drop ${index} changed the layout`);
			safe(current);
			assert.equal(new Set(workspaceFocusOrder(current)).size, order.length,
				"all four windows still have exactly one placement");
		}
		assert.equal(JSON.stringify(layout), pristine, "no step mutated its input");
	});
});

// ── Mounted behavior ────────────────────────────────────────────────────────
const mountedLayout = lay(
	[col("a", [["chat:a", "chat:b"]]), col("b", [["chat:c"]])],
	{ "chat:d": frame(60, 60, 300, 200) },
	"chat:b",
	{ "chat:a": "chat:b" },
);

const overview = (f: WheelFixture) => f.dom.document.querySelector<HTMLElement>('[data-testid="workspace-overview"]');
const overviewButton = (f: WheelFixture) => f.dom.document.querySelector<HTMLElement>('[data-testid="workspace-overview-button"]')!;
const card = (f: WheelFixture, id: string) =>
	f.dom.document.querySelector<HTMLElement>(`[data-testid="workspace-overview-card"][data-window-id="${id}"]`)!;
const cardIds = (f: WheelFixture) =>
	Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-overview-card"]'))
		.map((element) => element.getAttribute("data-window-id"));

function click(f: WheelFixture, element: Element): void {
	const event = new f.dom.window.Event("click", { bubbles: true, cancelable: true });
	act(() => { element.dispatchEvent(event); });
}

function pointer(f: WheelFixture, element: Element, type: string, at: { x: number; y: number }): void {
	const event = new f.dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, {
		pointerId: 1, button: 0,
		buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
		clientX: at.x, clientY: at.y,
	});
	act(() => { element.dispatchEvent(event); });
}

function escape(f: WheelFixture, target?: Element, claimed = false): Event {
	const event = new f.dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key: "Escape", code: "Escape" });
	// `claimed` models a surfaced layer above the overview taking Esc first.
	if (claimed) event.preventDefault();
	act(() => { (target ?? f.dom.document).dispatchEvent(event); });
	return event;
}

/** Mirror the real KeyboardShortcuts fallback: a window bubble listener that
 *  dispatches lh:kbd-abort-turn only for an unclaimed Escape. The fixture
 *  doesn't mount KeyboardShortcuts, so this is the seam the fix must preserve. */
function installAbortFallback(f: WheelFixture): { count(): number; dispose(): void } {
	let count = 0;
	const onAbort = () => { count++; };
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape" && !event.defaultPrevented)
			window.dispatchEvent(new f.dom.window.CustomEvent("lh:kbd-abort-turn"));
	};
	window.addEventListener("lh:kbd-abort-turn", onAbort);
	window.addEventListener("keydown", onKeyDown);
	return {
		count: () => count,
		dispose() {
			window.removeEventListener("lh:kbd-abort-turn", onAbort);
			window.removeEventListener("keydown", onKeyDown);
		},
	};
}

async function open(f: WheelFixture): Promise<void> {
	assert.ok(overviewButton(f), "the wide-mode header has the overview button");
	click(f, overviewButton(f));
	assert.ok(overview(f), "the button opens the overview");
}

describe("Workspace overview — mounted gestures", () => {
	it("the 24 px button opens a focus-ordered grid and Esc never reaches the abort chain", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			assert.equal(overview(f), null, "closed initially");
			await open(f);
			assert.deepEqual(cardIds(f), workspaceFocusOrder(mountedLayout));
			assert.equal(card(f, "chat:b").className.includes("outline"), true, "the focused card is outlined");
			const kind = card(f, "chat:b").querySelector("span")!.textContent;
			assert.equal(kind, "chat", "the kind badge is static text");

			let aborts = 0;
			const onAbort = () => { aborts++; };
			window.addEventListener("lh:kbd-abort-turn", onAbort);
			const event = escape(f);
			assert.equal(event.defaultPrevented, true, "Esc is claimed");
			assert.equal(aborts, 0, "the global abort fallback never fires");
			assert.equal(overview(f), null, "Esc exits");
			window.removeEventListener("lh:kbd-abort-turn", onAbort);
		} finally { await f.dispose(); }
	});

	it("with the overview closed, Escape still reaches the global abort chain", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			assert.equal(overview(f), null, "closed initially");
			const fallback = installAbortFallback(f);
			try {
				const event = escape(f);
				assert.equal(event.defaultPrevented, false, "the workspace does not claim Esc while closed");
				assert.equal(fallback.count(), 1, "lh:kbd-abort-turn still fires");
			} finally { fallback.dispose(); }
		} finally { await f.dispose(); }
	});

	it("with the overview open, a layer above keeps its claimed Escape", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			await open(f);
			const fallback = installAbortFallback(f);
			try {
				// A layer stacked above the overview claims Esc before the
				// workspace's document listener sees it (already defaultPrevented).
				const event = escape(f, undefined, true);
				assert.equal(event.defaultPrevented, true, "the surfaced layer claimed it");
				assert.ok(overview(f), "the overview does not exit on a claimed Esc");
				assert.equal(fallback.count(), 0, "no abort on a claimed Esc");
			} finally { fallback.dispose(); }
		} finally { await f.dispose(); }
	});

	it("double ↑ toggles overview after the first press has already maximized", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			f.fireKey("ws-maximize");
			assert.equal(overview(f), null, "a single ↑ only maximizes");
			assert.equal(f.dom.document.querySelectorAll('[data-testid^="workspace-column-"]').length, 1);
			f.fireKey("ws-maximize");
			assert.ok(overview(f), "the second press inside the window opens overview");
			f.fireKey("ws-overview");
			assert.equal(overview(f), null, "the chord toggles the same boolean");
			f.fireKey("ws-overview");
			assert.ok(overview(f));
		} finally { await f.dispose(); }
	});

	it("a click focuses the card's window and exits", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			await open(f);
			const target = card(f, "chat:a");
			target.setPointerCapture = () => {};
			pointer(f, target, "pointerdown", { x: 100, y: 100 });
			pointer(f, target, "pointerup", { x: 100, y: 100 });
			assert.equal(overview(f), null, "click exits");
			const tile = f.dom.document.querySelector<HTMLElement>('[data-testid="workspace-window"]')!;
			assert.equal(tile.getAttribute("data-window-id"), "chat:a", "the clicked window became its stack's active tab");
			assert.ok(tile.className.includes("outline"));
		} finally { await f.dispose(); }
	});

	it("an edge-band drop shows the snap preview, docks, and stays in overview", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			await open(f);
			overview(f)!.setAttribute("data-rect", "0,0,1000,800");
			const target = card(f, "chat:a");
			target.setAttribute("data-rect", "100,50,280,154");
			target.setPointerCapture = () => {};
			f.setPointStack([]); // empty space → the 24 px edge band decides
			pointer(f, target, "pointerdown", { x: 150, y: 100 });
			pointer(f, target, "pointermove", { x: 10, y: 400 });
			assert.ok(f.dom.document.querySelector('[data-testid="workspace-snap-preview"]'), "the existing snap preview appears");
			pointer(f, target, "pointerup", { x: 10, y: 400 });
			assert.ok(overview(f), "the overview stays open after a drop");
			assert.equal(f.dom.document.querySelector('[data-testid="workspace-snap-preview"]'), null);
		} finally { await f.dispose(); }
	});

	it("Esc cancels an active card drag first; only the next Esc exits", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			await open(f);
			overview(f)!.setAttribute("data-rect", "0,0,1000,800");
			const target = card(f, "chat:b");
			target.setAttribute("data-rect", "100,50,280,154");
			target.setPointerCapture = () => {};
			f.setPointStack([]);
			const floatsBefore = f.dom.document.querySelectorAll('[data-testid="workspace-float"]').length;
			pointer(f, target, "pointerdown", { x: 150, y: 100 });
			pointer(f, target, "pointermove", { x: 10, y: 400 });
			assert.ok(f.dom.document.querySelector('[data-testid="workspace-snap-preview"]'), "a drag is active");
			escape(f);
			assert.ok(overview(f), "the first Esc only cancels the drag");
			assert.equal(f.dom.document.querySelector('[data-testid="workspace-snap-preview"]'), null);
			pointer(f, target, "pointerup", { x: 10, y: 400 });
			assert.equal(f.dom.document.querySelectorAll('[data-testid="workspace-float"]').length, floatsBefore,
				"the cancelled drop applied no action");
			assert.ok(overview(f), "the cancelled pointerup did not exit");
			escape(f);
			assert.equal(overview(f), null, "the second Esc exits");
		} finally { await f.dispose(); }
	});

	it("dropping on another card stacks it and keeps the overview open", async () => {
		const f = await mountWheelWorkspace(mountedLayout);
		try {
			await open(f);
			const dragged = card(f, "chat:c");
			const onto = card(f, "chat:a");
			dragged.setPointerCapture = () => {};
			f.setPointStack([onto]); // pointer over a different card
			pointer(f, dragged, "pointerdown", { x: 150, y: 100 });
			pointer(f, dragged, "pointermove", { x: 300, y: 250 });
			pointer(f, dragged, "pointerup", { x: 300, y: 250 });
			assert.ok(overview(f), "still open after the drop");
			const ids = cardIds(f);
			assert.equal(new Set(ids).size, ids.length, "no ghost card");
			assert.deepEqual([...ids].sort(), ["chat:a", "chat:b", "chat:c", "chat:d"], "no lost window");
		} finally { await f.dispose(); }
	});

	it("closing the last card keeps the exit button over the empty overview", async () => {
		const f = await mountWheelWorkspace(lay([col("a", [["chat:solo"]])]));
		try {
			await open(f);
			assert.deepEqual(cardIds(f), ["chat:solo"]);
			click(f, card(f, "chat:solo").querySelector('[data-testid="workspace-overview-close"]')!);
			f.removeChatFromSource("solo"); // what the /tiles navigation does after closeWindow
			assert.ok(overview(f), "the overlay stays open");
			assert.ok(overviewButton(f), "the exit button survives the last window closing");
			assert.match(overview(f)!.textContent ?? "", /No windows open/);
			click(f, overviewButton(f));
			assert.equal(overview(f), null, "the surviving button exits");
		} finally { await f.dispose(); }
	});
});
