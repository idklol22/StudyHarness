/**
 * T43 — a plain click on a stacked tab/title bar changes focus only. It must
 * never commit an `undock` and tear the two-tab strip apart. The pure seam
 * returns `null` until the pointer travels past the 4 px threshold, and the
 * mounted reproducer drives the real pointer handlers end to end.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";
import {
	activeTabForSlot, assertWorkspaceInvariant, dragDecisionFor, duplicateWorkspaceIds,
	focusTab, workspaceReducer, workspaceStorageKey,
	type DragDecision, type DragDecisionInput, type Frame, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { mountWheelWorkspace, type WheelFixture } from "./helpers/wheel-workspace-fixture.tsx";

// ─── Pure seam ────────────────────────────────────────────────────────────────

const area = { left: 0, top: 0, width: 1000, height: 600 };
const start: Frame = { x: 0, y: 0, width: 480, height: 200 };
const id = "chat:b";
const stack: WorkspaceLayout = {
	columns: [{ id: "col-a", width: 480, slots: [["chat:a", "chat:b"]], windows: ["chat:a"] }],
	floating: {}, focusedId: "chat:a", collapsed: {}, activeTab: { "chat:a": "chat:b" },
};
const baseInput: DragDecisionInput = {
	pointer: { x: 500, y: 300, shiftKey: false },
	bounds: area, start, offset: { x: 10, y: 10 },
	inside: true, columnId: "col-a", index: 0, width: 480, moved: false,
};
const decide = (over: Partial<DragDecisionInput> = {}): DragDecision => dragDecisionFor({
	...baseInput, ...over,
	pointer: { ...baseInput.pointer, ...(over.pointer ?? {}) },
});

/** The caller dispatches nothing for a null decision — that is the whole fix. */
function commit(layout: WorkspaceLayout, decision: DragDecision): WorkspaceLayout {
	if (!decision) return layout;
	if (decision.kind === "dock") return workspaceReducer(layout, {
		type: "dock", id, edge: decision.edge, width: decision.width, columnId: decision.columnId,
	});
	if (decision.kind === "move") return workspaceReducer(layout, {
		type: "move", id, columnId: decision.columnId, index: decision.index,
	});
	return workspaceReducer(layout, { type: "undock", id, frame: decision.frame });
}

const slots = (layout: WorkspaceLayout): string[][] =>
	layout.columns.flatMap((column) => column.slots ?? column.windows.map((window) => [window]));

describe("T43 — pure click decision on a stack", () => {
	it("moved:false returns null before any snap/point check and commits no action", () => {
		const decision = decide({ moved: false });
		assert.equal(decision, null, "a click resolves to no decision at all");

		const next = commit(stack, decision);
		assert.equal(next, stack, "no reducer action was dispatched");
		assert.equal(JSON.stringify(next.columns), JSON.stringify(stack.columns));
		assert.equal(JSON.stringify(next.activeTab), JSON.stringify(stack.activeTab));
		assert.equal(JSON.stringify(next.floating), JSON.stringify(stack.floating));
		assert.deepEqual(slots(next), [["chat:a", "chat:b"]], "both tabs stay in one slot");
		assert.equal(activeTabForSlot(next, ["chat:a", "chat:b"]), "chat:b");
		assert.deepEqual(duplicateWorkspaceIds(next), []);
		assert.doesNotThrow(() => assertWorkspaceInvariant(next));
	});

	it("focusTab / focus / bringToFront preserve the stack and its active tab", () => {
		const variants = [
			focusTab(stack, "chat:b"),
			workspaceReducer(stack, { type: "focus", id: "chat:b" }),
			workspaceReducer(stack, { type: "bringToFront", id: "chat:b" }),
		];
		for (const next of variants) {
			assert.deepEqual(slots(next), [["chat:a", "chat:b"]]);
			assert.equal(activeTabForSlot(next, slots(next)[0]!), "chat:b");
			assert.equal(next.focusedId, "chat:b");
			assert.deepEqual(duplicateWorkspaceIds(next), []);
			assert.doesNotThrow(() => assertWorkspaceInvariant(next));
		}
	});

	it("moved:true still resolves dock / move / undock exactly as before", () => {
		assert.deepEqual(decide({ moved: true, pointer: { x: 10, y: 300, shiftKey: false } }),
			{ kind: "dock", edge: "left", columnId: "col-a", width: 480 });
		assert.deepEqual(decide({ moved: true }),
			{ kind: "move", columnId: "col-a", index: 0 });
		assert.deepEqual(decide({
			moved: true, pointer: { x: -40, y: 100, shiftKey: false }, inside: false, columnId: undefined,
		}), { kind: "undock", frame: { x: -50, y: 90, width: 480, height: 200 } });
	});
});

