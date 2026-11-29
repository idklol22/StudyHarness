/**
 * T125 — pure geometry for the study-space tile strip. No DOM, no React: the
 * strip measures the live elements and hands plain rects to these helpers.
 *
 * `dropTargetFromPoint` is the ONE decision function behind the drag marker:
 * column edges claim a new column, a tile's middle 60% claims a stack, and
 * the gaps between columns claim a column insertion. `scrollLeftForDrag` is
 * the corresponding empty-space pan rule (drag content left → scroll right).
 */
import {
	COLUMN_MIN_WIDTH,
	columnTileIds,
	type Column,
	type PaneAnchor,
	type PaneRect,
	type PaneScale,
	type StudySpaceState,
} from "./layout.ts";
import { FALLBACK_STRIP_WIDTH, fillStripWidths } from "./fill.ts";

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A viewport-space point (clientX / clientY). */
export interface Point {
	x: number;
	y: number;
}

/**
 * Keep a floating drag label inside the viewport. `anchor` is the pointer (or
 * already-offset point) in viewport coordinates, `size` is an upper bound for
 * the label and `offset` is the gap from the pointer. Pure so the strip, the
 * overview and the workflow switcher clamp identically, and tests can pin the
 * rule without a DOM. A missing viewport (test shims / SSR) falls back to the
 * raw offset position — never NaN coordinates.
 */
