/**
 * T33 — the one two-finger horizontal wheel router (pure, browser-safe).
 *
 * A single non-passive listener lives on the workspace host (see
 * components/workspace.tsx); this module holds only the geometry/decision
 * logic: axis lock, "which box is under the pointer", and the accumulated
 * `dx` that the host applies in one requestAnimationFrame.
 *
 * The host owns the timer-based parts of `carry` (reset after 180 ms idle) and
 * the target-switch reset, because only it knows the previous target. Pass a
 * state with `carryX: 0` to start a fresh target's accumulation.
 */

export interface ScrollableRect {
	id: string;
	rect: { left: number; top: number; right: number; bottom: number };
	scrollLeft: number;
	scrollWidth: number;
	clientWidth: number;
}

export interface WheelRouterState {
	axis: "none" | "x" | "y";
	carryX: number;
	carryY: number;
}

export interface WheelRoute {
	targetId: string;
	dx: number;
	state: WheelRouterState;
}

/** A direction is only committed once one axis dominates by 2:1 AND clears
 *  4 px; below that the gesture keeps the axis it already had. */
const AXIS_RATIO = 2;
const AXIS_MIN = 4;

export function createWheelRouterState(): WheelRouterState {
	return { axis: "none", carryX: 0, carryY: 0 };
}

/** Commit an axis for this gesture. Ties/sub-threshold deltas keep the current
 *  axis (including the initial "none"). */
export function axisLock(dx: number, dy: number, state: WheelRouterState): "x" | "y" | "none" {
	const ax = Math.abs(dx);
	const ay = Math.abs(dy);
	if (ax >= AXIS_RATIO * ay && ax >= AXIS_MIN) return "x";
	if (ay >= AXIS_RATIO * ax && ay >= AXIS_MIN) return "y";
	return state.axis;
}

/** The topmost `[data-swipe-x]` candidate that contains the pointer and still
 *  has spare room in the delta direction. `candidates` arrive in
 *  `elementsFromPoint` order (topmost first), so the first hit is the
 *  innermost/topmost eligible box. Falls back to the tiling row. */
export function pickHorizontalTarget(
	candidates: readonly ScrollableRect[],
	pointer: { x: number; y: number },
	deltaX: number,
	rowId = "row",
): string {
	for (const candidate of candidates) {
		const { left, top, right, bottom } = candidate.rect;
		if (pointer.x < left || pointer.x > right || pointer.y < top || pointer.y > bottom) continue;
		const maxScroll = candidate.scrollWidth - candidate.clientWidth;
		const spare = deltaX > 0 ? candidate.scrollLeft < maxScroll : candidate.scrollLeft > 0;
		if (!spare) continue;
		return candidate.id;
	}
	return rowId;
}

/**
 * Route one horizontal wheel step. A y-locked gesture returns `null` so the
 * browser keeps its native vertical scroll; an x-locked gesture uses only
 * `deltaX`.
 *
 * `dx` is the accumulated `carryX + deltaX` so the caller can apply the whole
 * gesture in a single rAF. The returned state carries that same value forward
 * as `carryX`; the caller zeroes it after applying, on a target switch, and
 * after 180 ms idle.
 */
export function routeHorizontalWheel(
	candidates: readonly ScrollableRect[],
	pointer: { x: number; y: number },
	deltaX: number,
	state: WheelRouterState,
	rowId = "row",
): WheelRoute | null {
	if (state.axis === "y") return null;
	if (!Number.isFinite(deltaX) || deltaX === 0) return null;
	const targetId = pickHorizontalTarget(candidates, pointer, deltaX, rowId);
	const dx = state.carryX + deltaX;
	return { targetId, dx, state: { ...state, carryX: dx } };
}

/** Normalize a wheel delta by `deltaMode` into pixels: line mode (1) is 16 px,
 *  page mode (2) is one client width. Non-finite input drops to zero. */
export function normalizeWheelDelta(delta: number, deltaMode: number, clientWidth: number): number {
	if (!Number.isFinite(delta)) return 0;
	const factor = deltaMode === 1 ? 16 : deltaMode === 2 ? clientWidth : 1;
	return delta * factor;
}

/** One window-width page step for keyboard row paging, clamped to the row's
 *  scrollable bounds. `windowWidth` is the measured width of the first slot. */
export function rowPageScroll(
	scrollLeft: number,
	scrollWidth: number,
	clientWidth: number,
	windowWidth: number,
	direction: 1 | -1,
): number {
	const max = Math.max(0, scrollWidth - clientWidth);
	const measured = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : clientWidth;
	const step = Math.max(0, Math.min(measured, max));
	const target = scrollLeft + direction * step;
	return Math.max(0, Math.min(max, Number.isFinite(target) ? target : scrollLeft));
}
