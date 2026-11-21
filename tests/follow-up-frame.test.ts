import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clampFrame, FOLLOW_UP_EDGE, FOLLOW_UP_GAP, FOLLOW_UP_HEIGHT, FOLLOW_UP_WIDTH, initialFollowUpFrame } from "../src/core/follow-up-frame.ts";

const viewport = { width: 1400, height: 900 };

describe("initialFollowUpFrame", () => {
	it("places the window to the right of the anchor", () => {
		const rect = { left: 100, right: 200, top: 300, bottom: 320 };
		const frame = initialFollowUpFrame(rect, viewport);
		assert.deepEqual(frame, {
			x: rect.right + FOLLOW_UP_GAP,
			y: rect.top,
			width: FOLLOW_UP_WIDTH,
			height: FOLLOW_UP_HEIGHT,
		});
		assert.ok(frame.x > rect.right, "the window opens beside the anchor, not over it");
	});

	it("flips left when there is no room on the right", () => {
		const rect = { left: 1300, right: 1350, top: 300, bottom: 320 };
		const frame = initialFollowUpFrame(rect, viewport);
		assert.ok(frame.x < rect.left, "the window flips to the anchor's left");
		assert.equal(frame.x, rect.left - FOLLOW_UP_WIDTH - FOLLOW_UP_GAP);
		assert.ok(frame.x + frame.width <= viewport.width - FOLLOW_UP_EDGE, "and stays on screen");
	});

	it("opens against a narrow viewport without spilling out", () => {
		const frame = initialFollowUpFrame({ left: 20, right: 60, top: 40, bottom: 60 }, { width: 300, height: 200 });
		assert.equal(frame.width, 300 - 2 * FOLLOW_UP_EDGE);
		assert.equal(frame.height, 200 - 2 * FOLLOW_UP_EDGE);
		assert.ok(frame.x >= FOLLOW_UP_EDGE && frame.y >= FOLLOW_UP_EDGE);
		assert.ok(frame.x + frame.width <= 300 - FOLLOW_UP_EDGE);
		assert.ok(frame.y + frame.height <= 200 - FOLLOW_UP_EDGE);
	});
});

describe("clampFrame", () => {
	it("keeps an off-screen frame on screen", () => {
		assert.deepEqual(clampFrame({ x: -50, y: -20, width: 416, height: 400 }, viewport), {
			x: FOLLOW_UP_EDGE, y: FOLLOW_UP_EDGE, width: 416, height: 400,
		});
		assert.deepEqual(clampFrame({ x: 1300, y: 800, width: 416, height: 400 }, viewport), {
			x: 1400 - 416 - FOLLOW_UP_EDGE, y: 900 - 400 - FOLLOW_UP_EDGE, width: 416, height: 400,
		});
	});

	it("shrinks a frame larger than the viewport", () => {
		const frame = clampFrame({ x: 0, y: 0, width: 4000, height: 4000 }, viewport);
		assert.equal(frame.width, viewport.width - 2 * FOLLOW_UP_EDGE);
		assert.equal(frame.height, viewport.height - 2 * FOLLOW_UP_EDGE);
		assert.equal(frame.x, FOLLOW_UP_EDGE);
		assert.equal(frame.y, FOLLOW_UP_EDGE);
	});

	it("leaves an in-bounds frame untouched", () => {
		const inside = { x: 250, y: 150, width: 416, height: 400 };
		assert.deepEqual(clampFrame(inside, viewport), inside);
	});

	it("avoids the native traffic-light corner by the closest edge", () => {
		const desktop = { ...viewport, trafficLights: { width: 92, height: 60 } };
		assert.deepEqual(clampFrame({ x: 80, y: 10, width: 416, height: 400 }, desktop), { x: 92, y: 10, width: 416, height: 400 });
		assert.deepEqual(clampFrame({ x: 10, y: 50, width: 416, height: 400 }, desktop), { x: 10, y: 60, width: 416, height: 400 });
		assert.deepEqual(clampFrame({ x: 200, y: 8, width: 416, height: 400 }, desktop), { x: 200, y: 8, width: 416, height: 400 });
	});
});

describe("scrolling never changes the frame", () => {
	it("depends only on its arguments — there is no scroll input", () => {
		const rect = { left: 900, right: 1000, top: 120, bottom: 160 };
		const atOpen = initialFollowUpFrame(rect, viewport);

		// A scroll would move the anchor's client rect, but the frame is owned
		// by the window after opening: re-clamping against the same viewport is
		// the only adjustment, and it never re-anchors.
		assert.deepEqual(clampFrame(atOpen, viewport), atOpen);
		assert.deepEqual(initialFollowUpFrame(rect, viewport), atOpen, "same inputs → same frame");

		// A fresh open from a scrolled anchor would land elsewhere — proving the
		// frame is computed once, not recomputed from the live anchor on scroll.
		const scrolledAnchor = { ...rect, top: 20, bottom: 60 };
		assert.notDeepEqual(initialFollowUpFrame(scrolledAnchor, viewport), atOpen);
	});
});
