/**
 * Pure camera math for the 2D subject map (owner 2026-11-20).
 *
 * The camera is the force-graph pair `{ zoom, centerX, centerY }`: `zoom` is
 * `g.zoom()`, and `(centerX, centerY)` is the graph coordinate at the centre
 * of the viewport (`g.centerAt()`). Keeping this DOM/canvas-free lets the
 * cursor/pinch anchoring be pinned by tests/subject-map-zoom.test.ts.
 *
 * Screen-to-graph (and back), for a viewport of `w × h`:
 *   graph = centre + (screen - size/2) / zoom
 *   screen = size/2 + (graph - centre) * zoom
 */
import { ZOOM_MAX } from "@/components/pan-zoom";

/** Absolute floor, used only when there is no usable bbox to fit. */
export const MAP_ZOOM_MIN = 0.05;
/** Button/keyboard zoom factor; zooming out uses its reciprocal. */
export const ZOOM_STEP = 1.25;

export interface MapCamera {
	zoom: number;
	centerX: number;
	centerY: number;
}

export interface MapSize {
	w: number;
	h: number;
}

export interface MapPoint {
	x: number;
	y: number;
}

function validCamera(c: MapCamera): boolean {
	return Number.isFinite(c.zoom) && c.zoom > 0 && Number.isFinite(c.centerX) && Number.isFinite(c.centerY);
}

/** Clamp `value` to the inclusive `[low, high]` range. Assumes finite inputs;
 *  callers validate theirs first. Exposed for focus zoom composition. */
export function clamp(value: number, low: number, high: number): number {
	return Math.min(Math.max(value, low), high);
}

function validPoint(p: MapPoint): boolean {
	return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function validSize(s: MapSize): boolean {
	return Number.isFinite(s.w) && s.w > 0 && Number.isFinite(s.h) && s.h > 0;
}

/**
 * Zoom by `factor` while keeping the graph point under `focus` (viewport
 * coordinates) visually fixed. `k` is clamped to [floor, ceiling]; a no-op
 * clamp or a factor of 1 returns the very same object. Invalid input returns
 * the input camera unchanged.
 */
export function zoomAtPoint(
	c: MapCamera,
	factor: number,
	focus: MapPoint,
	size: MapSize,
	floor: number,
	ceiling = ZOOM_MAX,
): MapCamera {
	if (
		!validCamera(c) || !Number.isFinite(factor) || factor <= 0 ||
		!validPoint(focus) || !validSize(size) ||
		!Number.isFinite(floor) || !Number.isFinite(ceiling)
	) return c;

	const k = Math.min(Math.max(c.zoom * factor, floor), ceiling);
	if (k === c.zoom) return c; // factor 1, or a no-op clamp: identity

	const dx = focus.x - size.w / 2;
	const dy = focus.y - size.h / 2;
	// The graph point under `focus` before the zoom.
	const gx = c.centerX + dx / c.zoom;
	const gy = c.centerY + dy / c.zoom;
	// Put that same graph point back under `focus` at the new zoom.
	return { zoom: k, centerX: gx - dx / k, centerY: gy - dy / k };
}

/**
 * Pinch: the distance ratio is the zoom factor, anchored at the gesture
 * midpoint. Non-positive or non-finite distances are invalid (no-op).
 */
export function zoomByPinch(
	c: MapCamera,
	prevDistance: number,
	nextDistance: number,
	mid: MapPoint,
	size: MapSize,
	floor: number,
	ceiling = ZOOM_MAX,
): MapCamera {
	if (
		!Number.isFinite(prevDistance) || !Number.isFinite(nextDistance) ||
		prevDistance <= 0 || nextDistance <= 0
	) return c;
	return zoomAtPoint(c, nextDistance / prevDistance, mid, size, floor, ceiling);
}

/**
 * Normalise a wheel event's delta to pixels (line/page deltaModes), cap it to
 * ±120 so one notch cannot teleport the camera, and map it to a multiplicative
 * factor. Returns 1 (identity) for non-finite input.
 */
export function wheelFactor(deltaY: number, deltaMode: number, viewportHeight: number): number {
	if (!Number.isFinite(deltaY) || !Number.isFinite(deltaMode) || !Number.isFinite(viewportHeight)) return 1;
	const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * viewportHeight : deltaY;
	if (!Number.isFinite(px)) return 1;
	const clamped = Math.max(-120, Math.min(120, px));
	return Math.exp(-clamped * 0.002);
}

/**
 * After a genuine resize, keep the graph centre and clamp the zoom to the
 * new fit floor — never re-fit, so a learner's own pan/zoom survives. The
 * `from` size is checked for validity but does not enter the math.
 */
export function cameraForResize(c: MapCamera, from: MapSize, to: MapSize, floorForTo: number): MapCamera {
	if (!validCamera(c) || !validSize(from) || !validSize(to) || !Number.isFinite(floorForTo)) return c;
	const zoom = Math.max(c.zoom, floorForTo);
	if (zoom === c.zoom) return c;
	return { zoom, centerX: c.centerX, centerY: c.centerY };
}
