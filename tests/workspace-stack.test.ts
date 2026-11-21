import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";
import {
	DEFAULT_COLUMN_WIDTH,
	assertWorkspaceInvariant, duplicateWorkspaceIds, focusTab, nextTabId, parseWorkspaceLayout,
	reorderTab, serializeWorkspaceLayout, splitTab, stackWindow, workspaceReducer,
	type Frame, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { actionForBinding, eventBinding, workspaceActionForBinding } from "../src/core/keyboard.ts";
import { mountWheelWorkspace, type WheelFixture } from "./helpers/wheel-workspace-fixture.tsx";

const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const col = (id: string, slots: string[][], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({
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

describe("tab stacks — atomic helpers", () => {
	it("stack → float-stack → split → reorder stays invariant-safe and never mutates its input", () => {
		const start = lay([
			col("a", [["chat:anchor", "chat:tab"]]),
			col("b", [["reader:pdf:1", "reader:pdf:1#2"]]),
		], { "followup:t": frame(90, 80) }, "chat:anchor");
		const pristine = JSON.stringify(start);

		const stacked = stackWindow(start, "chat:tab", "reader:pdf:1");
		assert.deepEqual(stacked.columns[1]?.slots, [["reader:pdf:1", "reader:pdf:1#2", "chat:tab"]]);
		assert.deepEqual(stacked.columns[1]?.windows, ["reader:pdf:1"]);
		assert.equal(stacked.activeTab?.["reader:pdf:1"], "chat:tab");
		assert.equal(stacked.focusedId, "chat:tab");
		safe(stacked);

		// Stacking a floating id removes its frame and makes it a tab.
		const floated = stackWindow(stacked, "followup:t", "chat:anchor");
		assert.equal(Object.hasOwn(floated.floating, "followup:t"), false);
		assert.deepEqual(floated.columns[0]?.slots, [["chat:anchor", "followup:t"]]);
		assert.equal(floated.activeTab?.["chat:anchor"], "followup:t");
		safe(floated);

		const split = splitTab(floated, "chat:tab", "tile");
		assert.deepEqual(split.columns[1]?.slots, [["reader:pdf:1", "reader:pdf:1#2"], ["chat:tab"]]);
		safe(split);

		const reordered = reorderTab(split, "chat:tab", "b", 0, 1);
		assert.deepEqual(reordered.columns[1]?.slots, [["reader:pdf:1", "chat:tab", "reader:pdf:1#2"]]);
		safe(reordered);
		assert.equal(JSON.stringify(start), pristine, "none of the steps mutated its input");
	});

	it("stacking onto a tab of the same slot is a no-op reorder, keeping its siblings", () => {
		const start = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:a", { "chat:a": "chat:b" });
		const next = stackWindow(start, "chat:b", "chat:c");
		assert.deepEqual(next.columns[0]?.slots, [["chat:a", "chat:c", "chat:b"]]);
		assert.equal(next.activeTab?.["chat:a"], "chat:b");
		assert.equal(next.focusedId, "chat:b");
		safe(next);
	});

	it("closing the active tab focuses the neighbour on the right, else left, and the last tab prunes its slot", () => {
		const right = lay([col("a", [["chat:b", "chat:a", "chat:c"]])], {}, "chat:a", { "chat:b": "chat:a" });
		const afterRight = workspaceClose(right, "chat:a");
		assert.equal(afterRight.focusedId, "chat:c");
		assert.equal(afterRight.activeTab?.["chat:b"], "chat:c");
		assert.deepEqual(afterRight.columns[0]?.slots, [["chat:b", "chat:c"]]);
		safe(afterRight);

		const left = lay([col("a", [["chat:a", "chat:c", "chat:b"]])], {}, "chat:b", { "chat:a": "chat:b" });
		const afterLeft = workspaceClose(left, "chat:b");
		assert.equal(afterLeft.focusedId, "chat:c");
		assert.deepEqual(afterLeft.columns[0]?.slots, [["chat:a", "chat:c"]]);
		safe(afterLeft);

		const last = workspaceClose(lay([col("a", [["chat:x"]])]), "chat:x");
		assert.deepEqual(last.columns, []);
		assert.equal(last.focusedId, null);
		safe(last);
	});

	it("a float split offsets +32 px from its source; a tile split of a solo tab is a no-op", () => {
		const floating = splitTab(lay([], { "followup:t": frame(10, 20, 300, 200) }, "followup:t"), "followup:t", "float");
		assert.deepEqual(floating.floating["followup:t"], { x: 42, y: 52, width: 300, height: 200 });
		safe(floating);

		const fromStack = splitTab(lay([col("a", [["chat:a", "chat:b"]])], {}, "chat:b"), "chat:b", "float");
		assert.deepEqual(fromStack.floating["chat:b"], {
			x: 112, y: 112, width: DEFAULT_COLUMN_WIDTH, height: 320,
		});
		assert.deepEqual(fromStack.columns[0]?.slots, [["chat:a"]]);
		safe(fromStack);

		// A docked source has no stored frame: the gesture-measured frame is
		// the +32 px anchor, so the float lands next to what was dragged.
		const fromDocked = splitTab(lay([col("a", [["chat:a", "chat:b"]])], {}, "chat:b"),
			"chat:b", "float", undefined, undefined, frame(10, 20));
		assert.deepEqual(fromDocked.floating["chat:b"], { x: 42, y: 52, width: 400, height: 300 });
		assert.deepEqual(fromDocked.columns[0]?.slots, [["chat:a"]]);
		safe(fromDocked);

		const solo = lay([col("a", [["chat:x"]])], {}, "chat:x");
		assert.equal(splitTab(solo, "chat:x", "tile"), solo);
	});
});

describe("nextTabId — pure stack cycling", () => {
	const stack = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:a", { "chat:a": "chat:b" });

	it("starts from the active tab and wraps in both directions", () => {
		assert.equal(nextTabId(stack, "chat:b", 1), "chat:c");
		assert.equal(nextTabId(stack, "chat:b", -1), "chat:a");
		assert.equal(nextTabId(focusTab(stack, "chat:c"), "chat:c", 1), "chat:a");
		assert.equal(nextTabId(focusTab(stack, "chat:a"), "chat:a", -1), "chat:c");
	});

	it("honours the recorded active tab even when a different id is passed", () => {
		const activeC = lay([col("a", [["chat:a", "chat:b", "chat:c"]])], {}, "chat:c", { "chat:a": "chat:c" });
		assert.equal(nextTabId(activeC, "chat:a", 1), "chat:a"); // c → wraps to a
		assert.equal(nextTabId(activeC, "chat:a", -1), "chat:b");
	});

	it("no-ops outside a stack", () => {
		assert.equal(nextTabId(lay([col("a", [["chat:x"]])]), "chat:x", 1), null);
		assert.equal(nextTabId(lay([], { "followup:t": frame() }, "followup:t"), "followup:t", -1), null);
		assert.equal(nextTabId(stack, "chat:unknown", 1), null);
	});
});

describe("defensive parse — stacks", () => {
	it("normalises legacy windows and accepts #instance reader ids", () => {
		const legacy = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, windows: ["chat:one", "chat:two"] }],
			floating: { "reader:pdf:doc#2": frame(1, 2) },
			focusedId: "chat:two",
		})!;
		assert.deepEqual(legacy.columns[0]?.slots, [["chat:one"], ["chat:two"]]);
		assert.deepEqual(Object.keys(legacy.floating), ["reader:pdf:doc#2"]);
		safe(legacy);

		const instances = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, slots: [["reader:pdf:doc", "reader:pdf:doc#2"]], windows: ["reader:pdf:doc"] }],
		})!;
		assert.deepEqual(instances.columns[0]?.slots, [["reader:pdf:doc", "reader:pdf:doc#2"]]);
		safe(instances);
	});

	it("repairs a duplicated stacked id, keeps the valid active tab and drops the duplicate frame", () => {
		const repaired = parseWorkspaceLayout({
			columns: [{ id: "a", width: 320, slots: [["chat:dup", "chat:keep", "chat:dup"]], windows: ["chat:dup"] }],
			floating: { "chat:dup": frame(5, 5) },
			focusedId: "chat:dup",
			activeTab: { "chat:dup": "chat:keep" },
		})!;
		assert.deepEqual(repaired.columns[0]?.slots, [["chat:dup", "chat:keep"]]);
		assert.deepEqual(repaired.floating, {});
		assert.equal(repaired.activeTab?.["chat:dup"], "chat:keep");
		safe(repaired);
	});

	it("round-trips the anchor-keyed active tab through serialize → parse", () => {
		const layout = lay([col("a", [["chat:a", "chat:b"]])], {}, "chat:b", { "chat:a": "chat:b" });
		assert.deepEqual(parseWorkspaceLayout(serializeWorkspaceLayout(layout)), layout);
	});
});