// ─── Mounted gestures ─────────────────────────────────────────────────────────

const stacked = (focusedId: string): WorkspaceLayout => ({
	columns: [{ id: "col-a", width: 480, slots: [["chat:a", "chat:b"]], windows: ["chat:a"] }],
	floating: {}, focusedId, collapsed: {}, activeTab: { "chat:a": "chat:b" },
});

async function mounted(run: (f: WheelFixture) => Promise<void>): Promise<void> {
	const f = await mountWheelWorkspace(stacked("chat:a"));
	try { await run(f); }
	finally { await f.dispose(); }
}

const query = (f: WheelFixture, selector: string): HTMLElement | null =>
	f.dom.document.querySelector<HTMLElement>(selector);
const tab = (f: WheelFixture, id: string): HTMLElement =>
	query(f, `[data-testid="workspace-tab"][data-window-id="${id}"]`)!;
const tabIds = (f: WheelFixture): (string | null)[] =>
	Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]'))
		.map((element) => element.getAttribute("data-window-id"));
const tileIds = (f: WheelFixture): (string | null)[] =>
	Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-window"]'))
		.map((element) => element.getAttribute("data-window-id"));
const persisted = (f: WheelFixture): WorkspaceLayout =>
	JSON.parse(f.dom.window.localStorage.getItem(workspaceStorageKey("fixture"))!) as WorkspaceLayout;

function geometry(f: WheelFixture): void {
	const rect = (selector: string, value: string) => { query(f, selector)?.setAttribute("data-rect", value); };
	f.area.setAttribute("data-rect", "0,0,1000,600");
	rect('[data-testid="workspace-tab-strip"]', "0,0,200,28");
	rect('[data-testid="workspace-tab"][data-window-id="chat:a"]', "0,0,100,28");
	rect('[data-testid="workspace-tab"][data-window-id="chat:b"]', "100,0,200,28");
	rect('[data-testid="workspace-window"]', "0,0,200,300");
}

function pointer(f: WheelFixture, element: HTMLElement, type: string,
	at: { x: number; y: number; alt?: boolean; shift?: boolean }): void {
	const event = new f.dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, {
		pointerId: 1, button: 0,
		buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
		clientX: at.x, clientY: at.y,
		altKey: at.alt === true, shiftKey: at.shift === true,
	});
	act(() => { element.dispatchEvent(event); });
}

function click(f: WheelFixture, element: HTMLElement): void {
	const event = new f.dom.window.Event("click", { bubbles: true, cancelable: true });
	act(() => { element.dispatchEvent(event); });
}

function draggable(element: HTMLElement): void {
	// linkedom has no pointer capture implementation.
	(element as HTMLElement & { setPointerCapture?: (id: number) => void }).setPointerCapture = () => {};
}

