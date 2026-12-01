/**
 * 04-T126 — pure overview geometry and drop rules for the study-space strip.
 * No React, no DOM, no IO. `layout.ts` imports this module (and only imports
 * the action TYPES back from `layout.ts`), so the reducer dependency is
 * one-way and there is no runtime cycle.
 *
 * The component renders group cards from `overviewBoxes()` and hit-tests a
 * pointer with `overviewTarget()` against those same boxes — one layout rule
 * for both drawing and dropping. A group card carries all of its tab ids as a
 * single horizontally scrolling row; a drop onto one of them joins that group.
 */
import {
	COLUMN_FRACTIONS,
	columnTileIds,
	floatingTabIds,
	type Column,
	type StudySpaceAction,
	type StudySpaceState,
} from "./layout.ts";
import { gridDropAction, rowForTile, rowIdOfColumn, rowsOf } from "./grid.ts";

/** Vertical gap between the overview's row bands (same plane as the boxes). */
export const OVERVIEW_ROW_GAP = 24;

/** Plain overview-space rectangle (top-left origin, flat numbers only). */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** One tab's box inside its group card. `x` is relative to the card's left
 *  edge; `y` is in the same (unscaled) content plane as the card. */
export interface OverviewTabBox {
	tileId: string;
	x: number;
	y: number;
	w: number;
	h: number;
}

/** One rendered group card, plus its tabs, in left-to-right / top-to-bottom order. */
export interface OverviewColumnBox {
	columnId: string;
	/** T156 — the row this card's column scrolls in (absent for legacy/base). */
	rowId?: string;
	/** Top of this card's row band in the unscaled plane (absent when zero). */
	y?: number;
	/** The group this card represents (one card per group, not per column). */
	groupId: string;
	x: number;
	w: number;
	tabs: OverviewTabBox[];
	/** Retained alias so older callers/tests that read `.tiles` keep working. */
	tiles: OverviewTabBox[];
}

/** One second-row floating-card target, in the same unscaled content plane. */
export interface OverviewFloatBox extends Rect {
	/** Map key of the float carrying `tabId`. */
	floatKey: string;
	tabId: string;
}

/** What the pointer hovers in the overview: a tab band, a floating card,
 *  a column edge, or empty space. */
export type OverviewDrop =
	| { type: "tile"; columnId: string; groupId: string; tileId: string; edge: "before" | "after"; rowId?: string }
	| { type: "float"; floatKey: string; tabId: string }
	| { type: "column-edge"; index: number; rowId?: string; columnId?: string; edge?: "before" | "after" }
	| { type: "empty"; rowId?: string };

const FINITE = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A row-tagged card only owns hit tests inside its own band. Legacy boxes
 *  without a row keep the old flat behaviour (vertical edges span the plane). */
function inRowBand(box: OverviewColumnBox, y: number): boolean {
	if (!box.rowId || !box.tabs.length) return true;
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const tab of box.tabs) {
		if (!FINITE(tab.y) || !FINITE(tab.h)) return true;
		min = Math.min(min, tab.y);
		max = Math.max(max, tab.y + tab.h);
	}
	return y >= min - 8 && y <= max + 8;
}

function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}

/** Uniform fit of the (scaled) content width into the viewport, clamped to [0.25, 1]. */
export function overviewScale(contentWidth: number, viewportWidth: number): number {
	if (!FINITE(contentWidth) || !FINITE(viewportWidth) || contentWidth <= 0 || viewportWidth <= 0) return 1;
	return round3(Math.max(0.25, Math.min(1, viewportWidth / contentWidth)));
}

/**
 * Resolve a point against the cards produced by `overviewBoxes()`, in the
 * same coordinate space (before the component's CSS scale transform).
 *
 * Order matters: a tab box (horizontal midpoint picks before/after) wins over
 * everything except the column edge zones, which take precedence at
 * boundaries. The virtual edge after the last column is a valid insertion slot.
 */
