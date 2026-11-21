/**
 * Pure geometry for follow-up windows (T29).
 *
 * The anchor rect is consulted exactly once, when a window opens. After that
 * the frame is the window's own state: nothing here reads scroll position, so
 * scrolling the chat can never drag an open follow-up away. T34 removed the
 * later window-resize re-clamp: these helpers are the ONE-TIME opening path.
 *
 * Browser-safe: no DOM access at import time, no node builtins. The types are
 * structural matches for the components layer's `SideThreadFrame` /
 * `SideThreadViewport` so a core module never has to import from `components/`.
 */

/** The anchor's client rectangle, as returned by `getBoundingClientRect`. */
export interface FollowUpRect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface FollowUpViewport {
	width: number;
	height: number;
	/** CSS-coordinate dimensions, already divided by Electron's zoom. */
	trafficLights?: { width: number; height: number };
}

export interface FollowUpFrame {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** 26rem, the follow-up's width beside a passage; 400px is its default height. */
export const FOLLOW_UP_WIDTH = 416;
export const FOLLOW_UP_HEIGHT = 400;
export const FOLLOW_UP_EDGE = 8;
export const FOLLOW_UP_GAP = 8;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(value, max));
}

/**
 * Keep a frame fully on screen. Oversized frames are shrunk to the viewport
 * first; the top-left corner of an Electron window (native traffic lights) is
 * excluded by nudging to the closest valid edge, never by reserving a strip.
 */
export function clampFrame(frame: FollowUpFrame, viewport: FollowUpViewport): FollowUpFrame {
	const width = Math.max(0, Math.min(frame.width, viewport.width - 2 * FOLLOW_UP_EDGE));
	const height = Math.max(0, Math.min(frame.height, viewport.height - 2 * FOLLOW_UP_EDGE));
	const maxX = Math.max(FOLLOW_UP_EDGE, viewport.width - width - FOLLOW_UP_EDGE);
	const maxY = Math.max(FOLLOW_UP_EDGE, viewport.height - height - FOLLOW_UP_EDGE);
	let x = clamp(frame.x, FOLLOW_UP_EDGE, maxX);
	let y = clamp(frame.y, FOLLOW_UP_EDGE, maxY);
	const corner = viewport.trafficLights;
	if (corner && x < corner.width && y < corner.height) {
		const canRight = corner.width <= maxX;
		const canBelow = corner.height <= maxY;
		if (canRight && (!canBelow || corner.width - x < corner.height - y)) x = corner.width;
		else if (canBelow) y = corner.height;
	}
	return { x, y, width, height };
}

/**
 * The one-time opening frame: sit to the right of the anchor, flip to its left
 * when there is no room, and clamp into the viewport. There is no scroll input
 * on purpose — this is called once, when the window opens, and never again.
 */
export function initialFollowUpFrame(anchorRect: FollowUpRect, viewport: FollowUpViewport): FollowUpFrame {
	const width = Math.max(0, Math.min(FOLLOW_UP_WIDTH, viewport.width - 2 * FOLLOW_UP_EDGE));
	const height = Math.max(0, Math.min(FOLLOW_UP_HEIGHT, viewport.height - 2 * FOLLOW_UP_EDGE));
	const right = anchorRect.right + FOLLOW_UP_GAP;
	const x = right + width <= viewport.width - FOLLOW_UP_EDGE ? right : anchorRect.left - width - FOLLOW_UP_GAP;
	return clampFrame({ x, y: anchorRect.top, width, height }, viewport);
}