export function clampDragLabel(
	anchor: Point,
	size: { width: number; height: number },
	viewport: { width: number; height: number },
	offset = 12,
): Point {
	const px = Number.isFinite(anchor.x) ? anchor.x : 0;
	const py = Number.isFinite(anchor.y) ? anchor.y : 0;
	const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 0;
	const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 0;
	if (!vw || !vh) return { x: px + offset, y: py + offset };
	const w = Number.isFinite(size.width) && size.width > 0 ? size.width : 0;
	const h = Number.isFinite(size.height) && size.height > 0 ? size.height : 0;
	return {
		x: Math.max(8, Math.min(px + offset, Math.max(8, vw - w - 8))),
		y: Math.max(8, Math.min(py + offset, Math.max(8, vh - h - 8))),
	};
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

/**
 * FIX C — the ONE pure geometry rule for the non-destructive pane modes.
 * `rect` is the workspace box in ANY consistent unit (viewport pixels from
 * `getBoundingClientRect`, or 0–100 percentages); the result uses the same
 * unit. `tabbed` and `full` keep the whole box, `quarter` takes half its width
 * AND height at one of four corners, `half` takes half at one of four edges.
 */
export function paneGeometry(scale: PaneScale, anchor: PaneAnchor, rect: PaneRect): PaneRect {
	const width = Number.isFinite(rect.width) ? Math.max(0, rect.width) : 0;
	const height = Number.isFinite(rect.height) ? Math.max(0, rect.height) : 0;
	const left = Number.isFinite(rect.left) ? rect.left : 0;
	const top = Number.isFinite(rect.top) ? rect.top : 0;
	if (scale === "tabbed" || scale === "full") return { left, top, width, height };

	const isQuarter = scale === "quarter";
	const isHorizontalEdge = anchor === "top" || anchor === "bottom";
	const paneWidth = !isQuarter && isHorizontalEdge ? width : width / 2;
	const paneHeight = !isQuarter && !isHorizontalEdge ? height : height / 2;
	const atRight = anchor === "top-right" || anchor === "bottom-right" || anchor === "right";
	const atBottom = anchor === "bottom-left" || anchor === "bottom-right" || anchor === "bottom";
	return {
		left: atRight ? left + width - paneWidth : left,
		top: atBottom ? top + height - paneHeight : top,
		width: paneWidth,
		height: paneHeight,
	};
}

/** Measured column: its store id and rect. Tile geometry is measured separately;
 *  edge/stack decisions only need the box outline. */
export interface ColumnBox {
	id: string;
	rect: Rect;
	/** T156 — row this column belongs to; absent means the base row. */
	rowId?: string;
}

/** Measured tile window. `tabs` carries the 28px tab strips of stacked groups
 *  so a drop on a tab is classified as a reorder, not a new-column background. */
export interface TileBox {
	id: string;
	rect: Rect;
	tabs?: readonly TabBox[];
	/** T156 — row this tile's column belongs to; absent means the base row. */
	rowId?: string;
}

/** One measured tab in a stacked group's tab strip. */
export interface TabBox {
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
	| { kind: "edge"; columnId: string; marker: Rect; rowId?: string }
	| { kind: "stack"; columnId: string; tileId: string; before: boolean; marker: Rect; rowId?: string }
	| { kind: "tab"; columnId: string; tabId: string; before: boolean; marker: Rect; rowId?: string }
	| { kind: "background"; columnId: string; marker: Rect; rowId?: string }
	| null;

/** Filter measured boxes to one row. An absent id keeps every legacy box. */
export function boxesInRow<T extends ColumnBox | TileBox>(boxes: readonly T[], rowId?: string): T[] {
	if (!rowId) return [...boxes];
	return boxes.filter((box) => box.rowId === rowId);
}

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
		const row = column.rowId ? { rowId: column.rowId } : {};

		if (point.x >= rect.left - EDGE_ZONE && point.x <= rect.left + EDGE_ZONE) {
			return {
				kind: "edge",
				columnId: column.id,
				marker: { left: rect.left, top: rect.top, right: rect.left, bottom: rect.bottom, width: 0, height: rect.height },
				...row,
			};
		}
		if (point.x >= rect.right - EDGE_ZONE && point.x <= rect.right + EDGE_ZONE) {
			return {
				kind: "edge",
				columnId: column.id,
				marker: { left: rect.right, top: rect.top, right: rect.right, bottom: rect.bottom, width: 0, height: rect.height },
				...row,
			};
		}

		if (point.x >= rect.left && point.x <= rect.right) {
			// 03-T142 — a tab strip sits in the tile's top 28px. Test it BEFORE
			// the tile's middle-band rule: otherwise the whole strip is read as
			// the top 20% band of the tile and a tab drop creates a new column.
			for (const tile of tiles) {
				for (const tab of tile.tabs ?? []) {
					if (point.x < tab.rect.left || point.x > tab.rect.right
						|| point.y < tab.rect.top || point.y > tab.rect.bottom) continue;
					const before = point.x < tab.rect.left + tab.rect.width / 2;
					const x = before ? tab.rect.left : tab.rect.right;
					return {
						kind: "tab",
						columnId: column.id,
						tabId: tab.id,
						before,
						marker: { left: x, top: tab.rect.top, right: x, bottom: tab.rect.bottom, width: 0, height: tab.rect.height },
						...row,
					};
				}
			}
			const tile = tiles.find((candidate) => candidate.rect.left <= point.x && point.x <= candidate.rect.right
				&& candidate.rect.top <= point.y && point.y <= candidate.rect.bottom
				&& (!column.rowId || !candidate.rowId || candidate.rowId === column.rowId));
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
						...row,
					};
				}
			}
			// Gaps above/below a tile, or a 0/1-tile column's spare room: a new
			// column inserted immediately right of this one.
			return { kind: "background", columnId: column.id, marker: backgroundLine(columns, columns.indexOf(column), "right"), ...row };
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
		...(anchor.rowId ? { rowId: anchor.rowId } : {}),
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

/**
 * Where a NEW column should be inserted so it lands on-screen and fully
 * visible. `view` is the measured strip viewport (scroll position + client
 * width); `requestedColumnId` is the anchor the caller asked for and is
 * honoured only when it is currently visible — an off-screen anchor falls
 * back to the visible-centre rule. Pure: no DOM reads, no state mutation.
 *
 * The returned `index` is an insertion slot in `state.columns` (0..length)
 * and is always adjacent to a visible column. The returned `scrollLeft`
 * reveals the new column completely (or aligns its left edge on a strip
 * narrower than the column).
 */
