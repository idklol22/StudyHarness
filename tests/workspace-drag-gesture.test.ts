/**
 * T45 — the held-button gesture gate is pure: a drag session is armed by
 * pointerdown, only advances while the primary button is held, and needs a
 * ~5 px travel before it can place anything. No DOM, no React, no mutation.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DRAG_MOVE_THRESHOLD, FLOAT_SNAP_MARGIN, beginDragGesture, dragMoveState, endDragGesture,
	snapEdgeForDrag, type DragGesture,
} from "../src/core/workspace.ts";

const at = { x: 100, y: 200 };
const fresh = (): DragGesture => ({ origin: { ...at }, active: true, started: false });

describe("drag gesture session — held-button gate", () => {
	it("a null or inactive gesture is never accepted and leaves no gesture", () => {
		assert.deepEqual(dragMoveState(null, { x: 300, y: 200, buttons: 1 }), { gesture: null, accepted: false });
		const inactive: DragGesture = { origin: { ...at }, active: false, started: true };
		assert.deepEqual(dragMoveState(inactive, { x: 300, y: 200, buttons: 1 }), { gesture: null, accepted: false });
	});

	it("buttons 0 and 2 cancel an armed session; a later held move cannot resume it", () => {
		const armed = beginDragGesture(at);
		assert.deepEqual(armed, { origin: { x: 100, y: 200 }, active: true, started: false });
		assert.notEqual(armed.origin, at, "the origin is copied, never aliased");

		for (const buttons of [0, 2]) {
			const cancelled = dragMoveState(armed, { x: 300, y: 200, buttons });
			assert.deepEqual(cancelled, { gesture: null, accepted: false });
			assert.deepEqual(dragMoveState(cancelled.gesture, { x: 300, y: 200, buttons: 1 }),
				{ gesture: null, accepted: false }, "cancelled sessions cannot be resumed");
		}
	});

	it("4 px stays a click, 5 px starts the drag, and later held moves stay accepted", () => {
		assert.equal(DRAG_MOVE_THRESHOLD, 5);
		const armed = beginDragGesture(at);

		const short = dragMoveState(armed, { x: 104, y: 200, buttons: 1 });
		assert.equal(short.accepted, false);
		assert.equal(short.gesture, armed, "the unchanged gesture object is returned");
		assert.equal(armed.started, false, "a click never marks the gesture started");

		const started = dragMoveState(armed, { x: 105, y: 200, buttons: 1 });
		assert.equal(started.accepted, true);
		assert.equal(started.gesture?.started, true);
		assert.equal(armed.started, false, "the input gesture is not mutated");

		const later = dragMoveState(started.gesture, { x: 130, y: 200, buttons: 1 });
		assert.equal(later.accepted, true);
		assert.equal(later.gesture?.started, true);
	});

	it("frozen inputs are safe and unchanged", () => {
		const gesture = fresh();
		Object.freeze(gesture.origin);
		Object.freeze(gesture);
		const move = Object.freeze({ x: 108, y: 200, buttons: 1 });
		const snapshot = JSON.stringify(gesture);

		const result = dragMoveState(gesture, move);
		assert.deepEqual(result.gesture, { origin: { x: 100, y: 200 }, active: true, started: true });
		assert.equal(JSON.stringify(gesture), snapshot);
		assert.equal(JSON.stringify(move), '{"x":108,"y":200,"buttons":1}');
	});

	it("buttons 3 (primary + secondary) counts as held; end() is null", () => {
		assert.equal(dragMoveState(fresh(), { x: 110, y: 200, buttons: 3 }).accepted, true);
		assert.equal(dragMoveState(fresh(), { x: 110, y: 200, buttons: 1 | 2 }).accepted, true);
		assert.equal(endDragGesture(), null);
	});
});

describe("floating drags snap only onto the top edge", () => {
	const area = { left: 100, top: 50, width: 1000, height: 600 };
	const midX = 600;
	const midY = 350;
	const floating = (point: { x: number; y: number }, shift = false) =>
		snapEdgeForDrag(point, area, shift, FLOAT_SNAP_MARGIN, true);

	it("left, right and bottom return null; top returns top", () => {
		assert.equal(floating({ x: 123, y: midY }), null, "left edge stays floating");
		assert.equal(floating({ x: 1077, y: midY }), null, "right edge stays floating");
		assert.equal(floating({ x: midX, y: 627 }), null, "bottom edge stays floating");
		assert.equal(floating({ x: midX, y: 73 }), "top", "top bar snaps");
		assert.equal(floating({ x: midX, y: 75 }), null, "just outside the top band");
	});

	it("Shift still disables snapping, and docked drags keep every edge", () => {
		assert.equal(floating({ x: midX, y: 73 }, true), null, "Shift suppresses the top snap");
		assert.equal(snapEdgeForDrag({ x: 123, y: midY }, area, false), "left", "docked default unchanged");
		assert.equal(snapEdgeForDrag({ x: 1077, y: midY }, area, false), "right");
		assert.equal(snapEdgeForDrag({ x: midX, y: 627 }, area, false), "bottom");
	});
});
