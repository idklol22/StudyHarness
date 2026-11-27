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

/** Measured column: its store id and rect. Tile geometry is measured separately;
 *  edge/stack decisions only need the box outline. */
export interface ColumnBox {
	id: string;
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
 *
 * `background` means a plain drop onto a column's spare room or the gap
 * between columns: a NEW column is inserted next to that column. Its marker
 * is a 2px line at the nearest column edge — never a phantom empty column.
 */
export type DropTarget =
	| { kind: "edge"; columnId: string; marker: Rect }
	| { kind: "stack"; columnId: string; tileId: string; before: boolean; marker: Rect }
	| { kind: "background"; columnId: string; marker: Rect }
	| null;

/** Distance from a column edge that claims a NEW column instead of a stack. */
export const EDGE_ZONE = 24;

const lineAt = (rect: Rect, y: number): Rect => ({
	left: rect.left,
	top: y,
	right: rect.right,
	bottom: y,
	width: rect.width,
	height: 0,
});

/**
 * A plain background drop becomes a thin 2px insertion line at the nearest
 * column edge — never a phantom empty column outline. The line belongs to the
 * column whose visible edge is closest to the pointer, so the strip can keep
 * treating the drop as "insert next to this column".
 */
function backgroundLine(columns: readonly ColumnBox[], index: number, side: "left" | "right"): Rect {
	const anchor = columns[Math.max(0, Math.min(columns.length - 1, index))];
	if (!anchor) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	const x = side === "left" ? anchor.rect.left : anchor.rect.right;
	return { left: x, top: anchor.rect.top, right: x, bottom: anchor.rect.bottom, width: 0, height: anchor.rect.height };
}

/**
 * Resolve a viewport point against the measured columns and tiles.
 *
 * - Within 24px of a column's left/right vertical edge → `edge` (2px line).
 * - Over a tile's middle 60% (20%–80% of its height) → `stack`, with `before`
 *   telling the caller whether the marker sits above or below the tile.
 * - Anywhere else inside a column, or in the gap between columns →
 *   `background` (2px insertion line at the nearest column edge).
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
			return { kind: "background", columnId: column.id, marker: backgroundLine(columns, columns.indexOf(column), "right") };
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
	return {
		kind: "background",
		columnId: anchor.id,
		marker: backgroundLine(columns, index, index + 1 < columns.length ? "left" : "right"),
	};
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
	return { id: column.id, rect };
}