describe("keyboard rows — alt brackets", () => {
	const key = (init: Record<string, unknown>): KeyboardEvent => ({
		ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init,
	} as KeyboardEvent);

	it("bare Alt chords are rejected while typing and map to the stack actions otherwise", () => {
		assert.equal(workspaceActionForBinding("alt+[", true), null);
		assert.equal(workspaceActionForBinding("alt+]", true), null);
		assert.equal(workspaceActionForBinding("alt+[", false), "ws-prev-tab");
		assert.equal(workspaceActionForBinding("alt+]", false), "ws-next-tab");
		assert.equal(actionForBinding("alt+bracketleft"), "ws-prev-tab");
		assert.equal(eventBinding(key({ key: "]", code: "BracketRight", altKey: true })), "alt+bracketright");
		assert.equal(eventBinding(key({ key: "[", code: "BracketLeft", altKey: true })), "alt+bracketleft");
	});
});

// Local alias so each assertion reads as a reducer action, not an implementation detail.
function workspaceClose(layout: WorkspaceLayout, id: string): WorkspaceLayout {
	return workspaceReducer(layout, { type: "close", id });
}

// ── Mounted drag gestures ────────────────────────────────────────────────────
// The pure helpers cannot see which gesture the pointer handlers chose. The
// wheel fixture stubs `elementFromPoint` and `getBoundingClientRect` (through
// `data-rect`), so these drive the real pointerdown/move/up path end to end.
const stacked = (active?: string): WorkspaceLayout => ({
	columns: [col("a", [["chat:a", "chat:b"]])],
	floating: {}, focusedId: active ?? "chat:a", collapsed: {},
	...(active ? { activeTab: { "chat:a": active } } : {}),
});