export function overviewTarget(
	point: { x: number; y: number },
	boxes: readonly OverviewColumnBox[],
	gapPx = 12,
	floatBoxes: readonly OverviewFloatBox[] = [],
): OverviewDrop {
	if (!point || !FINITE(point.x) || !FINITE(point.y) || !boxes) return { type: "empty" };

	// Floating cards live in their own row, so they win before column edges.
	for (const box of floatBoxes) {
		if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h) {
			return { type: "float", floatKey: box.floatKey, tabId: box.tabId };
		}
	}

	// 1. Column edges: left edge of every column plus the virtual right edge
	//    after the last one. They take precedence over tab boxes at boundaries.
	const zone = Math.min(16, FINITE(gapPx) && gapPx > 0 ? gapPx : 12);
	for (let i = 0; i < boxes.length; i++) {
		const box = boxes[i]!;
		if (!FINITE(box.x) || !FINITE(box.w) || !inRowBand(box, point.y)) continue;
		// T156 — a row-aware edge carries its row's own column slot plus the
		// column/edge identity, so gridDropAction can place the new column in
		// that row instead of clamping a global box index. Legacy boxes keep
		// the original flat shape (index = global box index).
		// Row bands reset x to 0 and may hold several group cards per column:
		// count DISTINCT columns in this band, not the global box index.
		const slot = box.rowId
			? Math.max(0, [...new Set(boxes
				.filter((candidate) => candidate.rowId === box.rowId)
				.map((candidate) => candidate.columnId))].indexOf(box.columnId))
			: i;
		const edgeDrop = (index: number, edge: "before" | "after") => ({
			type: "column-edge" as const,
			index,
			...(box.rowId ? { rowId: box.rowId, columnId: box.columnId, edge } : {}),
		});
		if (Math.abs(point.x - box.x) <= zone) return edgeDrop(slot, "before");
		// Every row band owns its own virtual right edge, so another row's
		// cards cannot claim the space after this one.
		const next = boxes[i + 1];
		const lastInBand = !next || (next.rowId ?? "") !== (box.rowId ?? "");
		if (lastInBand && Math.abs(point.x - (box.x + box.w)) <= zone) {
			return edgeDrop(slot + 1, "after");
		}
	}

	// 2. Tab boxes: a single horizontal row per card; the left/right half of
	//    each tab's width selects the insert edge.
	for (const box of boxes) {
		if (!inRowBand(box, point.y)) continue;
		for (const tab of box.tabs) {
			if (!FINITE(tab.y) || !FINITE(tab.h) || !FINITE(box.x) || !FINITE(box.w)) continue;
			// Full overview cards carry tab.x/tab.w; row-band callers may pass
			// only y/h, in which case the whole card is the hit band.
			const hasTabX = FINITE(tab.x) && FINITE(tab.w);
			const left = hasTabX ? box.x + tab.x! : box.x + box.w * 0.15;
			const right = hasTabX ? left + tab.w! : box.x + box.w * 0.85;
			if (point.x >= left && point.x <= right && point.y >= tab.y && point.y <= tab.y + tab.h) {
				return {
					type: "tile",
					columnId: box.columnId,
					groupId: box.groupId,
					tileId: tab.tileId,
					// Use the EFFECTIVE band (full-card fallback when a row-band
					// caller omits tab.x/tab.w): `left + tab.w / 2` was NaN then,
					// so every partial tab reported "after".
					edge: point.x < left + (right - left) / 2 ? "before" : "after",
					...(box.rowId ? { rowId: box.rowId } : {}),
				};
			}
		}
	}

	return { type: "empty" };
}

/**
 * Deterministic, non-overlapping layout of columns and groups. Column widths
 * come from COLUMN_FRACTIONS times a reference tile width (min 120); each
 * column's groups split a reference height evenly into slots (at least ~90px
 * each). A group card is only `OVERVIEW_CARD_HEIGHT` tall and sits at the top
 * of its slot: a 22px label band over one horizontally scrolling tab row at
 * y = slotTop + 22, tabs 120/3-clamped wide with a 4px gap from x = 8. Boxes
 * start at x/y = 0 with a `gap` between columns. When `widths` is supplied
 * (the strip's `fillStripWidths` output, one entry per column in order) those
 * pixel widths win so the zoomed-out cards match the live strip exactly.
 *
 * The exported metrics are shared with the component so drawing and
 * hit-testing stay in the same unscaled coordinate plane.
 */
