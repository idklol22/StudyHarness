/**
 * 04-T126 — pure overview geometry and drop rules for the study-space strip.
 * No React, no DOM, no IO. `layout.ts` imports this module (and only imports
 * the action TYPES back from `layout.ts`), so the reducer dependency is
 * one-way and there is no runtime cycle.
 *
 * The component renders group cards from `overviewBoxes()` and hit-tests a
 * pointer with `overviewTarget()` against those same boxes — one layout rule
 * for both drawing and dropping. A group card carries all of its tab ids; a
 * drop onto one of them joins that group.
 */
import {
	COLUMN_FRACTIONS,
	columnTileIds,
	floatingTabIds,
	type Column,
	type StudySpaceAction,
	type StudySpaceState,
} from "./layout.ts";

/** Plain overview-space rectangle (top-left origin, flat numbers only). */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** One rendered group card, plus its tabs, in left-to-right / top-to-bottom order. */
export interface OverviewColumnBox {
	columnId: string;
	/** The group this card represents (one card per group, not per column). */
	groupId: string;
	x: number;
	w: number;
	tabs: Array<{ tileId: string; y: number; h: number }>;
	/** Retained alias so older callers/tests that read `.tiles` keep working. */
	tiles: Array<{ tileId: string; y: number; h: number }>;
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
	| { type: "tile"; columnId: string; groupId: string; tileId: string; edge: "before" | "after" }
	| { type: "float"; floatKey: string; tabId: string }
	| { type: "column-edge"; index: number }
	| { type: "empty" };

const FINITE = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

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
 * Order matters: a tab's middle 70% wins over everything, column edge zones
 * win over the outer 15% of a tab band, and anything else is empty space.
 * The virtual edge after the last column is a valid insertion slot.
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
	//    after the last one. They take precedence over tab bands at boundaries.
	const zone = Math.min(16, FINITE(gapPx) && gapPx > 0 ? gapPx : 12);
	for (let i = 0; i < boxes.length; i++) {
		const box = boxes[i]!;
		if (!FINITE(box.x) || !FINITE(box.w)) continue;
		if (Math.abs(point.x - box.x) <= zone) return { type: "column-edge", index: i };
		if (i === boxes.length - 1 && Math.abs(point.x - (box.x + box.w)) <= zone) {
			return { type: "column-edge", index: boxes.length };
		}
	}

	// 2. Tab bands: middle 70% of the width, whole tab height.
	for (const box of boxes) {
		for (const tab of box.tabs) {
			if (!FINITE(tab.y) || !FINITE(tab.h) || !FINITE(box.x) || !FINITE(box.w)) continue;
			const left = box.x + box.w * 0.15;
			const right = box.x + box.w * 0.85;
			if (point.x >= left && point.x <= right && point.y >= tab.y && point.y <= tab.y + tab.h) {
				return {
					type: "tile",
					columnId: box.columnId,
					groupId: box.groupId,
					tileId: tab.tileId,
					edge: point.y < tab.y + tab.h / 2 ? "before" : "after",
				};
			}
		}
	}

	return { type: "empty" };
}

/**
 * Deterministic, non-overlapping layout of columns and groups. Column widths
 * come from COLUMN_FRACTIONS times a reference tile width (min 120); each
 * column's groups split a reference height evenly (at least ~90px each), and
 * each group's tabs are listed inside its card. Boxes start at x/y = 0 with a
 * `gap` between columns. When `widths` is supplied (the strip's
 * `fillStripWidths` output, one entry per column in order) those pixel widths
 * win so the zoomed-out cards match the live strip exactly.
 */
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
	let x = 0;
	const boxes: OverviewColumnBox[] = [];
	state.columns.forEach((column, index) => {
		const measured = widths?.[index];
		const w = Math.max(120, FINITE(measured) && measured > 0
			? measured
			: width * (COLUMN_FRACTIONS[column.width] ?? 1));
		// One card per group; each card lists its own tabs.
		column.groups.forEach((group, groupIndex) => {
			const ids = group.tabIds.filter((id) => Boolean(state.tiles[id]));
			const h = Math.round((height - spacing) / Math.max(1, state.columns[index]!.groups.length));
			const y = groupIndex * h;
			const tabHeight = Math.max(18, Math.round(h / Math.max(1, ids.length + 1)));
			const tabs = ids.map((tileId, tabIndex) => ({
				tileId,
				y: y + 14 + tabIndex * tabHeight,
				h: Math.max(14, tabHeight - 2),
			}));
			boxes.push({
				columnId: column.id,
				groupId: group.id,
				x,
				w,
				tabs,
				tiles: tabs,
			});
		});
		x += w + spacing;
	});
	return boxes;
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
	for (const [floatKey, entry] of Object.entries(state.floating).sort((a, b) => a[1].z - b[1].z)) {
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
	if (state.floating[id]) return id;
	return Object.entries(state.floating)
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
	if (drop.type === "tile") {
		if (drop.tileId === draggedId) return { type: "focus", id: draggedId };
		return { type: "joinTab", id: draggedId, ontoId: drop.tileId };
	}
	if (drop.type === "column-edge") {
		if (state.columns.some((column: Column) => column.id === draggedId)) {
			return { type: "moveColumn", columnId: draggedId, toIndex: drop.index };
		}
		const column = state.columns[Math.max(0, Math.min(state.columns.length - 1, drop.index))];
		return { type: "moveTile", id: draggedId, toColumnId: column?.id ?? "", newColumn: true };
	}
	return { type: "focus", id: draggedId };
}

/** Exported for readers that only need the flat tile ids of a column. */
export { columnTileIds };
