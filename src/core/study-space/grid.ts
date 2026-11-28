/**
 * 01-T156 — pure row/grid rules for the study-space 2D strip. No React, no DOM,
 * no IO: `layout.ts` imports these helpers and the same rules are pinned by
 * tests/study-space-grid.test.ts.
 *
 * A workspace is a list of rows. Each row is an independently scrolling
 * horizontal strip of columns; a column holds at least one group and a group
 * holds at least one tab of ANY kind (pdf / note / slides / chat together).
 * Column ids stay globally unique, and a missing `rowId` means the base row
 * `"row-1"`. Floats stay outside columns and are always last in reading order.
 *
 * This module imports only TYPES from `layout.ts` and `overview.ts`, so the
 * runtime dependency stays one-way (layout.ts → grid.ts → overview.ts types).
 */
import { absorbEmptyColumns } from "./fill.ts";
import type {
	Column,
	FloatingTile,
	StudySpaceAction,
	StudySpaceState,
	TabGroup,
} from "./layout.ts";
import type { OverviewDrop } from "./overview.ts";

/** One horizontal strip in the grid. `scratch` marks an empty, user-added row. */
export interface GridRow {
	id: string;
	scratch?: boolean;
}

/** The base row used whenever `rows` / `column.rowId` are absent (legacy v1). */
export const BASE_ROW_ID = "row-1";

/** Rendered height of one grid row (matches `.gridRow { flex: 1 0 280px }`).
 *  A column whose stacked windows need more than this scrolls in its row strip. */
export const GRID_ROW_MIN_HEIGHT = 280;

