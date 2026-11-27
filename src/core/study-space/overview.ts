/**
 * 04-T126 — pure overview geometry and drop rules for the study-space strip.
 * No React, no DOM, no IO. `layout.ts` imports this module (and only imports
 * the action TYPES back from `layout.ts`), so the reducer dependency is
 * one-way and there is no runtime cycle.
 *
 * The component renders column cards from `overviewBoxes()` and hit-tests a
 * pointer with `overviewTarget()` against those same boxes — one layout rule
 * for both drawing and dropping.
 */
import {
	COLUMN_FRACTIONS,
	stackInsertIndex,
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

/** One rendered column card, plus its tiles, in left-to-right / top-to-bottom order. */
export interface OverviewColumnBox {
	columnId: string;
	x: number;
	w: number;
	tiles: Array<{ tileId: string; y: number; h: number }>;
}

/** What the pointer hovers in the overview: a tile band, a column edge, or empty space. */
export type OverviewDrop =
	| { type: "tile"; columnId: string; tileId: string; edge: "before" | "after" }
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
 * Order matters: a tile's middle 70% wins over everything, column edge zones
 * win over the outer 15% of a tile band, and anything else is empty space.
 * The virtual edge after the last column is a valid insertion slot.
 */
export function overviewTarget(
	point: { x: number; y: number },
	boxes: readonly OverviewColumnBox[],
	gapPx = 12,
): OverviewDrop {
	if (!point || !FINITE(point.x) || !FINITE(point.y) || !boxes) return { type: "empty" };

	// 1. Column edges: left edge of every column plus the virtual right edge
	//    after the last one. They take precedence over tile bands at boundaries.
	const zone = Math.min(16, FINITE(gapPx) && gapPx > 0 ? gapPx : 12);
	for (let i = 0; i < boxes.length; i++) {
		const box = boxes[i]!;
		if (!FINITE(box.x) || !FINITE(box.w)) continue;
		if (Math.abs(point.x - box.x) <= zone) return { type: "column-edge", index: i };
		if (i === boxes.length - 1 && Math.abs(point.x - (box.x + box.w)) <= zone) {
			return { type: "column-edge", index: boxes.length };
		}
	}

	// 2. Tile bands: middle 70% of the width, whole tile height.
	for (const box of boxes) {
		for (const tile of box.tiles) {
			if (!FINITE(tile.y) || !FINITE(tile.h) || !FINITE(box.x) || !FINITE(box.w)) continue;
			const left = box.x + box.w * 0.15;
			const right = box.x + box.w * 0.85;
			if (point.x >= left && point.x <= right && point.y >= tile.y && point.y <= tile.y + tile.h) {
				return {
					type: "tile",
					columnId: box.columnId,
					tileId: tile.tileId,
					edge: point.y < tile.y + tile.h / 2 ? "before" : "after",
				};
			}
		}
	}

	// 2. Tile bands: middle 70% of the width, whole tile height. Checked only
	//    after the edge zones so a boundary point always lands on an edge.
	for (const box of boxes) {
		for (const tile of box.tiles) {
			if (!FINITE(tile.y) || !FINITE(tile.h) || !FINITE(box.x) || !FINITE(box.w)) continue;
			const left = box.x + box.w * 0.15;
			const right = box.x + box.w * 0.85;
			if (point.x >= left && point.x <= right && point.y >= tile.y && point.y <= tile.y + tile.h) {
				return {
					type: "tile",
					columnId: box.columnId,
					tileId: tile.tileId,
					edge: point.y < tile.y + tile.h / 2 ? "before" : "after",
				};
			}
		}
	}

	return { type: "empty" };
}

/**
 * Deterministic, non-overlapping layout of columns and tiles. Column widths
 * come from COLUMN_FRACTIONS times a reference tile width (min 120), tiles
 * split a reference height evenly (at least ~90px each), and boxes start at
 * x/y = 0 with a `gap` between columns. When `widths` is supplied (the strip's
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
	return state.columns.map((column, index) => {
		const measured = widths?.[index];
		const w = Math.max(120, FINITE(measured) && measured > 0
			? measured
			: width * (COLUMN_FRACTIONS[column.width] ?? 1));
		const tileIds = column.tileIds.filter((id) => Boolean(state.tiles[id]));
		const h = Math.round((height - spacing) / Math.max(1, tileIds.length));
		let y = 0;
		const tiles = tileIds.map((tileId) => {
			const box = { tileId, y, h };
			y += h;
			return box;
		});
		const box: OverviewColumnBox = { columnId: column.id, x, w, tiles };
		x += w + spacing;
		return box;
	});
}

/**
 * Translate an overview drop into an ordinary reducer action. Pure: builds a
 * fresh action and never touches `state`. The reducer then applies it exactly
 * as if the strip itself had produced the gesture.
 */
export function overviewDropAction(
	state: StudySpaceState,
	draggedId: string,
	drop: OverviewDrop,
): StudySpaceAction {
	if (drop.type === "tile") {
		const index = stackInsertIndex(state, draggedId, drop.tileId, drop.edge === "before");
		return { type: "moveTile", id: draggedId, toColumnId: drop.columnId, index };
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