async function mounted(layout: WorkspaceLayout, run: (f: WheelFixture) => Promise<void>): Promise<void> {
	const f = await mountWheelWorkspace(layout);
	try { await run(f); }
	finally { await f.dispose(); }
}

const tabOrder = (f: WheelFixture): (string | null)[] =>
	Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]'))
		.map((tab) => tab.getAttribute("data-window-id"));
const tileOrder = (f: WheelFixture): (string | null)[] =>
	Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-window"]'))
		.map((tile) => tile.getAttribute("data-window-id"));

function geometry(f: WheelFixture): void {
	const rect = (element: Element, left: number, top: number, right: number, bottom: number) =>
		element.setAttribute("data-rect", `${left},${top},${right},${bottom}`);
	rect(f.dom.document.querySelector('[data-testid="workspace-tab-strip"]')!, 0, 0, 200, 28);
	rect(f.dom.document.querySelector('[data-testid="workspace-tab"][data-window-id="chat:a"]')!, 0, 0, 100, 28);
	rect(f.dom.document.querySelector('[data-testid="workspace-tab"][data-window-id="chat:b"]')!, 100, 0, 200, 28);
	rect(f.dom.document.querySelector('[data-testid="workspace-window"]')!, 0, 0, 200, 300);
}

const tab = (f: WheelFixture, id: string): HTMLElement =>
	f.dom.document.querySelector<HTMLElement>(`[data-testid="workspace-tab"][data-window-id="${id}"]`)!;

function pointer(f: WheelFixture, element: HTMLElement, type: string,
	at: { x: number; y: number; alt?: boolean }): void {
	const event = new f.dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, {
		pointerId: 1, button: 0,
		buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
		clientX: at.x, clientY: at.y, altKey: at.alt === true,
	});
	act(() => { element.dispatchEvent(event); });
}