export const OVERVIEW_LABEL_H = 22;
export const OVERVIEW_TAB_ROW_H = 48;
export const OVERVIEW_CARD_PAD = 10;
export const OVERVIEW_CARD_HEIGHT = OVERVIEW_LABEL_H + OVERVIEW_TAB_ROW_H + OVERVIEW_CARD_PAD;
export const OVERVIEW_TAB_GAP = 4;
export const OVERVIEW_TAB_X = 8;

export function overviewBoxes(
	state: StudySpaceState,
	tileWidth: number,
	tileHeight: number,
	gap = 12,
	widths?: readonly number[],
): OverviewColumnBox[] {
	const width = FINITE(tileWidth) ? Math.max(120, tileWidth) : 120;
	const height = FINITE(tileHeight) ? Math.max(0, tileHeight) : 0;
	const spacing = FINITE(gap) ? gap : 12;
	const boxes: OverviewColumnBox[] = [];
	// T156 — one horizontal band per grid row, with x reset for each band.
	for (const [rowIndex, row] of rowsOf(state).entries()) {
		let x = 0;
		const yOffset = rowIndex * (height + OVERVIEW_ROW_GAP);
		for (const column of state.columns) {
			if (rowIdOfColumn(column) !== row.id) continue;
			const index = state.columns.indexOf(column);
			const measured = widths?.[index];
			const w = Math.max(120, FINITE(measured) && measured > 0
				? measured
				: width * (COLUMN_FRACTIONS[column.width] ?? 1));
			// One card per group; each card lists its tabs in a single row.
			const groupCount = Math.max(1, column.groups.length);
			const slotHeight = Math.round((height - spacing) / groupCount);
			const tabW = Math.max(80, Math.min(120, Math.round(w / 3)));
			column.groups.forEach((group, groupIndex) => {
				const ids = group.tabIds.filter((id) => Boolean(state.tiles[id]));
				const slotTop = groupIndex * slotHeight + yOffset;
				const tabs = ids.map((tileId, tabIndex) => ({
					tileId,
					x: OVERVIEW_TAB_X + tabIndex * (tabW + OVERVIEW_TAB_GAP),
					y: slotTop + OVERVIEW_LABEL_H,
					w: tabW,
					h: OVERVIEW_TAB_ROW_H,
				}));
				boxes.push({
					columnId: column.id,
					...(column.rowId ? { rowId: column.rowId } : {}),
					...(yOffset ? { y: yOffset } : {}),
					groupId: group.id,
					x,
					w,
					tabs,
					tiles: tabs,
				});
			});
			x += w + spacing;
		}
	}
	return boxes;
}

