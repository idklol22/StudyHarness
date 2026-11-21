import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	axisLock,
	createWheelRouterState,
	normalizeWheelDelta,
	routeHorizontalWheel,
	rowPageScroll,
	type ScrollableRect,
	type WheelRouterState,
} from "../src/core/wheel-router.ts";

const box = (id: string, scrollLeft: number, scrollWidth = 1000, clientWidth = 200): ScrollableRect => ({
	id,
	rect: { left: 0, top: 0, right: 500, bottom: 400 },
	scrollLeft,
	scrollWidth,
	clientWidth,
});

const pointer = { x: 100, y: 100 };
const fresh = (axis: WheelRouterState["axis"] = "x"): WheelRouterState => ({ axis, carryX: 0, carryY: 0 });

describe("axisLock — 2:1 and 4px thresholds", () => {
	it("locks x at exactly 4 px and at exactly 2:1", () => {
		assert.equal(axisLock(4, 0, fresh("none")), "x");
		assert.equal(axisLock(8, 4, fresh("none")), "x");
		assert.equal(axisLock(-6, 1, fresh("none")), "x");
	});

	it("does not lock x just below 4 px or just below 2:1", () => {
		assert.equal(axisLock(3, 0, fresh("none")), "none");
		assert.equal(axisLock(7, 4, fresh("none")), "none"); // 7 < 2*4
		assert.equal(axisLock(3.9, 0, fresh("none")), "none");
	});

	it("locks y at exactly 4 px / 2:1 but not just below", () => {
		assert.equal(axisLock(0, 4, fresh("none")), "y");
		assert.equal(axisLock(2, 8, fresh("none")), "y");
		assert.equal(axisLock(4, 7, fresh("none")), "none"); // 7 < 2*4
		assert.equal(axisLock(0, 3, fresh("none")), "none");
	});

	it("keeps the current axis for sub-threshold / ambiguous deltas", () => {
		assert.equal(axisLock(1, 1, fresh("x")), "x");
		assert.equal(axisLock(1, 1, fresh("y")), "y");
		assert.equal(axisLock(0, 0, fresh("none")), "none");
	});
});

describe("routeHorizontalWheel — target selection", () => {
	it("returns null for a y-locked gesture (native vertical scroll untouched)", () => {
		assert.equal(routeHorizontalWheel([box("reader", 0)], pointer, 12, fresh("y")), null);
	});

	it("an inner scroller wins while it has spare room, then chains to the row", () => {
		const inner = box("reader", 0); // 0 < 1000-200 = 800 spare to the right
		const forward = routeHorizontalWheel([inner], pointer, 10, fresh());
		assert.equal(forward?.targetId, "reader");

		const atEnd = routeHorizontalWheel([box("reader", 800)], pointer, 10, fresh());
		assert.equal(atEnd?.targetId, "row");
	});

	it("no candidate (title bar / gap / padding) routes to the row", () => {
		const routed = routeHorizontalWheel([], pointer, 10, fresh());
		assert.equal(routed?.targetId, "row");
	});

	it("a pointer outside every rect routes to the row", () => {
		const far: ScrollableRect = { ...box("reader", 0), rect: { left: 900, top: 900, right: 999, bottom: 999 } };
		const routed = routeHorizontalWheel([far], pointer, 10, fresh());
		assert.equal(routed?.targetId, "row");
	});

	it("negative delta at scrollLeft 0 chains to the row; spare room stays inner", () => {
		const start = routeHorizontalWheel([box("reader", 0)], pointer, -12, fresh());
		assert.equal(start?.targetId, "row");
		assert.equal(start?.dx, -12);

		const spare = routeHorizontalWheel([box("reader", 300)], pointer, -12, fresh());
		assert.equal(spare?.targetId, "reader");
	});

	it("takes the topmost eligible candidate (elementsFromPoint order)", () => {
		const under = box("under", 0);
		const above = box("above", 0);
		const routed = routeHorizontalWheel([above, under], pointer, 10, fresh());
		assert.equal(routed?.targetId, "above");
	});

	it("skips a candidate without spare room and uses the next one", () => {
		const atEnd = box("at-end", 800);
		const behind = box("behind", 100);
		const routed = routeHorizontalWheel([atEnd, behind], pointer, 10, fresh());
		assert.equal(routed?.targetId, "behind");
	});

	it("honours a custom row id", () => {
		const routed = routeHorizontalWheel([], pointer, 10, fresh(), "row-custom");
		assert.equal(routed?.targetId, "row-custom");
	});
});

describe("routeHorizontalWheel — carry", () => {
	it("accumulates carryX + deltaX across events and exposes the new carry", () => {
		const first = routeHorizontalWheel([], pointer, 10, fresh());
		assert.equal(first?.dx, 10);
		assert.equal(first?.state.carryX, 10);

		const second = routeHorizontalWheel([], pointer, 5, first!.state);
		assert.equal(second?.dx, 15);
		assert.equal(second?.state.carryX, 15);
	});

	it("carry resets when the caller starts a new target (zeroed carryX)", () => {
		const threaded = routeHorizontalWheel([], pointer, 10, fresh());
		const switched = routeHorizontalWheel([box("reader", 0)], pointer, 5, { ...threaded!.state, carryX: 0 });
		assert.equal(switched?.targetId, "reader");
		assert.equal(switched?.dx, 5);
		assert.equal(switched?.state.carryX, 5);
	});

	it("drops non-finite and zero deltas", () => {
		assert.equal(routeHorizontalWheel([], pointer, NaN, fresh()), null);
		assert.equal(routeHorizontalWheel([], pointer, Infinity, fresh()), null);
		assert.equal(routeHorizontalWheel([], pointer, 0, fresh()), null);
	});
});

describe("scroll amount helpers", () => {
	it("normalizes deltaMode: pixels, lines (×16), pages (×clientWidth)", () => {
		assert.equal(normalizeWheelDelta(9, 0, 800), 9);
		assert.equal(normalizeWheelDelta(2, 1, 800), 32);
		assert.equal(normalizeWheelDelta(1, 2, 800), 800);
		assert.equal(normalizeWheelDelta(NaN, 1, 800), 0);
	});

	it("keyboard paging is one window width, clamped to the row's bounds", () => {
		// row: scrollWidth 1000, clientWidth 200 → max scrollLeft 800; slot 240.
		assert.equal(rowPageScroll(0, 1000, 200, 240, 1), 240);
		assert.equal(rowPageScroll(700, 1000, 200, 240, 1), 800); // clamped at max
		assert.equal(rowPageScroll(300, 1000, 200, 240, -1), 60);
		assert.equal(rowPageScroll(10, 1000, 200, 240, -1), 0); // clamped at start
	});

	it("falls back to clientWidth when there is no measurable slot", () => {
		assert.equal(rowPageScroll(0, 1000, 200, 0, 1), 200);
		assert.equal(rowPageScroll(0, 100, 200, 500, 1), 0); // nothing to scroll
	});
});

describe("createWheelRouterState", () => {
	it("starts unlocked with no carry", () => {
		assert.deepEqual(createWheelRouterState(), { axis: "none", carryX: 0, carryY: 0 });
	});
});
