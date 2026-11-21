import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FLOAT_SNAP_MARGIN, SNAP_MARGIN,
	assertWorkspaceInvariant, duplicateWorkspaceIds, emptyWorkspaceLayout,
	parseWorkspaceLayout, previewRect, serializeWorkspaceLayout, snapEdge,
	snapEdgeForDrag, workspaceReducer,
	type Frame, type SnapEdge, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const area = { left: 100, top: 50, width: 1000, height: 600 };
const midY = 350;
const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });

function layout(floating: Record<string, Frame>, focusedId: string | null = null, zOrder?: string[]): WorkspaceLayout {
	return { columns: [], floating, focusedId, collapsed: {}, ...(zOrder ? { zOrder } : {}) };
}
function countId(current: WorkspaceLayout, id: string): number {
	let count = 0;
	for (const column of current.columns) {
		for (const slot of column.slots ?? column.windows.map((window) => [window])) {
			for (const window of slot) if (window === id) count++;
		}
	}
	if (id in current.floating) count++;
	return count;
}

type Drop =
	| { kind: "dock"; edge: SnapEdge; columnId?: string; width: number }
	| { kind: "move"; columnId: string; index: number }
	| { kind: "undock"; frame: Frame };
type Move = { clientX: number; clientY: number; shiftKey: boolean };
const offset = { x: 25, y: 15 };

/** The three-way decision of `startDrag`, expressed with the pure core seam. */
function decideDrop(at: Move, start: Frame): Drop {
	const detected = snapEdgeForDrag(at, area, at.shiftKey, FLOAT_SNAP_MARGIN);
	if (detected) return { kind: "dock", edge: detected, width: start.width };
	const inside = at.clientX >= area.left && at.clientX <= area.left + area.width
		&& at.clientY >= area.top && at.clientY <= area.top + area.height;
	if (!at.shiftKey && inside) return { kind: "move", columnId: "col-a", index: 0 };
	return { kind: "undock", frame: { x: at.clientX - offset.x, y: at.clientY - offset.y, width: start.width, height: start.height } };
}
function commitDrop(current: WorkspaceLayout, id: string, drop: Drop): WorkspaceLayout {
	if (drop.kind === "dock") return workspaceReducer(current, { type: "dock", id, edge: drop.edge, width: drop.width, columnId: drop.columnId });
	if (drop.kind === "move") return workspaceReducer(current, { type: "move", id, columnId: drop.columnId, index: drop.index });
	return workspaceReducer(current, { type: "undock", id, frame: drop.frame });
}
function simulate(current: WorkspaceLayout, id: string, start: Frame, moves: readonly Move[], cancelled: boolean) {
	let drop: Drop = { kind: "undock", frame: start };
	for (const at of moves) drop = decideDrop(at, start);
	return { drop, layout: cancelled ? current : commitDrop(current, id, drop) };
}
function undockFrame(drop: Drop): Frame {
	assert.equal(drop.kind, "undock");
	return (drop as Extract<Drop, { kind: "undock" }>).frame;
}