export function newColumnPlacement(
	state: StudySpaceState,
	view: { scrollLeft: number; width: number; gap?: number },
	requestedColumnId?: string,
): { index: number; scrollLeft: number } {
	const gap = Number.isFinite(view.gap) ? Math.max(0, view.gap!) : 12;
	const width = Number.isFinite(view.width) ? Math.max(1, view.width) : FALLBACK_STRIP_WIDTH;
	const startScroll = Number.isFinite(view.scrollLeft) ? Math.max(0, view.scrollLeft) : 0;
	const columns: readonly Column[] = state.columns ?? [];
	const n = columns.length;

	// Current widths of the EXISTING columns, in strip coordinates. Persisted
	// exact pixels win when present (the strip renders those on overflow); the
	// fill rule supplies a width for preset-only columns. We deliberately do
	// NOT size the hypothetical strip with the extra column here: visibility
	// is about where the columns are RIGHT NOW, before the insertion.
	const filled = fillStripWidths(columns, width, gap);
	const widths = columns.map((column, index) =>
		Number.isFinite(column.pxWidth) ? Math.max(COLUMN_MIN_WIDTH, column.pxWidth!) : (filled[index] ?? COLUMN_MIN_WIDTH));

	// The new column uses the `full` preset. Reserve the same on-screen room a
	// peer column occupies so the reveal clamp is conservative: a fresh column
	// never ends up clipped because we assumed a narrower width than it gets.
	const newWidth = widths.length ? Math.max(COLUMN_MIN_WIDTH, ...widths) : COLUMN_MIN_WIDTH;

	// Left offsets of every existing column (and the slot right after the last).
	const offsets: number[] = new Array(n + 1);
	let cursor = 0;
	for (let i = 0; i < n; i++) {
		offsets[i] = cursor;
		cursor += widths[i]! + gap;
	}
	offsets[n] = cursor;

	const visibleStart = startScroll;
	const visibleEnd = startScroll + width;
	const visible: number[] = [];
	for (let i = 0; i < n; i++) {
		const left = offsets[i]!;
		const right = left + (widths[i] ?? COLUMN_MIN_WIDTH);
		if (right > visibleStart && left < visibleEnd) visible.push(i);
	}
	if (visible.length === 0) {
		// No column currently visible: insert at the start and scroll to it.
		const reveal = Math.max(0, offsets[0]! + newWidth - width);
		return { index: 0, scrollLeft: Math.min(startScroll, offsets[0]!, reveal) };
	}

	const first = visible[0]!;
	const last = visible[visible.length - 1]!;
	// Slots adjacent to visible columns only: before the first visible through
	// after the last. An off-screen anchor never pulls the index off-screen.
	const minSlot = first;
	const maxSlot = last + 1;
	const requested = requestedColumnId ? columns.findIndex((column) => column.id === requestedColumnId) : -1;
	let index: number;
	// Honour an explicit anchor only when its CENTRE is inside the viewport —
	// a column that is merely peeking in at an edge is effectively off-screen.
	const requestedCentre = requested >= 0 ? offsets[requested]! + (widths[requested] ?? COLUMN_MIN_WIDTH) / 2 : Number.NEGATIVE_INFINITY;
	const anchorVisible = requested >= minSlot && requested + 1 <= maxSlot
		&& requestedCentre >= visibleStart && requestedCentre <= visibleEnd;
	if (anchorVisible) {
		index = requested + 1;
	} else {
		const centre = startScroll + width / 2;
		let best = minSlot;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (let slot = minSlot; slot <= maxSlot; slot++) {
			// Slot position = left edge of the column that would sit there;
			// for the trailing slot use the end of the last visible column.
			const slotX = slot < n ? offsets[slot]! : offsets[n]! - gap;
			const distance = Math.abs(slotX - centre);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = slot;
			}
		}
		index = best;
	}
	index = Math.max(0, Math.min(n, index));

	// Reveal the inserted column: its left edge is `offsets[index]` in the
	// post-insertion strip (columns before the slot are unchanged).
	const newLeft = offsets[index]!;
	const newRight = newLeft + newWidth;
	let scrollLeft = startScroll;
	if (newLeft < scrollLeft) scrollLeft = newLeft;
	if (newRight > scrollLeft + width) scrollLeft = newRight - width;
	scrollLeft = Math.max(0, scrollLeft);
	return { index, scrollLeft };
}

/** Convert a measured column to the box geometry expects. */
export function columnBox(column: Column, rect: Rect): ColumnBox {
	return { id: column.id, rect, ...(column.rowId ? { rowId: column.rowId } : {}) };
}