const draggable = (element: HTMLElement): void => {
	// linkedom has no pointer-capture implementation.
	(element as HTMLElement & { setPointerCapture?: (id: number) => void }).setPointerCapture = () => {};
};

describe("Workspace tab gestures — mounted pointer drags", () => {
	it("reorders the active tab inside its own strip instead of splitting it out", async () => {
		await mounted(stacked("chat:a"), async (f) => {
			geometry(f);
			const a = tab(f, "chat:a");
			draggable(a);
			f.setPointStack([tab(f, "chat:b")]); // pointer over the strip's other tab
			assert.deepEqual(tabOrder(f), ["chat:a", "chat:b"]);
			pointer(f, a, "pointerdown", { x: 10, y: 10 });
			pointer(f, a, "pointermove", { x: 180, y: 10 });
			pointer(f, a, "pointerup", { x: 180, y: 10 });
			assert.deepEqual(tabOrder(f), ["chat:b", "chat:a"], "the active tab reordered within the strip");
			assert.equal(f.dom.document.querySelector('[data-testid="workspace-tab-insertion"]'), null, "overlay cleared");
		});
	});

	it("reorders an inactive tab inside the same strip", async () => {
		await mounted(stacked("chat:b"), async (f) => {
			geometry(f);
			const a = tab(f, "chat:a");
			draggable(a);
			f.setPointStack([a]);
			pointer(f, a, "pointerdown", { x: 10, y: 10 });
			pointer(f, a, "pointermove", { x: 180, y: 10 });
			pointer(f, a, "pointerup", { x: 180, y: 10 });
			assert.deepEqual(tabOrder(f), ["chat:b", "chat:a"]);
		});
	});

	it("Alt-drag from a docked tab floats at the measured source +32 px", async () => {
		await mounted(stacked("chat:a"), async (f) => {
			geometry(f);
			const b = tab(f, "chat:b");
			draggable(b);
			f.setPointStack([]);
			pointer(f, b, "pointerdown", { x: 150, y: 10 });
			pointer(f, b, "pointermove", { x: 400, y: 100, alt: true });
			pointer(f, b, "pointerup", { x: 400, y: 100, alt: true });
			const style = f.dom.document.querySelector<HTMLElement>('[data-testid="workspace-float"]')!.getAttribute("style") ?? "";
			assert.ok((style.match(/32px/g) ?? []).length >= 2, `float is 32px down/right of the measured source: ${style}`);
			assert.deepEqual(tileOrder(f), ["chat:a"], "the dragged tab left the stack");
		});
	});

	it("dragging a tab upward out of its slot splits into the neighbour above", async () => {
		await mounted(stacked("chat:a"), async (f) => {
			geometry(f);
			const b = tab(f, "chat:b");
			draggable(b);
			f.setPointStack([]);
			pointer(f, b, "pointerdown", { x: 150, y: 10 });
			pointer(f, b, "pointermove", { x: 100, y: -20 });
			pointer(f, b, "pointerup", { x: 100, y: -20 });
			assert.deepEqual(tileOrder(f), ["chat:b", "chat:a"], "the new slot was inserted above the source");
		});
	});

	it("only docked title bars advertise a stack drop target; floating ones do not", async () => {
		const layout: WorkspaceLayout = {
			columns: [col("a", [["chat:a"]])],
			floating: { "chat:b": { x: 50, y: 50, width: 300, height: 200 } },
			focusedId: "chat:a", collapsed: {},
		};
		await mounted(layout, async (f) => {
			const titles = Array.from(f.dom.document.querySelectorAll<HTMLElement>('[data-testid="workspace-window-title"]'));
			assert.equal(titles.length, 2);
			assert.equal(titles[0]!.getAttribute("data-sw-stack-target"), "chat:a");
			assert.equal(titles[1]!.hasAttribute("data-sw-stack-target"), false, "a floating drop would be rejected by the reducer");
		});
	});

	it("tabs keep native horizontal touch panning on narrow screens", async () => {
		await mounted(stacked("chat:a"), async (f) => {
			const className = tab(f, "chat:a").className;
			assert.ok(className.includes("touch-pan-x"), className);
			assert.ok(!className.includes("touch-none"), "a touch swipe scrolls the strip instead of being swallowed");
		});
	});
});