describe("snapEdgeForDrag", () => {
	it("uses a 24px band without changing snapEdge's 48px default", () => {
		assert.equal(FLOAT_SNAP_MARGIN, 24);
		assert.equal(SNAP_MARGIN, 48);
		assert.equal(snapEdge({ x: 140, y: midY }, area), "left", "snapEdge still uses 48px");
		assert.equal(snapEdgeForDrag({ x: 140, y: midY }, area, false), null, "the drag band is 24px");
		assert.equal(snapEdgeForDrag({ x: 140, y: midY }, area, false, 48), "left");
	});

	it("snaps at 23 and 24px, but not 25px, from every edge", () => {
		assert.equal(snapEdgeForDrag({ x: 123, y: midY }, area, false), "left");
		assert.equal(snapEdgeForDrag({ x: 124, y: midY }, area, false), "left");
		assert.equal(snapEdgeForDrag({ x: 125, y: midY }, area, false), null);

		assert.equal(snapEdgeForDrag({ x: 1077, y: midY }, area, false), "right");
		assert.equal(snapEdgeForDrag({ x: 1076, y: midY }, area, false), "right");
		assert.equal(snapEdgeForDrag({ x: 1075, y: midY }, area, false), null);

		assert.equal(snapEdgeForDrag({ x: 600, y: 73 }, area, false), "top");
		assert.equal(snapEdgeForDrag({ x: 600, y: 74 }, area, false), "top");
		assert.equal(snapEdgeForDrag({ x: 600, y: 75 }, area, false), null);

		assert.equal(snapEdgeForDrag({ x: 600, y: 627 }, area, false), "bottom");
		assert.equal(snapEdgeForDrag({ x: 600, y: 626 }, area, false), "bottom");
		assert.equal(snapEdgeForDrag({ x: 600, y: 625 }, area, false), null);
	});

	it("is null with Shift held, outside the board, and at the exact corners", () => {
		assert.equal(snapEdgeForDrag({ x: 101, y: 51 }, area, true), null);
		assert.equal(snapEdgeForDrag({ x: 123, y: midY }, area, true), null);
		assert.equal(snapEdgeForDrag({ x: 99, y: midY }, area, false), null);
		assert.equal(snapEdgeForDrag({ x: 1201, y: midY }, area, false), null);
		assert.equal(snapEdgeForDrag({ x: 600, y: 40 }, area, false), null);
		assert.equal(snapEdgeForDrag({ x: 600, y: 660 }, area, false), null);
	});

	it("accepts clientX/clientY points and an explicit margin", () => {
		assert.equal(snapEdgeForDrag({ clientX: 123, clientY: midY }, area, false), "left");
		assert.equal(snapEdgeForDrag({ clientX: 148, clientY: midY }, area, false, 48), "left");
	});

	it("drives preview gating directly: no edge means no preview", () => {
		const previewFor = (at: { x: number; y: number }, shift: boolean) => {
			const edge = snapEdgeForDrag(at, area, shift);
			return edge ? previewRect(edge, area) : null;
		};
		assert.deepEqual(previewFor({ x: 124, y: midY }, false), previewRect("left", area));
		assert.equal(previewFor({ x: 125, y: midY }, false), null);
		assert.equal(previewFor({ x: 124, y: midY }, true), null, "Shift suppresses the preview inside the band");
		assert.equal(previewFor({ x: 600, y: 620 }, false), null, "outside the 24px bottom band");
		assert.deepEqual(previewFor({ x: 600, y: 626 }, false), previewRect("bottom", area));
	});
});

describe("free floating drop", () => {
	const start: Frame = { x: 80, y: 90, width: 900, height: 300 }; // wider than an 800px viewport
	const base = workspaceReducer(emptyWorkspaceLayout(), { type: "undock", id: "chat:wide", frame: start });
	const moves: Move[] = [
		{ clientX: 500, clientY: 300, shiftKey: false }, // over the board, no edge → move
		{ clientX: 105, clientY: midY, shiftKey: false }, // in the left band → dock
		{ clientX: 105, clientY: midY, shiftKey: true },  // Shift mid-drag → free drop
		{ clientX: -40, clientY: 20, shiftKey: false },   // outside the board → free drop
	];

	it("lands on pointer minus grab offset, with no viewport clamp or rounding", () => {
		const { drop, layout: dropped } = simulate(base, "chat:wide", start, moves, false);
		const expected = { x: -40 - offset.x, y: 20 - offset.y, width: start.width, height: start.height };
		assert.deepEqual(undockFrame(drop), expected);
		assert.deepEqual(dropped.floating["chat:wide"], expected);
		assert.equal(expected.x < 0, true, "negative x survives");
		assert.equal(expected.width > 800, true, "oversized width survives");
		const roundTrip = parseWorkspaceLayout(serializeWorkspaceLayout(dropped))!;
		assert.deepEqual(roundTrip.floating["chat:wide"], expected, "persistence does not re-clamp");
	});

	it("Shift inside the snap band still produces an exact free frame", () => {
		const shiftDrop = decideDrop({ clientX: 123, clientY: midY, shiftKey: true }, start);
		assert.deepEqual(undockFrame(shiftDrop), { x: 98, y: midY - offset.y, width: start.width, height: start.height });
		// Releasing Shift at the same spot re-evaluates to a snap on the next move.
		const released = decideDrop({ clientX: 123, clientY: midY, shiftKey: false }, start);
		assert.equal(released.kind, "dock");
		assert.equal((released as Extract<Drop, { kind: "dock" }>).edge, "left");
	});

	it("pointercancel clears drag state without changing the layout", () => {
		const snapshot = JSON.stringify(base);
		const cancelled = simulate(base, "chat:wide", start, moves, true);
		assert.equal(cancelled.layout, base);
		assert.deepEqual(cancelled.layout.floating["chat:wide"], start);
		assert.equal(JSON.stringify(base), snapshot, "input unchanged");
	});
});

