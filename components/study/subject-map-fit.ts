/**
 * Pure fit math for the 2D subject map. Mirrors `fitTransform` in
 * components/graph-canvas.ts but returns the graph-space centre + zoom that
 * force-graph's `centerAt`/`zoom` want, instead of a canvas transform. Kept
 * DOM/canvas-free on purpose so the off-origin bbox case is testable
 * (tests/subject-map-fit.test.ts).
 */
import { FIT_ZOOM_MAX } from "@/components/pan-zoom";

/** The bbox shape returned by force-graph's `getGraphBbox()`. */
export interface Bbox2 { x: [number, number]; y: [number, number] }

/** The camera values applied to a force-graph instance. */
export interface FitView { zoom: number; centerX: number; centerY: number }

/**
 * Frame a bbox in a w×h viewport with `padding` pixels of breathing room.
 * Returns null when there is nothing to frame or the viewport cannot fit
 * (including any non-finite input) — callers must not consume their one-shot
 * fit guard on such a result.
 */
export function fitView(
	bbox: Bbox2 | null,
	width: number,
	height: number,
	padding: number,
): FitView | null {
	if (!bbox) return null;
	if (![width, height, padding, bbox.x[0], bbox.x[1], bbox.y[0], bbox.y[1]].every(Number.isFinite)) return null;
	if (width <= 2 * padding || height <= 2 * padding) return null;

	const dx = Math.max(1, bbox.x[1] - bbox.x[0]);
	const dy = Math.max(1, bbox.y[1] - bbox.y[0]);
	const zoom = Math.max(0.02, Math.min((width - 2 * padding) / dx, (height - 2 * padding) / dy, FIT_ZOOM_MAX));
	return {
		zoom,
		centerX: (bbox.x[0] + bbox.x[1]) / 2,
		centerY: (bbox.y[0] + bbox.y[1]) / 2,
	};
}