describe("T43 — mounted click on a stacked window", () => {
	it("pointerdown+pointerup without a move keeps the strip, active tab and focused id", async () => {
		await mounted(async (f) => {
			geometry(f);
			// chat:b is rendered/active but not focused (focusedId is chat:a).
			const active = tab(f, "chat:b");
			draggable(active);
			f.setPointStack([]);
			pointer(f, active, "pointerdown", { x: 150, y: 10 });
			pointer(f, active, "pointerup", { x: 150, y: 10 });
			click(f, active); // focus is supplied by the tab's onClick

			assert.deepEqual(tabIds(f), ["chat:a", "chat:b"], "both tabs remain");
			assert.deepEqual(tileIds(f), ["chat:b"]);
			assert.equal(query(f, '[data-testid="workspace-float"]'), null, "no undock frame was committed");
			assert.equal(active.getAttribute("aria-selected"), "true");
			assert.ok(query(f, '[data-testid="workspace-window"]')!.className.includes("outline"), "tile is focused");
			await f.settleIdle();
			assert.equal(persisted(f).activeTab?.["chat:a"], "chat:b", "active tab is unchanged");
			assert.equal(persisted(f).focusedId, "chat:b", "the clicked id is focused");
			assert.deepEqual(duplicateWorkspaceIds(persisted(f)), []);

			// Now the stacked tile's title bar: still no movement, still no commit.
			const title = query(f, '[data-testid="workspace-window-title"]')!;
			draggable(title);
			pointer(f, title, "pointerdown", { x: 100, y: 20 });
			pointer(f, title, "pointerup", { x: 100, y: 20 });
			assert.deepEqual(tabIds(f), ["chat:a", "chat:b"], "the strip is still there");
			assert.equal(query(f, '[data-testid="workspace-float"]'), null);
			await f.settleIdle();
			assert.equal(persisted(f).activeTab?.["chat:a"], "chat:b");
			assert.equal(persisted(f).focusedId, "chat:b");
		});
	});

	it("clicking the other tab activates and focuses it without splitting the stack", async () => {
		await mounted(async (f) => {
			geometry(f);
			const inactive = tab(f, "chat:a");
			draggable(inactive);
			f.setPointStack([]);
			pointer(f, inactive, "pointerdown", { x: 10, y: 10 });
			pointer(f, inactive, "pointerup", { x: 10, y: 10 });
			click(f, inactive);

			assert.deepEqual(tabIds(f), ["chat:a", "chat:b"]);
			assert.deepEqual(tileIds(f), ["chat:a"], "the body switches to the clicked tab");
			assert.equal(inactive.getAttribute("aria-selected"), "true");
			assert.equal(query(f, '[data-testid="workspace-float"]'), null);
			await f.settleIdle();
			const next = persisted(f);
			assert.equal(activeTabForSlot(next, ["chat:a", "chat:b"]), "chat:a");
			assert.equal(next.focusedId, "chat:a");
			assert.deepEqual(duplicateWorkspaceIds(next), []);
		});
	});

	it("a sub-4px jiggle is a click: no preview and no placement change", async () => {
		await mounted(async (f) => {
			geometry(f);
			const active = tab(f, "chat:b");
			draggable(active);
			f.setPointStack([]);
			pointer(f, active, "pointerdown", { x: 150, y: 10 });
			pointer(f, active, "pointermove", { x: 152, y: 11 }); // 3 px total
			assert.equal(query(f, '[data-testid="workspace-snap-preview"]'), null);
			assert.equal(query(f, '[data-testid="workspace-stack-line"]'), null);
			assert.equal(query(f, '[data-testid="workspace-tab-insertion"]'), null);
			pointer(f, active, "pointerup", { x: 152, y: 11 });
			assert.deepEqual(tabIds(f), ["chat:a", "chat:b"]);
			assert.equal(query(f, '[data-testid="workspace-float"]'), null);
			await f.settleIdle();
			assert.deepEqual(persisted(f).columns, stack.columns);
		});
	});
});

describe("T43 — mounted drags still commit", () => {
	it("a >4px drag into the snap band still shows the preview and docks", async () => {
		await mounted(async (f) => {
			geometry(f);
			const title = query(f, '[data-testid="workspace-window-title"]')!;
			draggable(title);
			f.setPointStack([]);
			pointer(f, title, "pointerdown", { x: 500, y: 100 });
			pointer(f, title, "pointermove", { x: 10, y: 300 }); // 10 px from the left edge
			assert.ok(query(f, '[data-testid="workspace-snap-preview"]'), "the snap preview shows");
			pointer(f, title, "pointerup", { x: 10, y: 300 });

			assert.equal(query(f, '[data-testid="workspace-float"]'), null);
			assert.equal(query(f, '[data-testid="workspace-snap-preview"]'), null, "overlay cleared");
			await f.settleIdle();
			const next = persisted(f);
			assert.deepEqual(duplicateWorkspaceIds(next), []);
			assert.deepEqual(next.columns.flatMap((column) => column.slots ?? []).flat().sort(), ["chat:a", "chat:b"]);
		});
	});

	it("an Alt/tab drag out of the strip still splits the tab into a float", async () => {
		await mounted(async (f) => {
			geometry(f);
			const inactive = tab(f, "chat:b");
			draggable(inactive);
			f.setPointStack([]);
			pointer(f, inactive, "pointerdown", { x: 150, y: 10 });
			pointer(f, inactive, "pointermove", { x: 400, y: 100, alt: true });
			pointer(f, inactive, "pointerup", { x: 400, y: 100, alt: true });

			assert.ok(query(f, '[data-testid="workspace-float"]'), "the tab floated");
			assert.deepEqual(tileIds(f), ["chat:a"], "the sibling stayed docked");
			await f.settleIdle();
			const next = persisted(f);
			assert.ok(next.floating["chat:b"], "the float frame was committed");
			assert.deepEqual(duplicateWorkspaceIds(next), []);
		});
	});
});
