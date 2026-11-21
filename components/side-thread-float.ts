/** Anchored, dragged, and resized floating companion geometry. Only the
 * macOS native-controls corner is excluded; ordinary browser placement
 * and the rest of the desktop's top edge remain available. */
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "@/src/core";
import { computeMenuPlacement } from "./menu-shell";

type Rect = { left: number; right: number; top: number; bottom: number };
export type SideThreadViewport = {
	width: number; height: number;
	/** CSS-coordinate dimensions, already divided by Electron's zoom. */
	trafficLights?: { width: number; height: number };
};

/** 26rem, the popover's width beside a passage. */
export const SIDE_THREAD_WIDTH = 416;
export const EDGE = 8;
const GAP = 8;
const CAP_VH = 0.6;

export interface SideThreadPlacement {
	style: { left: number; width: number; top?: number; bottom?: number };
	maxHeight: number;
}

/** A full-width panel cannot sit beside the native controls, so leave
 * enough vertical room to fit below them, even after a window shrink. */
function fitHeight(height: number, width: number, viewport: SideThreadViewport): number {
	const corner = viewport.trafficLights;
	const top = corner && width > viewport.width - corner.width - EDGE ? Math.max(EDGE, corner.height) : EDGE;
	return Math.max(0, Math.min(height, viewport.height - top - EDGE));
}

/** T34/T37: a workspace-owned frame is persisted exactly as dropped — a
 *  window may be larger than the viewport or partly off-screen. This used to
 *  clamp a dragged frame inside the viewport; it is now the identity. The
 *  one-time T29 opening placement keeps its own `initialFollowUpFrame` /
 *  `clampFrame` path in core and is deliberately unaffected. */
export function clampDragged(at: { x: number; y: number }, _size: { width: number; height: number }, _viewport: SideThreadViewport): { x: number; y: number } {
	return { x: at.x, y: at.y };
}

export function fitSideThreadFrame(frame: { x: number; y: number; height: number }, width: number, viewport: SideThreadViewport): { x: number; y: number; height: number } {
	const height = fitHeight(frame.height, width, viewport);
	return { ...clampDragged(frame, { width, height }, viewport), height };
}

function clearTrafficLights(placement: SideThreadPlacement, contentHeight: number, viewport: SideThreadViewport): SideThreadPlacement {
	if (!viewport.trafficLights) return placement;
	const { style } = placement;
	const maxHeight = fitHeight(placement.maxHeight, style.width, viewport);
	const height = Math.min(Math.max(0, contentHeight), maxHeight);
	const top = style.top ?? viewport.height - (style.bottom ?? 0) - height;
	const at = clampDragged({ x: style.left, y: top }, { width: style.width, height }, viewport);
	if (at.x === style.left && at.y === top) return { style, maxHeight };
	return { style: { left: at.x, top: at.y, width: style.width }, maxHeight: Math.min(maxHeight, viewport.height - at.y - EDGE) };
}

export function placeSideThread({ kind, rect, viewport, contentHeight }: {
	kind: "composer" | "rect";
	rect: Rect;
	viewport: SideThreadViewport;
	contentHeight: number;
}): SideThreadPlacement {
	if (kind === "composer") {
		return clearTrafficLights({
			style: { left: rect.left, width: rect.right - rect.left, bottom: viewport.height - rect.top + GAP },
			maxHeight: Math.min(CAP_VH * viewport.height, rect.top - GAP - EDGE),
		}, contentHeight, viewport);
	}
	const width = Math.min(SIDE_THREAD_WIDTH, viewport.width - 2 * EDGE);
	const placed = computeMenuPlacement(rect, viewport, contentHeight, "down", "right");
	const right = (placed.style.right as number | undefined) ?? 0;
	const left = Math.max(EDGE, Math.min(viewport.width - right - width, viewport.width - width - EDGE));
	return clearTrafficLights({
		style: {
			left,
			width,
			...(placed.side === "down" ? { top: placed.style.top as number } : { bottom: placed.style.bottom as number }),
		},
		maxHeight: placed.maxHeight,
	}, contentHeight, viewport);
}

/** The smallest height vertical resizing allows when it fits. */
export const SIDE_THREAD_MIN_HEIGHT = 160;

export type SideThreadFrame = { x: number; y: number; width: number; height: number };
export type SideThreadResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

/** T34: the only constraint on a workspace-owned resizable frame is the
 *  200x120 floor. No viewport cap, no edge clearance, no 416px default — a
 *  frame wider than the screen (or partly off-screen) is kept verbatim. */
export function fitResizableSideThreadFrame(frame: SideThreadFrame, _viewport: SideThreadViewport): SideThreadFrame {
	return {
		...frame,
		width: Math.max(MIN_WINDOW_WIDTH, frame.width),
		height: Math.max(MIN_WINDOW_HEIGHT, frame.height),
	};
}

/** Each new follow-up cascades from the last focused window. The step shrinks
 *  on narrow screens; the result is always clamped back into the viewport. */
export function cascadeFrame(from: SideThreadFrame, viewport: SideThreadViewport, step?: number): SideThreadFrame {
	const distance = step ?? (viewport.width < 640 ? 16 : 32);
	return fitResizableSideThreadFrame({ ...from, x: from.x + distance, y: from.y + distance }, viewport);
}

/** Tile the open windows in the right-hand 60% band. Equal cells, 8px margins
 *  and gaps; one column on narrow screens. Input order (and therefore z-order)
 *  is preserved — only geometry changes. */
export function arrangeFrames(frames: readonly SideThreadFrame[], viewport: SideThreadViewport): SideThreadFrame[] {
	const count = frames.length;
	if (!count) return [];
	const bandLeft = Math.round(viewport.width * 0.4);
	const cols = viewport.width < 640 ? 1 : Math.min(count, 3);
	const rows = Math.ceil(count / cols);
	const cellWidth = Math.max(0, (viewport.width - bandLeft - (cols + 1) * EDGE) / cols);
	const cellHeight = Math.max(0, (viewport.height - (rows + 1) * EDGE) / rows);
	return frames.map((frame, index) => ({
		...frame,
		x: bandLeft + EDGE + (index % cols) * (cellWidth + EDGE),
		y: EDGE + Math.floor(index / cols) * (cellHeight + EDGE),
		width: cellWidth,
		height: cellHeight,
	}));
}

/** Each handle moves only its own edge — the opposite edge stays exactly
 *  where it was — and stops at the 200x120 minimum. There is no viewport cap
 *  and no 416px/160px preferred minimum: dragging past the screen enlarges
 *  the frame, which is persisted and restored as-is. */
export function resizeSideThread(frame: SideThreadFrame, edge: SideThreadResizeEdge, travel: { x: number; y: number }, viewport: SideThreadViewport): SideThreadFrame {
	const start = fitResizableSideThreadFrame(frame, viewport);
	let left = start.x, right = start.x + start.width, top = start.y, bottom = start.y + start.height;
	if (edge.includes("w")) left = Math.min(right - MIN_WINDOW_WIDTH, left + travel.x);
	if (edge.includes("e")) right = Math.max(left + MIN_WINDOW_WIDTH, right + travel.x);
	if (edge.includes("n")) top = Math.min(bottom - MIN_WINDOW_HEIGHT, top + travel.y);
	if (edge.includes("s")) bottom = Math.max(top + MIN_WINDOW_HEIGHT, bottom + travel.y);
	return {
		x: left,
		y: top,
		width: Math.max(MIN_WINDOW_WIDTH, right - left),
		height: Math.max(MIN_WINDOW_HEIGHT, bottom - top),
	};
}
