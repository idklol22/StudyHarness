import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MIN_COLUMN_WIDTH, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH,
	resetSizes, resizeColumns, sizeWindow, workspaceReducer,
	type Frame, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";
import { actionForBinding, eventBinding, formatBinding, IS_MAC, KEYBOARD_ACTIONS } from "../src/core/keyboard.ts";
import { clampDragged, fitResizableSideThreadFrame, resizeSideThread, type SideThreadFrame } from "../components/side-thread-float.ts";

const column = (id: string, windows: string[], width = 480): WorkspaceColumn => ({ id, width, windows, slots: windows.map((window) => [window]) });
const frame = (x: number, y: number, width: number, height: number): Frame => ({ x, y, width, height });
const layout = (columns: WorkspaceColumn[], floating: Record<string, Frame> = {}, focusedId: string | null = null): WorkspaceLayout => ({ columns, floating, focusedId, collapsed: {} });
const press = (init: { key: string; code: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }): KeyboardEvent =>
	({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;

describe("free-resize constants", () => {
	it("keeps the 280px column floor and adds the 200x120 window floor", () => {
		assert.equal(MIN_COLUMN_WIDTH, 280);
		assert.equal(MIN_WINDOW_WIDTH, 200);
		assert.equal(MIN_WINDOW_HEIGHT, 120);
	});
});

describe("resizeColumns — only the left neighbour moves", () => {
	const cols = () => [column("a", ["chat:a"], 400), column("b", ["chat:b"], 400), column("c", ["chat:c"], 400)];

	it("grows the left column past the viewport and leaves the others untouched", () => {
		const start = cols();
		const next = resizeColumns(start, 0, 1200);
		assert.deepEqual(next.map((c) => c.width), [1600, 400, 400]);
		assert.deepEqual(start.map((c) => c.width), [400, 400, 400], "input unchanged");
		assert.ok(next[0]!.width + next[1]!.width > 800, "no pair-sum constraint");
	});

	it("shrinks only the left neighbour and clamps it at 280", () => {
		const next = resizeColumns(cols(), 1, -500);
		assert.deepEqual(next.map((c) => c.width), [400, 280, 400]);
		assert.equal(resizeColumns(cols(), 0, -500)[0]?.width, MIN_COLUMN_WIDTH);
	});

	it("is a no-op for the last divider, one column, and non-finite dx", () => {
		assert.deepEqual(resizeColumns(cols(), 2, 50).map((c) => c.width), [400, 400, 400]);
		assert.deepEqual(resizeColumns([cols()[0]!], 0, 50).map((c) => c.width), [400]);
		assert.deepEqual(resizeColumns(cols(), 0, Number.NaN).map((c) => c.width), [400, 400, 400]);
	});
});

describe("resizeColumn — the dragged edge is the rendered width", () => {
	const twoColumns = () => layout([column("a", ["chat:a"], 480), column("b", ["chat:b"], 400)]);

	it("updates an existing size override so the divider stays live after a keyboard resize", () => {
		const start: WorkspaceLayout = { ...twoColumns(), sizes: { "chat:a": { width: 520 } } };
		const next = workspaceReducer(start, { type: "resizeColumn", index: 0, dx: 80 });
		assert.equal(next.columns[0]?.width, 600, "drag seeds from the rendered 520, not the stored 480");
		assert.deepEqual(next.sizes, { "chat:a": { width: 600 } }, "the rendered override follows the drag");
		assert.equal(next.columns[1]?.width, 400, "right column untouched");
		assert.equal(start.sizes?.["chat:a"]?.width, 520, "input unchanged");
	});

	it("seeds an override from the rendered width when none existed", () => {
		const next = workspaceReducer(twoColumns(), { type: "resizeColumn", index: 0, dx: 80 });
		assert.equal(next.columns[0]?.width, 560);
		assert.deepEqual(next.sizes, { "chat:a": { width: 560 } });
	});

	it("preserves a height-only override while syncing width", () => {
		const start: WorkspaceLayout = { ...twoColumns(), sizes: { "chat:a": { height: 160 } } };
		const next = workspaceReducer(start, { type: "resizeColumn", index: 0, dx: 80 });
		assert.deepEqual(next.sizes, { "chat:a": { height: 160, width: 560 } });
	});
});

describe("sizeWindow — docked overrides and floating frames", () => {
	const docked = () => layout([column("a", ["chat:a"], 400)]);

	it("stores a width override on the docked window and accumulates it", () => {
		const first = sizeWindow(docked(), "chat:a", 40, 0);
		assert.deepEqual(first.sizes, { "chat:a": { width: 440 } });
		assert.deepEqual(sizeWindow(first, "chat:a", 40, 0).sizes, { "chat:a": { width: 480 } });
		assert.equal(first.columns[0]?.width, 400, "the stored column width is untouched");
	});

	it("stores a height override without inventing a width override", () => {
		const next = sizeWindow(docked(), "chat:a", 0, 40);
		assert.deepEqual(next.sizes, { "chat:a": { height: MIN_WINDOW_HEIGHT + 40 } });
	});

	it("seeds the first height nudge from the measured slot height, not the 120px floor", () => {
		const grown = sizeWindow(docked(), "chat:a", 0, 40, 400);
		assert.deepEqual(grown.sizes, { "chat:a": { height: 440 } });
		assert.deepEqual(sizeWindow(docked(), "chat:a", 0, -40, 400).sizes, { "chat:a": { height: 360 } });
		// Later presses accumulate from the stored override, not the measurement.
		assert.deepEqual(sizeWindow(grown, "chat:a", 0, 40, 400).sizes, { "chat:a": { height: 480 } });
		// A missing/non-finite measurement falls back to the documented floor.
		assert.deepEqual(sizeWindow(docked(), "chat:a", 0, 40).sizes, { "chat:a": { height: 160 } });
		assert.deepEqual(sizeWindow(docked(), "chat:a", 0, 40, Number.NaN).sizes, { "chat:a": { height: 160 } });
	});

	it("clamps docked sizes at 200x120", () => {
		const start: WorkspaceLayout = { ...docked(), sizes: { "chat:a": { width: 220, height: 140 } } };
		assert.deepEqual(sizeWindow(start, "chat:a", -40, -40).sizes, { "chat:a": { width: 200, height: 120 } });
	});

	it("keys a docked override by the slot anchor so a tabbed slot resizes as one", () => {
		const stacked = layout([{ id: "a", width: 400, windows: ["chat:a"], slots: [["chat:a", "chat:b"]] }]);
		assert.deepEqual(sizeWindow(stacked, "chat:b", 40, 40).sizes, { "chat:a": { width: 440, height: 160 } });
	});

	it("updates a floating frame directly, clamped at 200x120", () => {
		const start = layout([], { "chat:x": frame(10, 20, 400, 300) }, "chat:x");
		const grown = sizeWindow(start, "chat:x", 40, 40);
		assert.deepEqual(grown.floating["chat:x"], frame(10, 20, 440, 340));
		const shrunk = sizeWindow(start, "chat:x", -1000, -1000);
		assert.deepEqual(shrunk.floating["chat:x"], frame(10, 20, 200, 120));
		assert.equal(shrunk.sizes, undefined, "floating frames never need a sizes override");
	});

	it("no-ops for an unknown id, zero deltas and non-finite deltas", () => {
		const start = docked();
		assert.equal(sizeWindow(start, "chat:missing", 40, 40), start);
		assert.equal(sizeWindow(start, "chat:a", 0, 0), start);
		assert.equal(sizeWindow(start, "chat:a", Number.NaN, 40), start);
		assert.equal(sizeWindow(start, "chat:a", 40, Number.POSITIVE_INFINITY), start);
	});
});

describe("resetSizes — equal split, clears overrides", () => {
	it("floors the equal split and drops every per-window size", () => {
		const start: WorkspaceLayout = {
			...layout([column("a", ["chat:a"]), column("b", ["chat:b"]), column("c", ["chat:c"])],
				{ "chat:x": frame(0, 0, 900, 700) }, "chat:b"),
			sizes: { "chat:a": { width: 1200, height: 160 } },
			zOrder: ["chat:x"],
		};
		const next = resetSizes(start, 1001);
		assert.deepEqual(next.columns.map((c) => c.width), [333, 333, 333]); // floor(1001 / 3)
		assert.equal(next.sizes, undefined);
		assert.deepEqual(next.floating, start.floating, "floating frames are untouched");
		assert.equal(next.focusedId, "chat:b");
		assert.deepEqual(next.zOrder, ["chat:x"]);
	});

	it("stays at the 280px floor on a host narrower than columns * 280", () => {
		const next = resetSizes(layout([column("a", ["chat:a"]), column("b", ["chat:b"])]), 100);
		assert.deepEqual(next.columns.map((c) => c.width), [280, 280]);
	});

	it("no-ops with zero columns or a non-finite host width", () => {
		const empty = layout([]);
		assert.equal(resetSizes(empty, 800), empty);
		const start = layout([column("a", ["chat:a"])]);
		assert.equal(resetSizes(start, Number.NaN), start);
		assert.equal(resetSizes(start, Number.POSITIVE_INFINITY), start);
	});
});

describe("floating resize helpers — no viewport cap", () => {
	const viewport = { width: 800, height: 600 };

	it("clampDragged returns the exact input position", () => {
		const at = { x: -500, y: 1234 };
		assert.notStrictEqual(clampDragged(at, { width: 1200, height: 900 }, viewport), at, "returns a fresh point");
		assert.deepEqual(clampDragged(at, { width: 1200, height: 900 }, viewport), at);
		assert.deepEqual(clampDragged({ x: 40, y: 50 }, { width: 200, height: 120 },
			{ ...viewport, trafficLights: { width: 92, height: 60 } }), { x: 40, y: 50 });
	});

	it("fitResizableSideThreadFrame enforces only the 200x120 minimum", () => {
		const big: SideThreadFrame = { x: -30, y: 700, width: 1200, height: 900 };
		assert.deepEqual(fitResizableSideThreadFrame(big, viewport), big);
		assert.deepEqual(fitResizableSideThreadFrame({ x: 5, y: 6, width: 100, height: 50 }, viewport),
			{ x: 5, y: 6, width: 200, height: 120 });
	});

	it("resizeSideThread can exceed the viewport and keeps the opposite edge fixed", () => {
		const start: SideThreadFrame = { x: 100, y: 100, width: 400, height: 300 };
		const east = resizeSideThread(start, "e", { x: 2000, y: 0 }, viewport);
		assert.equal(east.width, 2400, "no screen-width cap");
		assert.equal(east.x, 100, "left edge fixed");
		const west = resizeSideThread(start, "w", { x: -2000, y: 0 }, viewport);
		assert.equal(west.x + west.width, 500, "right edge fixed");
		const north = resizeSideThread(start, "n", { x: 0, y: -2000 }, viewport);
		assert.equal(north.y + north.height, 400, "bottom edge fixed");
		const south = resizeSideThread(start, "s", { x: 0, y: 2000 }, viewport);
		assert.equal(south.y, 100, "top edge fixed");
	});

	it("resizeSideThread stops at 200x120 without a 416px default", () => {
		const start: SideThreadFrame = { x: 100, y: 100, width: 400, height: 300 };
		assert.equal(resizeSideThread(start, "e", { x: -2000, y: 0 }, viewport).width, MIN_WINDOW_WIDTH);
		assert.equal(resizeSideThread(start, "s", { x: 0, y: -2000 }, viewport).height, MIN_WINDOW_HEIGHT);
		const narrow = { ...start, width: 100, height: 50 };
		assert.deepEqual(resizeSideThread(narrow, "se", { x: 0, y: 0 }, viewport),
			{ x: 100, y: 100, width: 200, height: 120 });
	});

	it("every handle keeps the four untouched edges where they started", () => {
		const start: SideThreadFrame = { x: 100, y: 100, width: 400, height: 300 };
		for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const) {
			const next = resizeSideThread(start, edge, { x: 40, y: 30 }, viewport);
			assert.equal(next.x, edge.includes("w") ? 140 : 100, edge);
			assert.equal(next.x + next.width, edge.includes("w") ? 500 : edge.includes("e") ? 540 : 500, edge);
			assert.equal(next.y, edge.includes("n") ? 130 : 100, edge);
			assert.equal(next.y + next.height, edge.includes("n") ? 400 : edge.includes("s") ? 430 : 400, edge);
		}
	});
});

describe("resize keyboard bindings", () => {
	it("normalizes =, +, - and numpad variants with Ctrl+Alt and Shift", () => {
		const cases: [string, string, boolean, string, string][] = [
			["=", "Equal", false, "mod+alt+equal", "ws-grow-width"],
			["+", "Equal", true, "mod+alt+shift+equal", "ws-grow-height"],
			["-", "Minus", false, "mod+alt+minus", "ws-shrink-width"],
			["_", "Minus", true, "mod+alt+shift+minus", "ws-shrink-height"],
			["+", "NumpadAdd", false, "mod+alt+equal", "ws-grow-width"],
			["-", "NumpadSubtract", false, "mod+alt+minus", "ws-shrink-width"],
		];
		for (const [key, code, shiftKey, binding, action] of cases) {
			const actual = eventBinding(press({ key, code, ctrlKey: true, altKey: true, shiftKey }));
			assert.equal(actual, binding, `${key}/${code}`);
			assert.equal(actionForBinding(actual), action, `${key}/${code}`);
		}
	});

	it("does not change other keys or bare printable characters", () => {
		assert.equal(eventBinding(press({ key: "=", code: "Equal" })), "=");
		assert.equal(eventBinding(press({ key: "1", code: "Digit1", ctrlKey: true, altKey: true })), "mod+alt+1");
		assert.equal(eventBinding(press({ key: "w", code: "KeyW", ctrlKey: true, altKey: true })), "mod+alt+w");
	});

	it("publishes five Workspace rows with formatBinding labels", () => {
		const expected: Record<string, string> = {
			"ws-grow-width": "mod+alt+equal",
			"ws-shrink-width": "mod+alt+minus",
			"ws-grow-height": "mod+alt+shift+equal",
			"ws-shrink-height": "mod+alt+shift+minus",
			"ws-reset-size": "mod+alt+0",
		};
		for (const [id, binding] of Object.entries(expected)) {
			const def = KEYBOARD_ACTIONS.find((action) => action.id === id);
			assert.ok(def, id);
			assert.equal(def!.scope, "workspace", id);
			assert.equal(def!.binding, binding, id);
		}
		const labels = ["Ctrl+Alt+=", "Ctrl+Alt+-", "Ctrl+Alt+Shift+=", "Ctrl+Alt+Shift+-", "Ctrl+Alt+0"];
		const windows = ["⌘⌥=", "⌘⌥-", "⌘⌥⇧=", "⌘⌥⇧-", "⌘⌥0"];
		Object.values(expected).forEach((binding, index) => {
			assert.equal(formatBinding(binding), (IS_MAC ? windows : labels)[index], binding);
		});
	});
});