export type GridKey = {
	axis: "column" | "row";
	direction: -1 | 1;
	move: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Defensive copy of `columnTileIds` (kept local to avoid a runtime cycle). */
function tilesOfColumn(column: Column | undefined): string[] {
	if (!column || !Array.isArray(column.groups)) return [];
	return column.groups.flatMap((group) => Array.isArray(group?.tabIds) ? group.tabIds : []);
}

/** The tab ids carried by a float: a float may hold a whole tab group. */
function floatTabIds(id: string, entry: FloatingTile | undefined): string[] {
	const raw = (entry as { tabIds?: unknown } | undefined)?.tabIds;
	const ids = Array.isArray(raw)
		? raw.filter((candidate): candidate is string => typeof candidate === "string" && Boolean(candidate))
		: [];
	return ids.length ? [...new Set(ids)] : [id];
}

/** The effective row of a column: an absent id means the base row. */
export function rowIdOfColumn(column: Column | undefined): string {
	return column?.rowId ?? BASE_ROW_ID;
}

/** Repoint a column at `rowId`, omitting the field for the implicit base row. */
function withRow(column: Column, rowId: string): Column {
	if (rowId === BASE_ROW_ID) {
		if (column.rowId === undefined) return column;
		const { rowId: _rowId, ...rest } = column;
		return rest;
	}
	return column.rowId === rowId ? column : { ...column, rowId };
}

/** Normalized rows. Legacy/partial states have exactly one base row. */
export function rowsOf(state: StudySpaceState): GridRow[] {
	const rows = state?.rows;
	if (Array.isArray(rows) && rows.length > 0) {
		const seen = new Set<string>();
		const result: GridRow[] = [];
		for (const row of rows) {
			if (!isRecord(row) || typeof row.id !== "string" || !row.id || seen.has(row.id)) continue;
			seen.add(row.id);
			result.push(row.scratch === true ? { id: row.id, scratch: true } : { id: row.id });
		}
		if (result.length > 0) return result;
	}
	return [{ id: BASE_ROW_ID }];
}

/** Every column belonging to `rowId`, in strip order. */
export function columnsInRow(state: StudySpaceState, rowId: string): Column[] {
	const id = rowId ?? BASE_ROW_ID;
	if (!state || !Array.isArray(state.columns)) return [];
	return state.columns.filter((column) => rowIdOfColumn(column) === id);
}

/**
 * Which column of ONE ROW a paging chord targets. Unlike the legacy global
 * `scrollDeltaFor`, the focus is matched against this row's columns only, so a
 * second row pages among its own windows instead of the base row's.
 */
export function rowPagingIndex(state: StudySpaceState, rowId: string, direction: -1 | 1): number {
	const columns = columnsInRow(state, rowId);
	if (!columns.length) return -1;
	const focused = state?.focusedTileId;
	const at = focused ? columns.findIndex((column) => tilesOfColumn(column).includes(focused)) : -1;
	const base = at < 0 ? (direction === 1 ? -1 : columns.length) : at;
	return Math.max(0, Math.min(columns.length - 1, base + direction));
}

/** Row of the tile, or of the float's origin column; base row when unknown. */
export function rowForTile(state: StudySpaceState, id: string): string {
	if (!state || !id) return BASE_ROW_ID;
	for (const column of state.columns) {
		for (const group of column.groups) {
			if (group.tabIds.includes(id)) return rowIdOfColumn(column);
		}
	}
	for (const [key, entry] of Object.entries(state.floating ?? {})) {
		if (floatTabIds(key, entry).includes(id) && entry.originColumnId) {
			return rowIdOfColumn(state.columns.find((column) => column.id === entry.originColumnId));
		}
	}
	return BASE_ROW_ID;
}

/** Rows → columns → groups → floats (z order); each tile appears once. */
export function gridReadingOrder(state: StudySpaceState): string[] {
	const out: string[] = [];
	if (!state) return out;
	for (const row of rowsOf(state)) {
		for (const column of columnsInRow(state, row.id)) {
			for (const id of tilesOfColumn(column)) if (!out.includes(id)) out.push(id);
		}
	}
	const floating = Object.entries(state.floating ?? {}).sort((a, b) => a[1].z - b[1].z);
	for (const [id, entry] of floating) {
		for (const tabId of floatTabIds(id, entry)) {
			if (state.tiles[tabId] && !out.includes(tabId)) out.push(tabId);
		}
	}
	return out;
}

/** Deterministic, collision-free `row-N` derived from all existing row ids. */
export function nextRowId(rows: readonly GridRow[]): string {
	let max = 0;
	for (const row of rows) {
		const match = /^row-(\d+)$/.exec(row.id);
		if (match) max = Math.max(max, Number(match[1]!));
	}
	let candidate = `row-${max + 1}`;
	const used = new Set(rows.map((row) => row.id));
	while (used.has(candidate)) candidate = `row-${max + 1}-${candidate.length}`;
	return candidate;
}

function rowIsEmpty(state: StudySpaceState, row: GridRow): boolean {
	return !columnsInRow(state, row.id).some((column) => tilesOfColumn(column).length > 0);
}

/**
 * Remove empty rows, keeping at most one trailing scratch row. A row that has
 * tiles is never removed, and there is always at least one row. Any column of
 * a removed row is repointed at the first surviving row instead of dropped.
 */
export function pruneEmptyRows(state: StudySpaceState): StudySpaceState {
	const rows = rowsOf(state);
	// Keep a row when it has tiles, or when it is the single trailing scratch row.
	let finalRows = rows.filter((row, index) =>
		!rowIsEmpty(state, row) || (row.scratch === true && index === rows.length - 1));
	if (finalRows.length === 0) finalRows = [{ id: BASE_ROW_ID, scratch: true }];

	// Clear `scratch` once a row has content.
	finalRows = finalRows.map((row) =>
		row.scratch && !rowIsEmpty(state, row) ? { id: row.id } : row);

	const keptIds = new Set(finalRows.map((row) => row.id));
	// A column of a removed row never holds tiles; repoint it at the first
	// surviving row instead of dropping it (this keeps the empty root column).
	const columns = state.columns.map((column) =>
		keptIds.has(rowIdOfColumn(column)) ? column : withRow(column, finalRows[0]!.id));
	const rowsChanged = finalRows.length !== rows.length
		|| finalRows.some((row, index) =>
			row.id !== rows[index]!.id || Boolean(row.scratch) !== Boolean(rows[index]!.scratch));
	const columnsChanged = columns.some((column, index) => column !== state.columns[index]);
	if (!rowsChanged && !columnsChanged) return state;
	return { ...state, rows: finalRows, columns };
}

/**
 * Prune empty groups/columns (handing exact pixel widths to a surviving
 * neighbour), repair row references and prune empty rows. Returns the exact
 * input reference when nothing changed, so every reducer action stays a no-op
 * when irrelevant.
 */
export function pruneGrid(state: StudySpaceState): StudySpaceState {
	const rows = rowsOf(state);
	const firstRowId = rows[0]!.id;
	const known = new Set(rows.map((row) => row.id));

	let changed = false;
	const stripped = state.columns.map((column) => {
		const groups = column.groups.filter((group) => group.tabIds.length > 0);
		if (groups.length === column.groups.length) return column;
		changed = true;
		return { ...column, groups };
	});
	// Only rewrite columns when there is something to prune: `fill.ts` always
	// creates fresh objects, and reducer no-ops must keep their identity.
	const hasEmptyColumn = stripped.some((column) => column.groups.length === 0);
	const absorbed = hasEmptyColumn ? absorbEmptyColumns(stripped, []) : stripped;
	if (absorbed.length !== stripped.length) changed = true;

	const repaired = absorbed.map((column) => {
		if (known.has(rowIdOfColumn(column))) return column;
		changed = true;
		// An unknown row id maps to the first row; the base row needs no field.
		return withRow(column, firstRowId);
	});

	const next = changed ? { ...state, columns: repaired } : state;
	return pruneEmptyRows(next);
}

/**
 * Map a keyboard chord to a grid move. The modifier is owned by the caller.
 * Accepts both `event.key` casing styles. `shiftKey` promotes a focus move to
 * moving the focused tile/window itself.
 */
export function gridKeyFor(key: string, shiftKey: boolean): GridKey | null {
	const normalized = typeof key === "string" ? key.toLowerCase() : "";
	const direction: -1 | 1 | null =
		normalized === "arrowleft" || normalized === "arrowup" ? -1
			: normalized === "arrowright" || normalized === "arrowdown" ? 1
				: null;
	if (direction === null) return null;
	return {
		axis: normalized === "arrowleft" || normalized === "arrowright" ? "column" : "row",
		direction,
		move: Boolean(shiftKey),
	};
}

/**
 * Translate an overview drop into a grid-aware reducer action. `rowId` is the
 * row the dragged tile/window came from; a drop whose box carries a different
 * row uses `moveTileToRow` instead of the same-row tab/column rules.
 */
export function gridDropAction(
	state: StudySpaceState,
	id: string,
	drop: OverviewDrop,
	rowId: string,
): StudySpaceAction {
	const sourceRow = rowId || rowForTile(state, id);
	if (drop.type === "tile") {
		if (drop.tileId === id) return { type: "focus", id };
		const targetRow = drop.rowId ?? rowForTile(state, drop.tileId);
		if (targetRow !== sourceRow) {
			// A cross-row drop onto a tile joins its group; only a column edge
			// or empty drop gets a fresh group in the target row.
			return {
				type: "moveTileToRow",
				id,
				toRowId: targetRow,
				columnId: drop.columnId,
				...(drop.groupId ? { groupId: drop.groupId } : {}),
			};
		}
		return { type: "joinTab", id, ontoId: drop.tileId };
	}
	if (drop.type === "column-edge") {
		if (state.columns.some((column) => column.id === id)) {
			const rowColumns = columnsInRow(state, sourceRow);
			return { type: "moveColumn", columnId: id, toIndex: Math.min(Math.max(0, drop.index), Math.max(0, rowColumns.length - 1)) };
		}
		const targetRow = drop.rowId ?? sourceRow;
		const inRow = columnsInRow(state, targetRow);
		// A row-aware overview drop resolves its own column and before/after
		// edge. Legacy drops (no columnId) keep the old clamped-index rule.
		const anchor = (drop.columnId ? inRow.find((column) => column.id === drop.columnId) : undefined)
			?? inRow[Math.max(0, Math.min(inRow.length - 1, drop.index))];
		const before = drop.edge === "before" ? { insertBefore: true as const } : {};
		if (targetRow !== sourceRow) {
			return anchor
				? { type: "moveTileToRow", id, toRowId: targetRow, columnId: anchor.id, newColumn: true, ...before }
				: { type: "moveTileToRow", id, toRowId: targetRow, newColumn: true };
		}
		return { type: "moveTile", id, toColumnId: anchor?.id ?? "", newColumn: true, ...before };
	}
	return { type: "focus", id };
}

/** Reorder `columnId` inside its own row only, keeping global ids untouched. */
export function reorderColumnInRow(
	state: StudySpaceState,
	columnId: string,
	from: number,
	to: number,
): StudySpaceState {
	const rowColumns = columnsInRow(state, rowIdOfColumn(state.columns[from]));
	const without = rowColumns.filter((column) => column.id !== columnId);
	const target = Math.max(0, Math.min(rowColumns.length - 1, to));
	without.splice(target, 0, state.columns[from]!);
	const replacements = new Map<string, Column>();
	rowColumns.forEach((column, index) => replacements.set(column.id, without[index]!));
	return { ...state, columns: state.columns.map((column) => replacements.get(column.id) ?? column) };
}

/** The active tile of a group (active tab first, else its first tab). */
export function groupFocusId(group: TabGroup, tiles: StudySpaceState["tiles"]): string | null {
	if (group.activeTabId && tiles[group.activeTabId]) return group.activeTabId;
	return group.tabIds.find((id) => tiles[id]) ?? null;
}
