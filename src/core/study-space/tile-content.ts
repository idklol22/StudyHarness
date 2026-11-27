/**
 * T128 — pure content helpers shared by the real file tiles. No React, DOM
 * or IO: the shell and the renderers both use these rules.
 */
import type { TileRef } from "./kinds.ts";
import type { Column } from "./layout.ts";

/** The only valid page shape: a finite integer ≥ 1, floored from a non-integer. */
function validPage(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	const page = Math.floor(value);
	return page >= 1 ? page : null;
}

/**
 * A partial tile state patch for a committed page. Invalid pages and pages
 * that match the previous value produce `null` so callers never setState on
 * a no-op (which would otherwise loop a renderer that reports its own page).
 */
export function pagePatch(page: unknown, previous?: unknown): { page: number } | null {
	const next = validPage(page);
	if (next === null) return null;
	return validPage(previous) === next ? null : { page: next };
}

/**
 * The nearest chat tile to `fromTileId`: smallest absolute distance between
 * the tiles' columns, then reading order (earlier column, then earlier tile
 * position inside that column). Unknown source ids, a missing chat and the
 * source tile itself are all ignored. Inputs are never mutated.
 */
export function nearestChatTile(
	tiles: readonly TileRef[],
	columns: readonly Column[],
	fromTileId: string,
): TileRef | null {
	const byId = new Map<string, TileRef>();
	for (const tile of tiles) {
		if (!tile || typeof tile !== "object") continue;
		if (typeof tile.id !== "string" || byId.has(tile.id)) continue;
		byId.set(tile.id, tile);
	}
	if (!byId.has(fromTileId)) return null;

	const columnIndex = new Map<string, number>();
	const positionInColumn = new Map<string, number>();
	columns.forEach((column, index) => {
		if (!column || typeof column.id !== "string" || columnIndex.has(column.id)) return;
		columnIndex.set(column.id, index);
		const ids = Array.isArray(column.tileIds) ? column.tileIds : [];
		for (let position = 0; position < ids.length; position++) {
			if (typeof ids[position] === "string" && !positionInColumn.has(ids[position]!)) {
				positionInColumn.set(ids[position]!, position);
			}
		}
	});

	let sourceColumn: number | undefined;
	for (const [id, index] of columnIndex) {
		if (positionInColumn.has(fromTileId) && id === findColumnId(columns, fromTileId)) {
			sourceColumn = index;
			break;
		}
	}
	if (sourceColumn === undefined) return null;

	let best: TileRef | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	let bestColumn = Number.POSITIVE_INFINITY;
	let bestPosition = Number.POSITIVE_INFINITY;
	for (const tile of tiles) {
		if (!tile || typeof tile !== "object" || tile.kind !== "chat") continue;
		if (tile.id === fromTileId) continue;
		const column = findColumnId(columns, tile.id);
		if (column === undefined) continue;
		const index = columnIndex.get(column);
		const position = positionInColumn.get(tile.id);
		if (index === undefined || position === undefined) continue;
		const distance = Math.abs(index - sourceColumn);
		if (distance < bestDistance
			|| (distance === bestDistance && index < bestColumn)
			|| (distance === bestDistance && index === bestColumn && position < bestPosition)) {
			best = tile;
			bestDistance = distance;
			bestColumn = index;
			bestPosition = position;
		}
	}
	return best;
}

function findColumnId(columns: readonly Column[], tileId: string): string | undefined {
	for (const column of columns) {
		if (column && Array.isArray(column.tileIds) && column.tileIds.includes(tileId)) return column.id;
	}
	return undefined;
}

/** The window event a passage selection dispatches to the connected shell. */
export const ASK_ABOUT_EVENT = "lh:study-space-ask-about";

/** Payload of `ASK_ABOUT_EVENT`. `draftRef` is built from `fileId` and `page`. */
export interface AskAboutDetail {
	text: string;
	subjectId: string;
	fileId?: string;
	page?: number;
}

/** Validate an untrusted event payload; trim its text, drop malformed extras. */
export function parseAskAboutDetail(value: unknown): AskAboutDetail | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	if (typeof input.subjectId !== "string" || input.subjectId.trim().length === 0) return null;
	if (typeof input.text !== "string") return null;
	const text = input.text.trim();
	if (text.length < 1 || text.length > 4000) return null;
	const detail: AskAboutDetail = { text, subjectId: input.subjectId.trim() };
	if (typeof input.fileId === "string" && input.fileId.trim().length > 0) detail.fileId = input.fileId;
	const page = validPage(input.page);
	if (page !== null) detail.page = page;
	return detail;
}