/** A drop marker in the overview's unscaled content plane. */
export interface OverviewMarker {
	kind: "edge" | "tile";
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Bottom of a card, from its last tab; row bands offset `y` by row index. */
export function overviewBoxHeight(box: OverviewColumnBox): number {
	const last = box.tiles[box.tiles.length - 1];
	return last ? last.y + last.h : OVERVIEW_CARD_HEIGHT;
}

/**
 * Draw the drop marker from the same boxes `overviewTarget` hit-tested. T156:
 * a row-aware edge resolves x from its OWN column (the index is row-local and
 * x resets to 0 in every band) and y/h from that band's box, never the last
 * row's. Legacy drops keep the original flat behaviour.
 */
export function overviewMarkerFor(
	drop: OverviewDrop,
	boxes: readonly OverviewColumnBox[],
): OverviewMarker | null {
	if (!boxes.length) return null;
	if (drop.type === "column-edge") {
		const band = drop.rowId ? boxes.filter((box) => box.rowId === drop.rowId) : [];
		const group = band.length ? band : boxes;
		const box = (drop.columnId ? group.find((candidate) => candidate.columnId === drop.columnId) : undefined)
			?? group[Math.max(0, Math.min(group.length - 1, drop.index))]!;
		// An explicit edge wins; legacy drops use index >= band length for the
		// virtual edge after the last column.
		const after = drop.edge === "after" || (!drop.edge && drop.index >= group.length);
		const x = after ? box.x + box.w : box.x;
		const y = box.y ?? 0;
		return { kind: "edge", x, y, w: 2, h: Math.max(1, overviewBoxHeight(box) - y) };
	}
	if (drop.type === "tile") {
		const box = boxes.find((candidate) => candidate.columnId === drop.columnId);
		const tab = box?.tiles.find((candidate) => candidate.tileId === drop.tileId);
		if (!box || !tab) return null;
		return {
			kind: "tile",
			// A thin vertical line on the tab's leading/trailing edge.
			x: box.x + tab.x + (drop.edge === "after" ? tab.w : 0),
			y: tab.y,
			w: 2,
			h: tab.h,
		};
	}
	return null;
}

/** Deterministic second-row boxes for every tab carried by a float, in z order.
 *  The component renders these exact rectangles, so drawing and hit-testing
 *  share one layout rule and no DOM measurement is needed. */
export function overviewFloatBoxes(
	state: StudySpaceState,
	boxes: readonly OverviewColumnBox[],
	cardWidth = 200,
	cardHeight = 48,
	gap = 12,
	rowGap = 28,
): OverviewFloatBox[] {
	const width = FINITE(cardWidth) ? Math.max(1, cardWidth) : 200;
	const height = FINITE(cardHeight) ? Math.max(1, cardHeight) : 48;
	const spacing = FINITE(gap) ? gap : 12;
	const rowY = boxes.reduce((bottom, box) => Math.max(bottom,
		box.tiles.reduce((edge, tab) => Math.max(edge, tab.y + tab.h), 0)), 0)
		+ (FINITE(rowGap) ? rowGap : 28);
	const entries: OverviewFloatBox[] = [];
	for (const [floatKey, entry] of Object.entries(state.floating ?? {}).sort((a, b) => a[1].z - b[1].z)) {
		for (const tabId of floatingTabIds(floatKey, entry)) {
			if (!state.tiles[tabId]) continue;
			const index = entries.length;
			entries.push({
				x: index * (width + spacing),
				y: rowY,
				w: width,
				h: height,
				floatKey,
				tabId,
			});
		}
	}
	return entries;
}

/** Map key of the float carrying `id` (the key itself or a carried tab). */
function overviewFloatKeyFor(state: StudySpaceState, id: string): string | null {
	if (state.floating?.[id]) return id;
	return Object.entries(state.floating ?? {})
		.find(([key, entry]) => floatingTabIds(key, entry).includes(id))?.[0] ?? null;
}

/**
 * Translate an overview drop into an ordinary reducer action. Pure: builds a
 * fresh action and never touches `state`. The reducer then applies it exactly
 * as if the strip itself had produced the gesture. Dropping onto a tab joins
 * that tab's group; a column-edge drops a tile into a fresh column (or moves a
 * whole column); empty space focuses.
 */
export function overviewDropAction(
	state: StudySpaceState,
	draggedId: string,
	drop: OverviewDrop,
): StudySpaceAction {
	if (drop.type === "float") {
		if (drop.tabId === draggedId) return { type: "focus", id: draggedId };
		const sourceKey = overviewFloatKeyFor(state, draggedId);
		if (sourceKey) {
			if (sourceKey === drop.floatKey) return { type: "focus", id: draggedId };
			return { type: "dockTile", id: sourceKey, ontoId: drop.tabId, activeTabId: draggedId };
		}
		return { type: "joinTab", id: draggedId, ontoId: drop.tabId };
	}
	// T156 — tile/column/empty drops are row-aware (cross-row drops move the
	// tile into the target row instead of stacking it in the source one).
	return gridDropAction(state, draggedId, drop, rowForTile(state, draggedId));
}

/** Exported for readers that only need the flat tile ids of a column. */
export { columnTileIds };
