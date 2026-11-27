/**
 * T125 — pure geometry for the study-space tile strip. No DOM, no React: the
 * strip measures the live elements and hands plain rects to these helpers.
 *
 * `dropTargetFromPoint` is the ONE decision function behind the drag marker:
 * column edges claim a new column, a tile's middle 60% claims a stack, and
 * the gaps between columns claim a column insertion. `scrollLeftForDrag` is
 * the corresponding empty-space pan rule (drag content left → scroll right).
 */
import type { Column } from "./layout.ts";

/** A viewport-space point (clientX / clientY). */
export interface Point {
	x: number;
	y: number;
}

/** A viewport-space rectangle, the plain shape of `Element.getBoundingClientRect()`. */
export interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

/** Measured column: its store id, its tiles in reading order and its rect. */
export interface ColumnBox {
	id: string;
	tileIds: string[];
	rect: Rect;
}

/** Measured tile window. */
export interface TileBox {
	id: string;
	rect: Rect;
}

/**
 * What a pointer currently hovers, plus the viewport rect the visual marker
 * should occupy. `marker` is computed here so the renderer never re-derives
 * geometry from the store state (which has no DOM measurements).
 */
export type DropTarget =
	| { kind: "edge"; columnId: string; marker: Rect }
	| { kind: "stack"; columnId: string; tileId: string; before: boolean; marker: Rect }
	| { kind: "background"; columnId: string; marker: Rect }
	| null;

/** Distance from a column edge that claims a NEW column instead of a stack. */
export const EDGE_ZONE = 24;

const inside = (point: Point, rect: Rect): boolean =>
	point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

const lineAt = (rect: Rect, y: number): Rect => ({
	left: rect.left,
	top: y,
	right: rect.right,
	bottom: y,
	width: rect.width,
	height: 0,
});

const backgroundOutline = (columns: readonly ColumnBox[], index: number): Rect => {
	const anchor = columns[Math.max(0, Math.min(columns.length - 1, index))];
	if (!anchor) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	const gap = 12;
	return {
		left: anchor.rect.right + gap / 2,
		top: anchor.rect.top,
		right: anchor.rect.right + gap / 2 + 180,
		bottom: anchor.rect.bottom,
		width: 180,
		height: anchor.rect.height,
	};
};

/**
 * Resolve a viewport point against the measured columns and tiles.
 *
 * - Within 24px of a column's left/right vertical edge → `edge` (2px line).
 * - Over a tile's middle 60% (20%–80% of its height) → `stack`, with `before`
 *   telling the caller whether the marker sits above or below the tile.
 * - Anywhere else inside a column, or in the gap between columns →
 *   `background` (translucent column outline).
 *
 * Returns `null` only when there is nothing to drop onto (an empty strip).
 */
export function dropTargetFromPoint(
	point: Point,
	columns: readonly ColumnBox[],
	tiles: readonly TileBox[],
): DropTarget {
	if (!columns.length) return null;

	for (const column of columns) {
		const { rect } = column;
		if (point.y < rect.top || point.y > rect.bottom) continue;

		if (point.x >= rect.left - EDGE_ZONE && point.x <= rect.left + EDGE_ZONE) {
			return {
				kind: "edge",
				columnId: column.id,
				marker: { left: rect.left, top: rect.top, right: rect.left, bottom: rect.bottom, width: 0, height: rect.height },
			};
		}
		if (point.x >= rect.right - EDGE_ZONE && point.x <= rect.right + EDGE_ZONE) {
			return {
				kind: "edge",
				columnId: column.id,
				marker: { left: rect.right, top: rect.top, right: rect.right, bottom: rect.bottom, width: 0, height: rect.height },
			};
		}

		if (point.x >= rect.left && point.x <= rect.right) {
			const tile = tiles.find((candidate) => candidate.rect.top <= point.y && point.y <= candidate.rect.bottom);
			if (tile) {
				const h = tile.rect.height;
				const bandTop = tile.rect.top + h * 0.2;
				const bandBottom = tile.rect.top + h * 0.8;
				if (point.y >= bandTop && point.y <= bandBottom) {
					const before = point.y < tile.rect.top + h * 0.5;
					return {
						kind: "stack",
						columnId: column.id,
						tileId: tile.id,
						before,
						marker: lineAt(tile.rect, before ? tile.rect.top : tile.rect.bottom),
					};
				}
			}
			// Gaps above/below a tile, or a 0/1-tile column's spare room: a new
			// column inserted immediately right of this one.
			return { kind: "background", columnId: column.id, marker: backgroundOutline(columns, columns.indexOf(column)) };
		}
	}

	// Between columns (or beyond the last one): insert next to the nearest one.
	let index = columns.length - 1;
	for (let i = 0; i < columns.length; i++) {
		const column = columns[i]!;
		if (point.x < (column.rect.left + column.rect.right) / 2) {
			index = i - 1;
			break;
		}
	}
	const anchor = columns[Math.max(0, Math.min(columns.length - 1, index))]!;
	return { kind: "background", columnId: anchor.id, marker: backgroundOutline(columns, index) };
}

/**
 * Empty-space pan ("grab the background"): dragging content left (clientX
 * decreases) increases scrollLeft. Clamped to the scrollable range.
 */
export function scrollLeftForDrag(
	startScrollLeft: number,
	startX: number,
	clientX: number,
	maxScrollLeft: number,
): number {
	const start = Number.isFinite(startScrollLeft) ? startScrollLeft : 0;
	const max = Number.isFinite(maxScrollLeft) ? Math.max(0, maxScrollLeft) : 0;
	const delta = Number.isFinite(clientX) && Number.isFinite(startX) ? startX - clientX : 0;
	return Math.max(0, Math.min(max, start + delta));
}

/** Convert a measured column to the box geometry expects. */
export function columnBox(column: Column, rect: Rect): ColumnBox {
	return { id: column.id, tileIds: column.tileIds, rect };
}