describe("bringToFront", () => {
	it("moves the id to the end of zOrder and floating insertion order without touching frames", () => {
		const a = frame(1, 2, 300, 200);
		const b = frame(3, 4, 310, 210);
		const c = frame(5, 6, 320, 220);
		const start = layout({ "chat:a": a, "chat:b": b, "chat:c": c }, "chat:a", ["chat:a", "chat:b", "chat:c"]);
		const snapshot = JSON.stringify(start);

		const next = workspaceReducer(start, { type: "bringToFront", id: "chat:b" });
		assert.deepEqual(next.zOrder, ["chat:a", "chat:c", "chat:b"]);
		assert.deepEqual(Object.keys(next.floating), ["chat:a", "chat:c", "chat:b"]);
		assert.equal(next.focusedId, "chat:b");
		assert.deepEqual(next.floating, { "chat:a": a, "chat:c": c, "chat:b": b });
		assert.doesNotThrow(() => assertWorkspaceInvariant(next));
		assert.deepEqual(duplicateWorkspaceIds(next), []);
		assert.equal(JSON.stringify(start), snapshot, "input unchanged");

		const again = workspaceReducer(next, { type: "bringToFront", id: "chat:b" });
		assert.deepEqual(again.zOrder, ["chat:a", "chat:c", "chat:b"]);
		assert.equal(countId(again, "chat:b"), 1, "raising twice does not insert twice");
	});

	it("raises a docked id once and leaves a single copy", () => {
		const docked = workspaceReducer(emptyWorkspaceLayout(), { type: "dock", id: "chat:dock", edge: "right" });
		const raised = workspaceReducer(docked, { type: "bringToFront", id: "chat:dock" });
		assert.equal(countId(raised, "chat:dock"), 1);
		assert.deepEqual(raised.zOrder, ["chat:dock"]);
		assert.equal(raised.focusedId, "chat:dock");
		assert.doesNotThrow(() => assertWorkspaceInvariant(raised));
	});
});

describe("dock → float → dock", () => {
	it("keeps exactly one copy of the id and clears the floating frame", () => {
		let current = workspaceReducer(emptyWorkspaceLayout(), { type: "dock", id: "chat:cycle", edge: "right" });
		assert.equal(countId(current, "chat:cycle"), 1);
		assert.deepEqual(current.floating, {});

		const exact = frame(-25, 7, 900, 300);
		current = workspaceReducer(current, { type: "undock", id: "chat:cycle", frame: exact });
		assert.equal(countId(current, "chat:cycle"), 1);
		assert.deepEqual(current.floating["chat:cycle"], exact);

		current = workspaceReducer(current, { type: "dock", id: "chat:cycle", edge: "left", width: 420 });
		assert.equal(countId(current, "chat:cycle"), 1);
		assert.deepEqual(current.floating, {});
		assert.equal(current.columns[0]?.width, 420);
		assert.deepEqual(duplicateWorkspaceIds(current), []);
		assert.doesNotThrow(() => assertWorkspaceInvariant(current));
	});
});
