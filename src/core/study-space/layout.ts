/**
 * 03-T142 — pure layout rules for the study-space tile strip. No React, no DOM,
 * no IO: the shell imports these through `@/src/core` (see eslint.config.mjs)
 * and the same rules are pinned by tests/study-space-layout.test.ts.
 *
 * A workspace is an endless horizontal strip of columns. Each column holds at
 * least one group; a group holds at least one tab of ANY kind (pdf / note /
 * slides / chat together). A group's `split` is shared by its column (the
 * height fraction of the first group when more than one). Every action is pure
 * and returns the SAME object reference when irrelevant.
 */
import { isTileKind, type TileKind, type TileRef, type VisibleContextEntry } from "./kinds.ts";
import { absorbEmptyColumns } from "./fill.ts";
import { overviewDropAction, type OverviewDrop } from "./overview.ts";
import type { DropAction } from "./dnd.ts";
import {
	BASE_ROW_ID,
	columnsInRow,
	gridReadingOrder,
	groupFocusId,
	nextRowId,
	pruneGrid,
	reorderColumnInRow,
	rowForTile,
	rowIdOfColumn,
	rowsOf,
	type GridRow,
} from "./grid.ts";

export type { OpenTileOptions, StudySpaceApi, TileComponentProps, TileKind, TileRef, VisibleContextEntry } from "./kinds.ts";
export type { GridRow } from "./grid.ts";

/** The single persisted key. Older/later `lh.studyspace.*` keys are never used. */
export const STUDY_SPACE_STORAGE_KEY = "lh.studyspace.v1";

export type ColumnWidth = "third" | "half" | "twothirds" | "full";

/** T158 — the four screen quarters a window can occupy. `t`/`b` is the
 *  vertical slot inside a half-width column; `l`/`r` selects the column. */
export type Quarter = "tl" | "tr" | "bl" | "br";

export const QUARTERS: readonly Quarter[] = ["tl", "tr", "bl", "br"];

export function isQuarter(value: unknown): value is Quarter {
	return typeof value === "string" && (QUARTERS as readonly string[]).includes(value);
}

/** The exact pre-quarter layout, captured once on the first `setQuarter`.
 *  Moving between corners never overwrites it, so `restoreQuarter` is a true
 *  undo rather than a second destructive rearrangement. */
export interface QuarterSnapshot {
	columns: Column[];
	rows?: GridRow[];
	focusedTileId: string | null;
	activeGroupId?: string;
}

/* ---- FIX C — non-destructive pane scale / position modes ---- */

/** Exact cycling order. `tabbed` is the ordinary multi-tab tiling. */
export type PaneScale = "tabbed" | "quarter" | "half" | "full";
export const PANE_SCALE_CYCLE: readonly PaneScale[] = ["tabbed", "quarter", "half", "full"];

/** Corners are clockwise from top-left; edges are clockwise from left. */
export type PaneAnchor =
	| "top-left" | "top-right" | "bottom-right" | "bottom-left"
	| "left" | "top" | "right" | "bottom";
export const PANE_CORNER_ANCHORS: readonly PaneAnchor[] = ["top-left", "top-right", "bottom-right", "bottom-left"];
export const PANE_EDGE_ANCHORS: readonly PaneAnchor[] = ["left", "top", "right", "bottom"];

/** The input/output shape of `paneGeometry` (a plain workspace rectangle). */
export interface PaneRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function paneAnchorsForScale(scale: PaneScale): readonly PaneAnchor[] {
	if (scale === "quarter") return PANE_CORNER_ANCHORS;
	if (scale === "half") return PANE_EDGE_ANCHORS;
	return [];
}

/** Anchor a newly scaled pane at the first corner/edge for that scale. */
export function defaultPaneAnchor(scale: PaneScale): PaneAnchor {
	return paneAnchorsForScale(scale)[0] ?? "top-left";
}

/** A view-only marker: the focused pane is rendered at this scale/anchor while
 *  every tab, column and group stays exactly where it is in the store. */
export interface PaneState {
	tileId: string;
	scale: Exclude<PaneScale, "tabbed">;
	anchor: PaneAnchor;
}

/** Width as a fraction of the strip's VISIBLE width. `full` may overflow and scroll. */
export const COLUMN_FRACTIONS: Readonly<Record<ColumnWidth, number>> = {
	third: 1 / 3,
	half: 1 / 2,
	twothirds: 2 / 3,
	full: 1,
};

export const COLUMN_CYCLE: readonly ColumnWidth[] = ["third", "half", "twothirds", "full"];

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;
/** T154 — vertical tiling: every stacked window keeps at least 240px, and a
 *  column holds at most three windows. Heights are persisted per group. */
export const GROUP_MIN_HEIGHT = 240;
export const MAX_GROUPS_PER_COLUMN = 3;
/** Starting height for a group with no persisted pixels (split in two when a
 *  window is stacked). The DOM scales these weights into the real column. */
export const DEFAULT_GROUP_HEIGHT = 480;
/** Exact pixel floor for columns. */
export const COLUMN_MIN_WIDTH = 240;
export const FILES_MIN_WIDTH = 220;
export const FILES_MAX_WIDTH = 360;
export const FILES_DEFAULT_WIDTH = 280;

/**
 * Vestigial float marker. Floating windows were removed from the study-space
 * UI (T155); this minimal record is kept only so the T158 shortcut guards can
 * still express "fullscreen/tiling refuses a floating tile" in pure code/tests.
 * No component renders it.
 */
export interface FloatRect { x: number; y: number; width: number; height: number }
export interface FloatingTile extends FloatRect {
	z: number;
	originColumnId?: string;
	index?: number;
	activeTabId?: string;
	groupId?: string;
	/** T156 — every tab travelling with a vestigial float marker. */
	tabIds?: string[];
}
export const FLOATING_MIN_WIDTH = 240;
export const FLOATING_MIN_HEIGHT = 180;

/** The tab ids carried by a float, always at least its own id. */
export function floatingTabIds(id: string, entry: FloatingTile): string[] {
	const ids = Array.isArray(entry?.tabIds)
		? entry.tabIds.filter((candidate): candidate is string => typeof candidate === "string" && Boolean(candidate))
		: [];
	return ids.length ? [...new Set(ids)] : [id];
}

/** One Chrome-like tab stack inside a column. */
export interface TabGroup {
	id: string;
	tabIds: string[];
	activeTabId: string;
}

export interface Column {
	id: string;
	width: ColumnWidth;
	groups: TabGroup[];
	/** Height fraction of the first stacked group; ignored with one group. */
	split: number;
	/** T154 — persisted pixel heights of the groups, top to bottom. Aligned
	 *  with `groups` by index; absent until a column is actually stacked or
	 *  its divider is dragged. Each entry is at least GROUP_MIN_HEIGHT. */
	heights?: number[];
	/** Exact persisted pixel width. When absent, `width` is the preset. */
	pxWidth?: number;
	/** T156 — row this column scrolls in. Absence means the base row. */
	rowId?: string;
}

/** All tab ids in a column, groups top-to-bottom. Single source of truth.
 *  Defensive about legacy/partial shapes so callers never throw. */
export function columnTileIds(column: Column): string[] {
	if (!column || !Array.isArray(column.groups)) return [];
	return column.groups.flatMap((group) => Array.isArray(group?.tabIds) ? group.tabIds : []);
}

/** Every group in every column, left-to-right then top-to-bottom. */
export function allGroups(state: StudySpaceState): TabGroup[] {
	return state.columns.flatMap((column) => column.groups);
}

/** The column + group containing `id`, or undefined. */
export function groupForTile(state: StudySpaceState, id: string): { column: Column; group: TabGroup } | undefined {
	for (const column of state.columns) {
		for (const group of column.groups) {
			if (group.tabIds.includes(id)) return { column, group };
		}
	}
	return undefined;
}

export interface StudySpaceState {
	columns: Column[];
	/** T156 — horizontal scroll rows. Absence means a single base row. */
	rows?: GridRow[];
	tiles: Record<string, TileRef>;
	focusedTileId: string | null;
	/** Last group a file/note joined. */
	activeGroupId?: string;
	filesWidth: number;
	filesCollapsed: boolean;
	overviewOpen: boolean;
	/** T158 — fullscreen is a VIEW of one window: no column/tab is removed, so
	 *  exiting restores the exact layout. Transient; never persisted. */
	fullscreenTileId?: string | null;
	/** T158 — the quarter the focused window was last placed in, so
	 *  Ctrl+Alt+Arrow can move to the adjacent quarter. */
	quarter?: { tileId: string; quadrant: Quarter } | null;
	/** FIX C — the untouched layout saved before quarter mode, for restore. */
	quarterSnapshot?: QuarterSnapshot | null;
	/** FIX C — transient scale/anchor of the focused pane. View state only;
	 *  never changes columns, groups, tabs or their content. */
	pane?: PaneState | null;
	/** FIX — Ctrl+Alt+S size cycle: current → half → fullscreen → current. */
	sizeCycle?: { tileId: string; columnId: string; previousWidth: ColumnWidth } | null;
	/** Vestigial float marker: floating windows were removed from the UI, but
	 *  T158's pure guards still treat a marked tile as un-tileable. */
	floating?: Record<string, FloatingTile>;
}

export interface OpenOpts {
	columnId?: string;
	newColumn?: boolean;
	focus?: boolean;
}

export type StudySpaceAction =
	| { type: "open"; tile: TileRef; opts?: OpenOpts }
	| { type: "close"; id: string }
	| { type: "focus"; id: string }
	| { type: "moveTile"; id: string; toColumnId: string; index?: number; newColumn?: boolean; insertBefore?: boolean; width?: ColumnWidth }
	| { type: "stackTile"; id: string; ontoId: string }
	/** T154 — move the focused window's whole group above/below another
	 *  window, creating a SEPARATE group (never a tab). */
	| { type: "stackWindow"; id: string; ontoId: string; edge?: "top" | "bottom" }
	/** T154 — pull a stacked window back out into its own column. */
	| { type: "unstackWindow"; id: string }
	/** T154 — move a whole window up/down; at the edge, split into the
	 *  neighbouring column. */
	| { type: "moveWindow"; id: string; direction: -1 | 1 }
	| { type: "swapWithNeighbour"; id: string; direction: -1 | 1 }
	| { type: "unstackToSide"; id: string; direction?: -1 | 1 }
	| { type: "cycleWindowSize"; id: string }
	/** T154 — focus the active tab of the group above/below in this column. */
	| { type: "focusStackedWindow"; id: string; direction: -1 | 1 }
	/** T154 — persist divider-dragged pixel heights (each >= 240px). */
	| { type: "setGroupHeights"; columnId: string; heights: number[] }
	| { type: "splitTile"; id: string; newColumn?: boolean }
	| { type: "joinTab"; id: string; ontoId: string }
	| { type: "reorderTab"; id: string; toGroupId: string; index: number }
	| { type: "splitTab"; id: string }
	| { type: "setActiveTab"; groupId: string; tabId: string }
	| { type: "resetSizes" }
	| { type: "resizeColumn"; columnId: string; width: ColumnWidth }
	| { type: "setColumnPxWidth"; columnId: string; width: number }
	| { type: "cycleWidth"; columnId: string }
	| { type: "setSplit"; columnId: string; split: number }
	| { type: "moveColumn"; columnId: string; toIndex: number }
	| { type: "moveFocus"; direction: -1 | 1 }
	| { type: "moveFocusedColumn"; direction: -1 | 1 }
	/** T156 — grid rows. `addRow` with a tileId moves it into the new row. */
	| { type: "addRow"; atIndex?: number; tileId?: string }
	| { type: "removeRow"; rowId: string }
	| { type: "moveTileToRow"; id: string; toRowId: string; columnId?: string; newColumn?: boolean; insertBefore?: boolean; groupId?: string }
	| { type: "moveFocusRow"; direction: -1 | 1 }
	| { type: "moveFocusedTileRow"; direction: -1 | 1 }
	| { type: "setFilesWidth"; width: number }
	| { type: "toggleFilesCollapsed" }
	| { type: "setOverview"; open: boolean }
	| { type: "overviewDrop"; id: string; drop: OverviewDrop }
	// ---- T158 tiling shortcuts (additive; see the reducer section below) ----
	/** Move the focused TAB into the neighbouring column's window as a tab. */
	| { type: "joinNeighbour"; id: string; direction: -1 | 1 }
	/** Pull the focused tab out into its own column beside its window. */
	| { type: "splitOut"; id: string }
	/** Add the focused tab as a separate stacked window above/below. */
	| { type: "stackFocused"; id: string; edge: "top" | "bottom" }
	/** Gather every tab on the strip into the focused window. */
	| { type: "gatherStrip"; id: string }
	/** Spread all tabs of the focused window into one column each. */
	| { type: "spreadWindow"; id: string }
	/** Place the focused window in one quarter of the visible screen. */
	| { type: "setQuarter"; id: string; quadrant: Quarter }
	/** FIX C — put the saved pre-quarter layout back (no-op without a snapshot). */
	| { type: "restoreQuarter" }
	/** Set the focused pane's scale exactly (`tabbed` clears the pane view). */
	| { type: "setPaneScale"; mode: PaneScale; anchor?: PaneAnchor }
	| { type: "resizePane"; direction: "left" | "right" | "up" | "down" }
	/** Cycle tabbed → quarter → half → full → tabbed (delta -1 walks back). */
	| { type: "cyclePaneScale"; delta: -1 | 1 }
	/** Cycle the pane's anchor clockwise (direction -1 counter-clockwise). */
	| { type: "movePane"; direction: -1 | 1 | "left" | "right" | "up" | "down" }
	/** Cycle the focused column's width one preset step (1/3 → 1/2 → 2/3 → full). */
	| { type: "stepColumnWidth"; id: string; direction: -1 | 1 }
	/** Fullscreen one window (null restores the untouched layout). */
	| { type: "setFullscreen"; id: string | null }
	/** Vestigial marker used by T158's float-aware pure guards (no UI). */
	| { type: "floatTile"; id: string }
	| { type: "dockTile"; id: string; columnId?: string; index?: number; ontoId?: string; activeTabId?: string }
	| DropAction;

/** Storage seam — localStorage by default, injectable in tests. */
export type StudySpaceStorage = Pick<Storage, "getItem" | "setItem">;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

/** Drop a tile's vestigial float marker (floats are no longer rendered). */
function omitFloating(floating: Record<string, FloatingTile> | undefined, id: string): Record<string, FloatingTile> | undefined {
	if (!floating || !(id in floating)) return floating;
	const next = { ...floating };
	delete next[id];
	return next;
}

function clampSplit(value: number): number {
	return clamp(value, SPLIT_MIN, SPLIT_MAX);
}

/** Coerce a persisted heights array to aligned, finite, floored pixels. */
export function clampGroupHeights(heights: unknown, count?: number): number[] | undefined {
	if (!Array.isArray(heights)) return undefined;
	const length = count === undefined ? heights.length : Math.max(0, Math.trunc(count));
	const out: number[] = [];
	for (let i = 0; i < length; i++) {
		const value = heights[i];
		out.push(isFiniteNumberLike(value) ? Math.max(GROUP_MIN_HEIGHT, Math.round(value)) : GROUP_MIN_HEIGHT);
	}
	return out;
}

function isFiniteNumberLike(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/**
 * T154 — pure divider rule. `index` is the divider ABOVE group `index + 1`:
 * its two neighbours trade pixels while both stay at or above 240px and their
 * sum is preserved. Other windows keep their heights.
 */
export function resizeGroupHeights(heights: number[], index: number, upper: number): number[] {
	if (!Array.isArray(heights) || !isFiniteNumberLike(index) || !isFiniteNumberLike(upper)) return heights;
	const at = Math.trunc(index);
	const lowerAt = at + 1;
	if (at < 0 || lowerAt >= heights.length) return heights;
	const current = clampGroupHeights(heights) ?? heights;
	const pair = (current[at] ?? GROUP_MIN_HEIGHT) + (current[lowerAt] ?? GROUP_MIN_HEIGHT);
	const upperHeight = clamp(Math.round(upper), GROUP_MIN_HEIGHT, pair - GROUP_MIN_HEIGHT);
	const next = [...current];
	next[at] = upperHeight;
	next[lowerAt] = pair - upperHeight;
	return next;
}

/** Seed/split a window's height when a new group is inserted at `index`. The
 *  neighbour above (or below at the top edge) donates half of its pixels. */
function splitHeightsAt(heights: number[] | undefined, count: number, index: number): number[] {
	const base = heights && heights.length === count
		? clampGroupHeights(heights, count)!
		: Array.from({ length: count }, () => DEFAULT_GROUP_HEIGHT);
	// The old group above the insertion donates half its pixels; at the top
	// edge it is the old first group (new index 1).
	const donor = index > 0 ? index - 1 : 0;
	const donorHeight = Math.max(GROUP_MIN_HEIGHT * 2, base[donor] ?? DEFAULT_GROUP_HEIGHT);
	const half = Math.floor(donorHeight / 2);
	const next = [...base];
	next[donor] = half;
	next.splice(index, 0, half);
	return clampGroupHeights(next) ?? next;
}

/** Index of the group nearest `center` (above first, then below) that passes
 *  `allowed`. Used to find the neighbour that inherits or donates pixels. */
function nearestIndex(
	groups: readonly TabGroup[], center: number, allowed: (group: TabGroup) => boolean,
): number {
	for (let offset = 0; offset < groups.length; offset++) {
		const below = center + offset;
		if (below < groups.length && allowed(groups[below]!)) return below;
		const above = center - offset;
		if (offset > 0 && above >= 0 && allowed(groups[above]!)) return above;
	}
	return -1;
}

/**
 * Carry persisted heights across any mutation that changes a column's group
 * membership. Heights are matched by group id; pixels of removed groups go to
 * their nearest surviving neighbour (above first), and a fresh group splits
 * that neighbour's pixels. Columns without heights stay untouched.
 */
function reconcileHeights(before: readonly Column[], after: Column[]): Column[] {
	return after.map((column) => {
		const previous = before.find((candidate) => candidate.id === column.id);
		if (!previous || !column.heights) return column;
		const oldHeights = clampGroupHeights(previous.heights, previous.groups.length);
		if (!oldHeights || oldHeights.length !== previous.groups.length) return column;
		const oldMap = new Map(previous.groups.map((group, index) => [group.id, oldHeights[index]!]));
		const heights = column.groups.map((group) => oldMap.get(group.id) ?? 0);
		previous.groups.forEach((group, index) => {
			if (column.groups.some((candidate) => candidate.id === group.id)) return;
			const survivor = nearestIndex(previous.groups, index,
				(candidate) => column.groups.some((kept) => kept.id === candidate.id));
			if (survivor < 0) return;
			const target = column.groups.findIndex((kept) => kept.id === previous.groups[survivor]!.id);
			if (target >= 0) heights[target] = (heights[target] ?? 0) + oldHeights[index]!;
		});
		column.groups.forEach((group, index) => {
			if (oldMap.has(group.id)) return;
			const donor = nearestIndex(column.groups, index,
				(candidate) => oldMap.has(candidate.id) && candidate.id !== group.id);
			if (donor >= 0 && (heights[donor] ?? 0) >= GROUP_MIN_HEIGHT * 2) {
				const half = Math.floor(heights[donor]! / 2);
				heights[index] = half;
				heights[donor] = heights[donor]! - half;
			} else {
				heights[index] = GROUP_MIN_HEIGHT;
			}
		});
		return { ...column, heights: clampGroupHeights(heights, column.groups.length) };
	});
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/** Exact column width: finite, never below the 240px floor. Invalid → null.
 *  The caller uses `null` to signal a no-op and keep the state reference. */
export function clampColumnWidth(value: unknown): number | null {
	if (!isFiniteNumber(value)) return null;
	return Math.max(COLUMN_MIN_WIDTH, value);
}

function isColumnWidth(value: unknown): value is ColumnWidth {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(COLUMN_FRACTIONS, value);
}

/** Every group in every column (used for global id generation). */
function allGroupsOf(columns: readonly Column[]): TabGroup[] {
	return columns.flatMap((column) => column.groups);
}

/** Deterministic, collision-free group id derived from ALL existing group ids. */
function nextGroupId(groups: readonly TabGroup[]): string {
	let max = 0;
	for (const group of groups) {
		const match = /^g-(\d+)$/.exec(group.id);
		if (match) max = Math.max(max, Number(match[1]));
	}
	let candidate = `g-${max + 1}`;
	const used = new Set(groups.map((g) => g.id));
	while (used.has(candidate)) candidate = `g-${max + 1}-${candidate.length}`;
	return candidate;
}

/** Generate a group id that is not in `used`, for migration across columns. */
function nextGroupIdAvoiding(used: Set<string>): string {
	let max = 0;
	for (const id of used) {
		const match = /^g-(\d+)$/.exec(id);
		if (match) max = Math.max(max, Number(match[1]));
	}
	let candidate = `g-${max + 1}`;
	while (used.has(candidate)) candidate = `g-${max + 1}-${candidate.length}`;
	return candidate;
}

/** A fresh single-tab group. */
function makeGroup(tabIds: string[] = [], id?: string): TabGroup {
	const ids = [...new Set(tabIds)];
	return { id: id ?? `g-${ids[0] ?? "new"}`, tabIds: ids, activeTabId: ids[0] ?? "" };
}

/** A column holding exactly one fresh group, with a globally unique group id. */
function makeColumn(id: string, allColumns: readonly Column[], tabIds: string[] = [], rowId?: string): Column {
	return {
		id,
		width: "half",
		groups: [makeGroup(tabIds, nextGroupId(allGroupsOf(allColumns)))],
		split: 0.5,
		...(rowId && rowId !== BASE_ROW_ID ? { rowId } : {}),
	};
}

/** Repoint a column at a row, including the implicit base row. */
function withRowId(column: Column, rowId: string): Column {
	return rowId === BASE_ROW_ID ? column : { ...column, rowId };
}

/** Where a newly opened tile goes: the focused tile's row, else the last row. */
function defaultOpenRowId(state: StudySpaceState): string {
	return state.focusedTileId ? rowForTile(state, state.focusedTileId) : rowsOf(state).at(-1)!.id;
}

export function emptyStudySpace(): StudySpaceState {
	return {
		columns: [{ id: "col-1", width: "half", groups: [], split: 0.5, rowId: BASE_ROW_ID }],
		rows: [{ id: BASE_ROW_ID, scratch: true }],
		tiles: {},
		focusedTileId: null,
		filesWidth: FILES_DEFAULT_WIDTH,
		filesCollapsed: false,
		overviewOpen: false,
	};
}

/**
 * Ctrl/Cmd+click asks for a new column, but only when the file is NOT already
 * open. A duplicate open must focus the existing tile and leave columns alone.
 */
export function openFileOptions(existing: boolean, opts?: { newColumn?: boolean; focus?: boolean }): OpenOpts {
	return { newColumn: !existing && Boolean(opts?.newColumn), focus: opts?.focus };
}

/** Deterministic, collision-free column id derived from the existing `col-N` ids. */
function nextColumnId(columns: readonly Column[]): string {
	let max = 0;
	for (const column of columns) {
		const match = /^col-(\d+)$/.exec(column.id);
		if (match) max = Math.max(max, Number(match[1]));
	}
	let candidate = `col-${max + 1}`;
	const used = new Set(columns.map((c) => c.id));
	while (used.has(candidate)) candidate = `col-${max + 1}-${candidate.length}`;
	return candidate;
}

/** Rows top to bottom, then columns left to right, tabs top to bottom in each
 *  group, then floats in z order. Multi-tab floats contribute every tab. */
export function readingOrder(state: StudySpaceState): string[] {
	return gridReadingOrder(state);
}

/**
 * Index at which `id` should be inserted into `ontoId`'s group so the visual
 * order matches a drop before/after the target tab. The source is conceptually
 * removed first, so a source already ahead of the target shifts the slot left.
 * `-1` when either id is unknown or already co-located with the target.
 */
export function stackInsertIndex(
	state: StudySpaceState,
	id: string,
	ontoId: string,
	before: boolean,
): number {
	if (!id || id === ontoId || !state.tiles[id] || !state.tiles[ontoId]) return -1;
	const home = groupForTile(state, ontoId);
	if (!home) return -1;
	const groupIds = home.group.tabIds;
	const ontoAt = groupIds.indexOf(ontoId);
	const sourceAt = groupIds.indexOf(id);
	const targetAt = sourceAt >= 0 && sourceAt < ontoAt ? ontoAt - 1 : ontoAt;
	return before ? targetAt : targetAt + 1;
}

function columnIndexOf(state: StudySpaceState, tileId: string): number {
	return state.columns.findIndex((column) => columnTileIds(column).includes(tileId));
}

/** The group containing `id`, or undefined. */
function groupFor(state: StudySpaceState, id: string): { column: Column; group: TabGroup } | undefined {
	return groupForTile(state, id);
}

/** The group with a given id, or undefined. */
export function groupById(state: StudySpaceState, id: string): TabGroup | undefined {
	for (const column of state.columns) {
		const group = column.groups.find((candidate) => candidate.id === id);
		if (group) return group;
	}
	return undefined;
}

/**
 * Layout invariants (03-T142). An empty = ok. The one permitted exception is
 * a single root column with zero groups when the workspace has no tiles.
 */
export function assertLayoutInvariant(state: StudySpaceState): string[] {
	const errors: string[] = [];
	if (!state || !Array.isArray(state.columns)) return ["columns is not an array"];
	if (state.rows !== undefined) {
		if (!Array.isArray(state.rows) || state.rows.length === 0) {
			errors.push("rows must be a non-empty array");
		} else {
			const rowIds = new Set<string>();
			for (const row of state.rows) {
				if (!row || typeof row.id !== "string" || !row.id) errors.push("a row has no id");
				else if (rowIds.has(row.id)) errors.push(`duplicate row id ${row.id}`);
				else rowIds.add(row.id);
			}
			for (const column of state.columns) {
				if (column.rowId !== undefined && !rowIds.has(column.rowId)) {
					errors.push(`column ${column.id} has unknown rowId ${column.rowId}`);
				}
			}
		}
	}
	const floating = state.floating && typeof state.floating === "object" ? state.floating : {};
	const floatingIds = new Set<string>();
	for (const [id, entry] of Object.entries(floating)) {
		for (const tabId of floatingTabIds(id, entry)) {
			floatingIds.add(tabId);
			if (!state.tiles || !state.tiles[tabId]) errors.push(`floating ${tabId} has no tile`);
		}
	}
	const placed = new Map<string, string>();
	for (const column of state.columns) {
		if (!Array.isArray(column.groups)) {
			errors.push(`column ${column.id} has no groups array`);
			continue;
		}
		for (const group of column.groups) {
			if (!Array.isArray(group.tabIds) || group.tabIds.length === 0) {
				errors.push(`group ${group.id} has no tabs`);
				continue;
			}
			if (!group.tabIds.includes(group.activeTabId)) {
				errors.push(`group ${group.id} activeTabId is not a tab`);
			}
			for (const id of group.tabIds) {
				if (!state.tiles[id]) {
					if (!errors.includes(`tab ${id} has no tile`)) errors.push(`tab ${id} has no tile`);
				}
				if (placed.has(id)) {
					if (!errors.includes(`tile ${id} appears in more than one place`)) {
						errors.push(`tile ${id} appears in more than one place`);
					}
				} else placed.set(id, `${column.id}/${group.id}`);
			}
		}
	}
	const empty = state.columns.length === 1 && state.columns[0]!.groups.length === 0
		&& Object.keys(state.tiles).length === 0;
	if (!empty && state.columns.some((column) => column.groups.length === 0)) {
		errors.push("a non-root column has no groups");
	}
	return errors;
}

/** Removes every occurrence of the given ids from all groups. Returns fresh columns. */
function removeIdsFromLayout(state: StudySpaceState, ids: readonly string[]): Column[] {
	const gone = new Set(ids);
	if (!gone.size) return state.columns;
	return state.columns.map((column) => ({
		...column,
		groups: column.groups
			.map((group) => ({ ...group, tabIds: group.tabIds.filter((candidate) => !gone.has(candidate)) }))
			.filter((group) => group.tabIds.length > 0)
			.map((group) => gone.has(group.activeTabId)
				? { ...group, activeTabId: group.tabIds[group.tabIds.length - 1]! }
				: group),
	}));
}

/** Removes every occurrence of `id` from all groups. Returns fresh columns. */
function removeFromLayout(state: StudySpaceState, id: string): Column[] {
	return removeIdsFromLayout(state, [id]);
}

/** Prune groups that became empty, then columns that became empty. */
function pruneEmptyGroups(columns: Column[]): Column[] {
	const withGroups = columns.map((column) => ({
		...column,
		groups: column.groups.filter((group) => group.tabIds.length > 0),
	}));
	return absorbEmptyColumns(withGroups, []);
}

/** The group a new file/note joins: focused tab, else activeGroupId, else the
 *  last column of `preferredRowId` (never a column in another row). */
function joinTargetGroup(state: StudySpaceState, preferredRowId?: string): { columnIndex: number; groupIndex: number } {
	if (state.focusedTileId) {
		const home = groupFor(state, state.focusedTileId);
		if (home) {
			return {
				columnIndex: state.columns.indexOf(home.column),
				groupIndex: home.column.groups.indexOf(home.group),
			};
		}
	}
	if (state.activeGroupId) {
		for (let ci = 0; ci < state.columns.length; ci++) {
			const gi = state.columns[ci]!.groups.findIndex((group) => group.id === state.activeGroupId);
			if (gi >= 0 && (!preferredRowId || rowIdOfColumn(state.columns[ci]) === preferredRowId)) {
				return { columnIndex: ci, groupIndex: gi };
			}
		}
	}
	const rowColumns = preferredRowId ? columnsInRow(state, preferredRowId) : state.columns;
	const last = rowColumns.at(-1);
	const ci = last ? state.columns.indexOf(last) : state.columns.length;
	const column = state.columns[ci];
	if (column?.groups.length) return { columnIndex: ci, groupIndex: column.groups.length - 1 };
	// A one-column empty workspace: create the first group in place.
	return { columnIndex: ci, groupIndex: 0 };
}

/**
 * The one mutation entry point. Unknown actions and no-ops return the exact
 * input reference; nothing (including `TileRef.state`) is ever mutated.
 * Every changed layout is reconciled once, so a row whose last tile leaves
 * disappears automatically.
 */
export function studySpaceReducer(state: StudySpaceState, action: StudySpaceAction): StudySpaceState {
	const next = reduce(state, action);
	return next === state ? state : pruneGrid(next);
}

function reduce(state: StudySpaceState, action: StudySpaceAction): StudySpaceState {
	switch (action.type) {
		case "open": {
			const tile = action.tile;
			if (!tile || typeof tile.id !== "string" || !tile.id) return state;
			const opts = action.opts ?? {};
			if (state.tiles[tile.id]) {
				const home = groupForTile(state, tile.id);
				if (opts.focus === false) return state;
				if (state.focusedTileId === tile.id && (!home || home.group.activeTabId === tile.id)) return state;
				return {
					...state,
					focusedTileId: tile.id,
					...(home ? {
						columns: state.columns.map((column) => column.id === home.column.id ? {
							...column,
							groups: column.groups.map((group) => group.id === home.group.id
								? { ...group, activeTabId: tile.id }
								: group),
						} : column),
						activeGroupId: home.group.id,
					} : {}),
				};
			}
			// A NEW chat always gets its own column, even without `newColumn`.
			const isNewChat = tile.kind === "chat";
			let columns = state.columns;
			let target: number;
			let groupIndex = 0;
			if (opts.newColumn || isNewChat) {
				target = opts.columnId ? columns.findIndex((column) => column.id === opts.columnId) : -1;
				if (opts.columnId && target < 0) return state;
				const rowId = target >= 0 ? rowIdOfColumn(columns[target]) : defaultOpenRowId(state);
				const at = target >= 0 ? target + 1 : columns.length;
				columns = [...columns.slice(0, at), makeColumn(nextColumnId(columns), columns, [], rowId), ...columns.slice(at)];
				target = at;
				groupIndex = 0;
				// The only empty column permitted is the single empty root. Fill
				// it in place instead of leaving a zombie column behind.
				if (state.columns.length === 1 && state.columns[0]!.groups.length === 0) {
					const root = columns[0]!;
					const fresh = columns[1]!;
					columns = [{ ...withRowId(root, rowId), groups: fresh.groups }, ...columns.slice(2)];
					target = 0;
				}
			} else if (opts.columnId) {
				target = columns.findIndex((column) => column.id === opts.columnId);
				if (target < 0) return state;
				const at = joinTargetGroupForColumn(state, columns, target);
				groupIndex = at;
			} else {
				const rowId = defaultOpenRowId(state);
				// An empty, user-added row has no placeholder column: create one.
				if (!columnsInRow(state, rowId).length) {
					const at = columns.length;
					columns = [...columns, makeColumn(nextColumnId(columns), columns, [], rowId)];
				}
				const at = joinTargetGroup(state, rowId);
				target = Math.min(at.columnIndex, columns.length - 1);
				groupIndex = at.groupIndex;
			}
			if (!columns[target]) return state;
			// T154 — a column holds at most three windows.
			if (groupIndex >= columns[target]!.groups.length
				&& columns[target]!.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const nextColumns = columns.map((column, index) => {
				if (index !== target) return column;
				// A fresh group inside a stacked column needs a height slot.
				const groups = column.groups.slice();
				if (!groups[groupIndex]) groups[groupIndex] = makeGroup([], nextGroupId(allGroupsOf(columns)));
				const group = groups[groupIndex]!;
				groups[groupIndex] = {
					...group,
					tabIds: [...group.tabIds, tile.id],
					activeTabId: tile.id,
				};
				return { ...column, groups };
			});
			const reconciled = reconcileHeights(state.columns, nextColumns);
			const nextGroup = reconciled[target]!.groups[groupIndex]!;
			return {
				...state,
				columns: reconciled,
				tiles: { ...state.tiles, [tile.id]: tile },
				focusedTileId: opts.focus === false ? state.focusedTileId : tile.id,
				activeGroupId: nextGroup.id,
			};
		}
		case "close": {
			if (!action.id || !state.tiles[action.id]) return state;
			const home = groupFor(state, action.id);
			const closedWasActive = Boolean(home && home.group.activeTabId === action.id);
			let nextFocus = state.focusedTileId;
			let neighbour: string | null = null;
			if (home && home.group.tabIds.length > 1) {
				const at = home.group.tabIds.indexOf(action.id);
				neighbour = home.group.tabIds[at - 1] ?? home.group.tabIds[at + 1] ?? null;
			}
			if (state.focusedTileId === action.id) {
				// Nearest neighbour in the SAME group first, else reading order.
				if (neighbour !== null) {
					nextFocus = neighbour;
				} else {
					const order = readingOrder(state).filter((id) => id !== action.id);
					const at = readingOrder(state).indexOf(action.id);
					nextFocus = at > 0 ? order[at - 1]! : (order[0] ?? null);
				}
			}
			if (closedWasActive && neighbour !== null) {
				// Closing the active tab focuses and activates its nearest neighbour.
				nextFocus = neighbour;
			}
			const tiles = { ...state.tiles };
			delete tiles[action.id];
			// T154 — the closed window's pixels go to its neighbour in the same
			// column (above first), so the column keeps its total height.
			let columns = reconcileHeights(state.columns, pruneEmptyGroups(removeFromLayout(state, action.id)));
			// The surviving group's active tab follows the nearest neighbour when
			// the closed tile was the active one — independent of focus, so the
			// group invariant holds even when no tile was focused.
			const survivorActive = closedWasActive ? neighbour : null;
			if (survivorActive && home) {
				const survivor = columns.find((column) => column.id === home.column.id)
					?.groups.find((group) => group.id === home.group.id);
				if (survivor) {
					columns = columns.map((column) => column.id === home.column.id
						? { ...column, groups: column.groups.map((group) =>
							group.id === home.group.id ? { ...group, activeTabId: survivorActive } : group) }
						: column);
				}
			}
			let activeGroupId = state.activeGroupId;
			if (activeGroupId && !columns.some((column) => column.groups.some((group) => group.id === activeGroupId))) {
				activeGroupId = nextFocus ? groupFor({ ...state, columns }, nextFocus)?.group.id : undefined;
			}
			return {
				...state,
				columns,
				tiles,
				focusedTileId: nextFocus,
				activeGroupId,
				// A stale fullscreen/pane marker would swallow the next Escape and
				// make Ctrl+Alt+F look dead after the tile was closed.
				...(state.fullscreenTileId === action.id ? { fullscreenTileId: null } : {}),
				...(state.pane?.tileId === action.id ? { pane: null } : {}),
				...(state.quarter?.tileId === action.id ? { quarter: null } : {}),
			};
		}
		case "resetSizes": {
			const needsReset = state.columns.some((column) => column.width !== "full" || column.split !== 0.5
				|| column.pxWidth !== undefined || column.heights !== undefined);
			if (!needsReset) return state;
			return {
				...state,
				columns: state.columns.map(({ pxWidth: _pxWidth, heights: _heights, ...column }) => ({
					...column, width: "full" as const, split: 0.5,
				})),
			};
		}
		case "focus": {
			if (!action.id || !state.tiles[action.id] || state.focusedTileId === action.id) return state;
			return { ...state, focusedTileId: action.id };
		}
		case "moveTile": {
			const { id, toColumnId, index, newColumn, width } = action;
			if (!id || !state.tiles[id]) return state;
			const originalTarget = state.columns.findIndex((column) => column.id === toColumnId);
			if (originalTarget < 0) return state;
			const sourceWidthId = groupFor(state, id)?.column.id;
			// Remove from EVERY group first, then insert — never two copies.
			let columns = removeFromLayout(state, id);
			let target = originalTarget;
			if (newColumn) {
				// Find the anchor in the PRUNED columns: an empty source column
				// before it shifts its index. insertBefore targets the leading
				// slot (overview left edge) instead of the trailing one.
				const anchorId = state.columns[originalTarget]?.id;
				const anchorIndex = anchorId ? columns.findIndex((column) => column.id === anchorId) : -1;
				const at = (anchorIndex >= 0 ? anchorIndex : target) + (action.insertBefore ? 0 : 1);
				columns.splice(at, 0, makeColumn(nextColumnId(columns), columns));
				target = at;
			}
			const bucket = columns[target];
			if (!bucket) return state;
			// T154 — a column holds at most three windows.
			if (bucket.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const at = isFiniteNumber(index) ? clamp(Math.trunc(index), 0, bucket.groups.length) : bucket.groups.length;
			const group = makeGroup([id], nextGroupId(allGroupsOf(columns)));
			bucket.groups.splice(at, 0, group);
			columns = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			if (isColumnWidth(width)) {
				for (const column of columns) {
					if (column.id === sourceWidthId || column.id === bucket.id) {
						column.width = width;
					}
				}
			}
			return { ...state, columns, activeGroupId: group.id };
		}
		case "stackTile":
			// Legacy alias: joining a tab appends it to the target's group.
			// Vertical stacking uses `stackWindow` (T154), never this path.
			return studySpaceReducer(state, { type: "joinTab", id: action.id, ontoId: action.ontoId });
		case "stackWindow": {
			const { id, ontoId } = action;
			const edge = action.edge ?? "bottom";
			if (!id || !ontoId || id === ontoId || !state.tiles[id] || !state.tiles[ontoId]) return state;
			const source = groupFor(state, id);
			const target = groupFor(state, ontoId);
			if (!source || !target || source.group.id === target.group.id) return state;
			const ci = state.columns.findIndex((column) => column.id === target.column.id);
			if (ci < 0 || state.columns[ci]!.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const tabs = source.group.tabIds.filter((tabId) => Boolean(state.tiles[tabId]));
			if (!tabs.length) return state;
			const activate = source.group.tabIds.includes(source.group.activeTabId)
				? source.group.activeTabId : tabs[0]!;
			let columns = removeIdsFromLayout(state, tabs);
			const column = columns.find((candidate) => candidate.id === target.column.id);
			if (!column) return state;
			const surviving = column.groups.findIndex((group) => group.id === target.group.id);
			if (surviving < 0) return state;
			const at = clamp(edge === "top" ? surviving : surviving + 1, 0, column.groups.length);
			const group = { ...makeGroup(tabs, nextGroupId(allGroupsOf(columns))), activeTabId: activate };
			column.groups.splice(at, 0, group);
			column.heights = splitHeightsAt(column.heights, column.groups.length - 1, at);
			return {
				...state,
				columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
				focusedTileId: activate,
				activeGroupId: group.id,
			};
		}
		case "unstackWindow": {
			const { id } = action;
			if (!id || !state.tiles[id]) return state;
			const home = groupFor(state, id);
			if (!home || home.column.groups.length < 2) return state;
			const tabs = home.group.tabIds.filter((tabId) => Boolean(state.tiles[tabId]));
			if (!tabs.length) return state;
			const activate = home.group.tabIds.includes(home.group.activeTabId)
				? home.group.activeTabId : tabs[0]!;
			const ci = state.columns.indexOf(home.column);
			let columns = reconcileHeights(state.columns, pruneEmptyGroups(removeIdsFromLayout(state, tabs)));
			const at = clamp(ci + 1, 0, columns.length);
			const fresh = makeColumn(nextColumnId(columns), columns, tabs);
			fresh.groups[0] = { ...fresh.groups[0]!, activeTabId: activate };
			columns.splice(at, 0, fresh);
			return {
				...state, columns, focusedTileId: activate, activeGroupId: fresh.groups[0]!.id,
			};
		}
		case "moveWindow": {
			const { id, direction } = action;
			if (!id || !state.tiles[id] || (direction !== -1 && direction !== 1)) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const ci = state.columns.indexOf(home.column);
			const gi = home.column.groups.indexOf(home.group);
			// Inside the column, the window trades places with its neighbour.
			const swapWith = home.column.groups[gi + direction];
			if (swapWith) {
				const groups = home.column.groups.slice();
				groups[gi] = swapWith;
				groups[gi + direction] = home.group;
				const heights = home.column.heights?.slice();
				if (heights && heights.length === groups.length) {
					const other = gi + direction;
					[heights[gi], heights[other]] = [heights[other]!, heights[gi]!];
				}
				const columns = state.columns.slice();
				columns[ci] = { ...home.column, groups, ...(heights ? { heights } : {}) };
				return { ...state, columns, activeGroupId: home.group.id };
			}
			// At the top/bottom edge, split the window into the neighbouring
			// column: LEFT for Up, RIGHT for Down.
			const neighbour = state.columns[ci + direction];
			if (!neighbour || neighbour.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const tabs = home.group.tabIds.filter((tabId) => Boolean(state.tiles[tabId]));
			if (!tabs.length) return state;
			const activate = home.group.tabIds.includes(home.group.activeTabId)
				? home.group.activeTabId : tabs[0]!;
			let columns = removeIdsFromLayout(state, tabs);
			const column = columns.find((candidate) => candidate.id === neighbour.id);
			if (!column) return state;
			const at = direction < 0 ? 0 : column.groups.length;
			const moved = { ...makeGroup(tabs, home.group.id), activeTabId: activate };
			column.groups.splice(at, 0, moved);
			column.heights = splitHeightsAt(column.heights, column.groups.length - 1, at);
			return {
				...state,
				columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
				focusedTileId: activate,
				activeGroupId: moved.id,
			};
		}
		case "swapWithNeighbour": {
			// FIX SHORTCUTS — exchange WHOLE WINDOWS (groups with all their tabs),
			// not individual tiles. A tabbed window stays tabbed after the swap.
			const { id, direction } = action;
			if (!id || !state.tiles[id] || (direction !== -1 && direction !== 1)) return state;
			const home = groupForTile(state, id);
			if (!home) return state;
			const ci = state.columns.indexOf(home.column);
			const neighbour = state.columns[ci + direction];
			if (!neighbour || neighbour.groups.length === 0) return state;
			const gi = home.column.groups.indexOf(home.group);
			const ti = Math.min(gi, neighbour.groups.length - 1);
			const target = neighbour.groups[ti]!;
			if (target.id === home.group.id) return state;
			const columns = state.columns.map((column) => {
				if (column.id === home.column.id) return {
					...column,
					groups: column.groups.map((group) => group.id === home.group.id ? target : group),
				};
				if (column.id === neighbour.id) return {
					...column,
					groups: column.groups.map((group, index) => index === ti ? home.group : group),
				};
				return column;
			});
			return { ...state, columns, focusedTileId: id, activeGroupId: target.id };
		}
		case "unstackToSide": {
			// Move a vertical stack into side-by-side columns, preserving each
			// window's tabs. The focused window stays where it is.
			const id = action.id;
			if (!id || !state.tiles[id]) return state;
			const home = groupForTile(state, id);
			if (!home || home.column.groups.length < 2) return state;
			const ci = state.columns.indexOf(home.column);
			const others = home.column.groups.filter((group) => group.id !== home.group.id);
			const kept: Column = {
				...home.column,
				groups: [home.group],
				...(home.column.heights ? { heights: home.column.heights.slice(0, 1) } : {}),
			};
			const additions: Column[] = [];
			for (const group of others) {
				additions.push({
					id: nextColumnId([...state.columns, ...additions]),
					width: "half",
					groups: [group],
					split: 0.5,
					...(home.column.rowId && home.column.rowId !== BASE_ROW_ID ? { rowId: home.column.rowId } : {}),
				});
			}
			const columns = action.direction === -1
				? [...state.columns.slice(0, ci), ...additions, kept, ...state.columns.slice(ci + 1)]
				: [...state.columns.slice(0, ci), kept, ...additions, ...state.columns.slice(ci + 1)];
			return { ...state, columns, focusedTileId: id, activeGroupId: home.group.id };
		}
		case "focusStackedWindow": {
			const { id, direction } = action;
			if (!id || !state.tiles[id] || (direction !== -1 && direction !== 1)) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const next = home.column.groups[home.column.groups.indexOf(home.group) + direction];
			if (!next) return state;
			const target = next.tabIds.includes(next.activeTabId) ? next.activeTabId : next.tabIds[0]!;
			return { ...state, focusedTileId: target, activeGroupId: next.id };
		}
		case "setGroupHeights": {
			const at = state.columns.findIndex((column) => column.id === action.columnId);
			if (at < 0) return state;
			const heights = clampGroupHeights(action.heights, state.columns[at]!.groups.length);
			if (!heights || heights.every((value, index) => value === state.columns[at]!.heights?.[index])) return state;
			const columns = state.columns.slice();
			columns[at] = { ...columns[at]!, heights };
			return { ...state, columns };
		}
		case "splitTile":
			return studySpaceReducer(state, { type: "splitTab", id: action.id });
		case "joinTab": {
			const { id, ontoId } = action;
			if (!id || !ontoId || id === ontoId || !state.tiles[id] || !state.tiles[ontoId]) return state;
			const target = groupFor(state, ontoId);
			if (!target) return state;
			const columns = removeFromLayout(state, id);
			const ci = columns.findIndex((column) => column.id === target.column.id);
			if (ci < 0) return state;
			const column = columns[ci]!;
			const gi = column.groups.findIndex((group) => group.id === target.group.id);
			if (gi < 0) return state;
			const group = column.groups[gi]!;
			column.groups[gi] = {
				...group,
				tabIds: [...group.tabIds, id],
				activeTabId: id,
			};
			const pruned = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			return { ...state, columns: pruned, activeGroupId: group.id };
		}
		case "reorderTab": {
			const { id, toGroupId, index } = action;
			if (!id || !state.tiles[id] || !isFiniteNumber(index)) return state;
			let targetGroup: TabGroup | undefined;
			for (const column of state.columns) {
				targetGroup = column.groups.find((group) => group.id === toGroupId);
				if (targetGroup) break;
			}
			if (!targetGroup) return state;
			const columns = removeFromLayout(state, id);
			let found = false;
			for (const column of columns) {
				const gi = column.groups.findIndex((group) => group.id === toGroupId);
				if (gi >= 0) {
					const group = column.groups[gi]!;
					const at = clamp(Math.trunc(index), 0, group.tabIds.length);
					column.groups[gi] = { ...group, tabIds: [...group.tabIds.slice(0, at), id, ...group.tabIds.slice(at)] };
					found = true;
					break;
				}
			}
			if (!found) return state;
			return { ...state, columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)), activeGroupId: toGroupId };
		}
		case "splitTab": {
			const { id } = action;
			if (!id || !state.tiles[id]) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const sourceIndex = state.columns.indexOf(home.column);
			const columns = removeFromLayout(state, id);
			// Count how many surviving columns were at or before the source.
			// `pruneEmptyGroups` may drop the source entirely, so the new column
			// must land at that surviving position, not at the stale raw index.
			let at = 0;
			for (let i = 0; i <= sourceIndex && i < columns.length; i++) {
				if (columnTileIds(columns[i]!).length > 0) at++;
			}
			const fresh = makeColumn(nextColumnId(columns), columns, [id], rowIdOfColumn(home.column));
			columns.splice(at, 0, fresh);
			const pruned = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			return { ...state, columns: pruned, activeGroupId: fresh.groups[0]!.id };
		}
		case "setActiveTab": {
			const { groupId, tabId } = action;
			if (!groupId || !tabId || !state.tiles[tabId]) return state;
			const home = groupById(state, groupId);
			if (!home || !home.tabIds.includes(tabId)) return state;
			const changed = home.activeTabId !== tabId;
			const columns = state.columns.map((column) => ({
				...column,
				groups: column.groups.map((group) => {
					if (group.id !== groupId || !group.tabIds.includes(tabId) || group.activeTabId === tabId) return group;
					return { ...group, activeTabId: tabId };
				}),
			}));
			if (!changed && state.focusedTileId === tabId && state.activeGroupId === groupId) return state;
			return {
				...state,
				columns,
				focusedTileId: tabId,
				activeGroupId: groupId,
			};
		}
		case "resizeColumn": {
			if (!isColumnWidth(action.width)) return state;
			const at = state.columns.findIndex((column) => column.id === action.columnId);
			if (at < 0 || state.columns[at]!.width === action.width) return state;
			const columns = state.columns.slice();
			columns[at] = { ...columns[at]!, width: action.width };
			return { ...state, columns };
		}
		case "setColumnPxWidth": {
			const width = clampColumnWidth(action.width);
			if (width === null) return state;
			const at = state.columns.findIndex((column) => column.id === action.columnId);
			if (at < 0 || state.columns[at]!.pxWidth === width) return state;
			const columns = state.columns.slice();
			// Only the exact width changes: `width` stays as the preset and
			// `split` is left untouched.
			columns[at] = { ...columns[at]!, pxWidth: width };
			return { ...state, columns };
		}
		case "cycleWidth": {
			const at = state.columns.findIndex((column) => column.id === action.columnId);
			if (at < 0) return state;
			const current = COLUMN_CYCLE.indexOf(state.columns[at]!.width);
			const width = COLUMN_CYCLE[(current + 1) % COLUMN_CYCLE.length]!;
			const columns = state.columns.slice();
			columns[at] = { ...columns[at]!, width };
			return { ...state, columns };
		}
		case "setSplit": {
			if (!isFiniteNumber(action.split)) return state;
			const at = state.columns.findIndex((column) => column.id === action.columnId);
			if (at < 0) return state;
			const split = clampSplit(action.split);
			if (state.columns[at]!.split === split) return state;
			const columns = state.columns.slice();
			// A keyboard/legacy split supersedes persisted pixel heights.
			const { heights: _heights, ...column } = columns[at]!;
			columns[at] = { ...column, split };
			return { ...state, columns };
		}
		case "moveColumn": {
			const from = state.columns.findIndex((column) => column.id === action.columnId);
			if (from < 0 || !isFiniteNumber(action.toIndex)) return state;
			// T156 — reorder inside this column's row only; never cross rows.
			const rowColumns = columnsInRow(state, rowIdOfColumn(state.columns[from]));
			const to = clamp(Math.trunc(action.toIndex), 0, rowColumns.length - 1);
			const localFrom = rowColumns.findIndex((column) => column.id === action.columnId);
			if (localFrom === to || localFrom < 0) return state;
			return reorderColumnInRow(state, action.columnId, from, to);
		}
		case "moveFocus": {
			const order = readingOrder(state);
			if (order.length === 0) {
				return state.focusedTileId === null ? state : { ...state, focusedTileId: null };
			}
			const at = state.focusedTileId ? order.indexOf(state.focusedTileId) : -1;
			const next = at < 0
				? (action.direction === 1 ? order[0]! : order[order.length - 1]!)
				: order[(at + action.direction + order.length) % order.length]!;
			if (next === state.focusedTileId) return state;
			return { ...state, focusedTileId: next };
		}
		case "moveFocusedColumn": {
			if (!state.focusedTileId) return state;
			const from = columnIndexOf(state, state.focusedTileId);
			if (from < 0) return state;
			const rowColumns = columnsInRow(state, rowIdOfColumn(state.columns[from]));
			const localFrom = rowColumns.findIndex((column) => column.id === state.columns[from]!.id);
			const to = localFrom + action.direction;
			if (to < 0 || to >= rowColumns.length) return state;
			return reorderColumnInRow(state, rowColumns[localFrom]!.id, from, to);
		}
		// --- T156: grid rows ---------------------------------------------------
		case "addRow": {
			const rows = rowsOf(state);
			const at = clamp(Math.trunc(isFiniteNumber(action.atIndex) ? action.atIndex : rows.length - 1), -1, rows.length - 1);
			const id = nextRowId(rows);
			const rowsNext = rows.slice();
			rowsNext.splice(at + 1, 0, action.tileId ? { id } : { id, scratch: true });
			let next: StudySpaceState = { ...state, rows: rowsNext, ...(action.tileId ? {} : { focusedTileId: null }) };
			if (action.tileId && state.tiles[action.tileId]) {
				next = studySpaceReducer(next, { type: "moveTileToRow", id: action.tileId, toRowId: id });
			}
			return next;
		}
		case "removeRow": {
			const rows = rowsOf(state);
			if (rows.length <= 1 || !rows.some((row) => row.id === action.rowId)) return state;
			if (columnsInRow(state, action.rowId).some((column) => columnTileIds(column).length > 0)) return state;
			return {
				...state,
				rows: rows.filter((row) => row.id !== action.rowId),
				columns: state.columns.filter((column) => rowIdOfColumn(column) !== action.rowId),
			};
		}
		case "moveTileToRow": {
			const { id, toRowId } = action;
			if (!id || !state.tiles[id] || !rowsOf(state).some((row) => row.id === toRowId)) return state;
			let columns = removeFromLayout(state, id);
			const inRow = columns.filter((column) => rowIdOfColumn(column) === toRowId);
			let target = action.columnId ? inRow.find((column) => column.id === action.columnId) : inRow.at(-1);
			if (action.newColumn || !target) {
				const anchor = target ?? inRow.at(-1);
				const at = anchor
					? columns.indexOf(anchor) + (action.insertBefore ? 0 : 1)
					: columns.length;
				const fresh = makeColumn(nextColumnId(columns), columns, [], toRowId);
				columns.splice(at, 0, fresh);
				target = fresh;
			}
			let column = columns.find((candidate) => candidate.id === target!.id);
			if (!column || column.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			let group = action.groupId ? column.groups.find((candidate) => candidate.id === action.groupId) : undefined;
			if (!group) {
				group = makeGroup([], nextGroupId(allGroupsOf(columns)));
				column.groups.push(group);
			}
			column.groups = column.groups.map((candidate) => candidate.id === group!.id
				? { ...candidate, tabIds: [...candidate.tabIds, id], activeTabId: id }
				: candidate);
			columns = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			return {
				...state,
				columns,
				focusedTileId: id,
				activeGroupId: group.id,
				floating: omitFloating(state.floating, id),
			};
		}
		case "moveFocusRow":
		case "moveFocusedTileRow": {
			const focused = state.focusedTileId;
			if (!focused) return state;
			const home = groupFor(state, focused);
			if (!home) return state;
			const rows = rowsOf(state);
			const from = rows.findIndex((row) => row.id === rowIdOfColumn(home.column));
			if (from < 0) return state;
			let to = from + action.direction;
			// Focus navigation skips empty rows; moving the window may land
			// directly in a scratch row (the reducer creates its first column).
			if (action.type === "moveFocusRow") {
				while (to >= 0 && to < rows.length && !columnsInRow(state, rows[to]!.id).length) {
					to += action.direction;
				}
			}
			if (to < 0 || to >= rows.length) return state;
			const targetRow = rows[to]!.id;
			const rowColumns = columnsInRow(state, targetRow);
			const sourceIndex = columnsInRow(state, rowIdOfColumn(home.column)).indexOf(home.column);
			const index = clamp(sourceIndex, 0, Math.max(0, rowColumns.length - 1));
			const targetColumn = rowColumns[index];
			if (action.type === "moveFocusRow") {
				if (!targetColumn) return state;
				const group = targetColumn.groups
					.find((candidate) => candidate.tabIds.some((tabId) => state.tiles[tabId]))
					?? targetColumn.groups[0];
				if (!group) return state;
				const nextFocus = groupFocusId(group, state.tiles);
				return nextFocus && nextFocus !== focused ? { ...state, focusedTileId: nextFocus } : state;
			}
			if (!state.tiles[focused]) return state;
			return studySpaceReducer(state, {
				type: "moveTileToRow",
				id: focused,
				toRowId: targetRow,
				...(targetColumn ? { columnId: targetColumn.id } : { newColumn: true }),
			});
		}
		case "setFilesWidth": {
			if (!isFiniteNumber(action.width)) return state;
			const width = clamp(Math.round(action.width), FILES_MIN_WIDTH, FILES_MAX_WIDTH);
			if (width === state.filesWidth) return state;
			return { ...state, filesWidth: width };
		}
		case "toggleFilesCollapsed":
			return { ...state, filesCollapsed: !state.filesCollapsed };
		case "setOverview":
			if (state.overviewOpen === action.open) return state;
			return { ...state, overviewOpen: action.open };
		case "overviewDrop":
			return studySpaceReducer(state, overviewDropAction(state, action.id, action.drop));
		// ---- T158 — tiling shortcuts. Pure, additive, and layered on the
		// existing actions: none of them edits a floating or drag branch. ----
		case "joinNeighbour": {
			const { id, direction } = action;
			if (!id || !state.tiles[id] || (direction !== -1 && direction !== 1)) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const ci = state.columns.indexOf(home.column);
			const neighbour = state.columns[ci + direction];
			if (!neighbour || neighbour.groups.length === 0) return state;
			// Approaching from the left joins the neighbour's LAST window; from
			// the right, its FIRST. The focused tab alone travels.
			const target = neighbour.groups[direction < 0 ? neighbour.groups.length - 1 : 0]!;
			const columns = reconcileHeights(state.columns, pruneEmptyGroups(removeFromLayout(state, id)));
			const column = columns.find((candidate) => candidate.id === neighbour.id);
			if (!column) return state;
			const gi = column.groups.findIndex((group) => group.id === target.id);
			if (gi < 0) return state;
			const previous = column.groups[gi]!;
			const joined: TabGroup = { ...previous, tabIds: [...previous.tabIds, id], activeTabId: id };
			const next = columns.map((candidate) => candidate.id !== column.id ? candidate : {
				...candidate,
				groups: candidate.groups.map((group, index) => index === gi ? joined : group),
			});
			return { ...state, columns: next, focusedTileId: id, activeGroupId: joined.id, floating: omitFloating(state.floating, id) };
		}
		case "splitOut":
			return action.id && state.tiles[action.id]
				? studySpaceReducer(state, { type: "splitTab", id: action.id }) : state;
		case "stackFocused": {
			const { id, edge } = action;
			if (!id || !state.tiles[id] || (edge !== "top" && edge !== "bottom")) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const gi = home.column.groups.indexOf(home.group);
			const neighbour = home.column.groups[gi + (edge === "top" ? -1 : 1)];
			if (neighbour) {
				const ontoId = neighbour.tabIds.includes(neighbour.activeTabId)
					? neighbour.activeTabId : neighbour.tabIds[0]!;
				return ontoId ? studySpaceReducer(state, { type: "stackWindow", id, ontoId, edge }) : state;
			}
			// At the column edge: add the new window in the SAME column rather
			// than delegating to the cross-column `moveWindow` rule.
			if (home.column.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const tabs = home.group.tabIds.filter((tabId) => Boolean(state.tiles[tabId]));
			if (!tabs.length) return state;
			let columns = removeIdsFromLayout(state, tabs);
			let column = columns.find((candidate) => candidate.id === home.column.id);
			if (!column) {
				// The source group was the column's last one: keep the empty
				// column in place so the new window can stack inside it.
				column = { ...home.column, groups: [] };
				columns.splice(state.columns.indexOf(home.column), 0, column);
			}
			const group = { ...makeGroup(tabs, nextGroupId(allGroupsOf(columns))), activeTabId: id };
			const at = edge === "top" ? 0 : column.groups.length;
			column.groups.splice(at, 0, group);
			column.heights = splitHeightsAt(column.heights, column.groups.length - 1, at);
			return {
				...state,
				columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
				focusedTileId: id,
				activeGroupId: group.id,
			};
		}
		case "gatherStrip": {
			const { id } = action;
			if (!id || !state.tiles[id]) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const elsewhere = state.columns.flatMap(columnTileIds).filter((tabId) => tabId !== id);
			const tabIds = [
				...home.group.tabIds.filter((tabId) => tabId !== id),
				id,
				...elsewhere.filter((tabId) => !home.group.tabIds.includes(tabId)),
			];
			const group: TabGroup = { ...home.group, tabIds, activeTabId: id };
			const column: Column = { ...home.column, groups: [group], split: 0.5, heights: undefined };
			return {
				...state,
				columns: [column],
				focusedTileId: id,
				activeGroupId: group.id,
			};
		}
		case "spreadWindow": {
			const { id } = action;
			if (!id || !state.tiles[id]) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			let next = state;
			// Split from the right so the surviving columns keep the group's
			// original tab order (splitTab inserts immediately after its source).
			for (const tabId of home.group.tabIds.slice(1).reverse()) {
				if (next.tiles[tabId]) next = studySpaceReducer(next, { type: "splitTab", id: tabId });
			}
			return next;
		}
		/* ---- Vestigial float marker (study-space UI no longer floats): keeps
		 * BR's float-aware pure guards and their regression tests valid. ---- */
		case "floatTile": {
			if (!action.id || !state.tiles[action.id]) return state;
			if (state.floating?.[action.id]) return state;
			const entry: FloatingTile = {
				x: 0, y: 0, width: 416, height: 320, z: 1,
				originColumnId: undefined, index: 0,
			};
			return { ...state, floating: { ...(state.floating ?? {}), [action.id]: entry } };
		}
		case "dockTile": {
			if (!action.id || !state.floating?.[action.id]) return state;
			const floating = { ...state.floating };
			delete floating[action.id];
			return { ...state, floating };
		}
		case "setQuarter":
			return applyQuarter(state, action.id, action.quadrant);
		case "restoreQuarter": {
			const snapshot = state.quarterSnapshot;
			if (!snapshot) return state;
			// The snapshot is only a layout memory: tiles may have been closed or
			// opened since it was captured. Reconcile it against the LIVE tile map
			// so restore cannot resurrect a closed tab or orphan a new one.
			const restored = reconcileQuarterSnapshot(state, snapshot);
			const next: StudySpaceState = {
				...state,
				columns: restored.columns,
				...(restored.rows ? { rows: restored.rows } : {}),
				focusedTileId: restored.focusedTileId,
				quarter: null,
				quarterSnapshot: null,
			};
			if (restored.activeGroupId) next.activeGroupId = restored.activeGroupId;
			else delete next.activeGroupId;
			return next;
		}
		case "setPaneScale": {
			if (!PANE_SCALE_CYCLE.includes(action.mode)) return state;
			const next = paneForScale(state, action.mode);
			if (next && action.anchor && paneAnchorsForScale(action.mode).includes(action.anchor)) {
				next.anchor = action.anchor;
			}
			if (next === null) {
				if (!state.pane) return state;
				return { ...state, pane: null };
			}
			if (state.pane && state.pane.tileId === next.tileId
				&& state.pane.scale === next.scale && state.pane.anchor === next.anchor) return state;
			return { ...state, pane: next };
		}
		case "cyclePaneScale": {
			if (action.delta !== -1 && action.delta !== 1) return state;
			const current: PaneScale = state.pane?.scale ?? "tabbed";
			const at = PANE_SCALE_CYCLE.indexOf(current);
			if (at < 0) return state;
			const mode = PANE_SCALE_CYCLE[(at + action.delta + PANE_SCALE_CYCLE.length) % PANE_SCALE_CYCLE.length]!;
			const next = paneForScale(state, mode);
			if (next === null) {
				if (!state.pane) return state;
				return { ...state, pane: null };
			}
			if (state.pane && state.pane.tileId === next.tileId
				&& state.pane.scale === next.scale && state.pane.anchor === next.anchor) return state;
			return { ...state, pane: next };
		}
		case "resizePane": {
			// FIX SHORTCUTS — Ctrl+Shift+Arrow grows one step: quarter → half →
			// full. The arrow direction picks which edge the grown pane hugs.
			const pane = state.pane;
			if (!pane || !state.tiles[pane.tileId]) return state;
			const mode: PaneScale | null = pane.scale === "quarter" ? "half" : pane.scale === "half" ? "full" : null;
			if (mode === null) return state;
			const anchor: PaneAnchor = action.direction === "left" ? "left"
				: action.direction === "right" ? "right"
					: action.direction === "up" ? "top" : "bottom";
			return { ...state, pane: { ...pane, scale: mode, anchor } };
		}
		case "movePane": {
			// The reducer's native shape is the numeric ±1 step; the shortcut
			// layer emits arrow names. Accept both so a chord and a card click
			// agree, and so existing pinned tests keep their numeric form.
			const direction: -1 | 1 = action.direction === "left" || action.direction === "up"
				? -1
				: action.direction === "right" || action.direction === "down"
					? 1
					: action.direction;
			if (direction !== -1 && direction !== 1) return state;
			const pane = state.pane;
			if (!pane || !state.tiles[pane.tileId]) return state;
			const anchors = paneAnchorsForScale(pane.scale);
			if (!anchors.length) return state;
			const anchor = cyclePaneAnchor(pane.anchor, direction);
			if (anchor === pane.anchor) return state;
			return { ...state, pane: { ...pane, anchor } };
		}
		case "stepColumnWidth": {
			const { id, direction } = action;
			if (!id || !state.tiles[id] || (direction !== -1 && direction !== 1)) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const current = COLUMN_CYCLE.indexOf(home.column.width);
			const width = COLUMN_CYCLE[(current + direction + COLUMN_CYCLE.length) % COLUMN_CYCLE.length]!;
			return studySpaceReducer(state, { type: "resizeColumn", columnId: home.column.id, width });
		}
		case "setFullscreen": {
			const id = action.id;
			if (id !== null && (!id || !state.tiles[id])) return state;
			const nextId = id ?? null;
			if ((state.fullscreenTileId ?? null) === nextId) return state;
			return {
				...state,
				fullscreenTileId: nextId,
				...(nextId ? { focusedTileId: nextId } : {}),
			};
		}
		case "cycleWindowSize": {
			// FIX — Ctrl+Alt+S: current → half → fullscreen → current. Only the
			// view/column preset changes; tabs and content are untouched.
			const id = action.id;
			if (!id || !state.tiles[id]) return state;
			const cycle = state.sizeCycle;
			if (cycle?.tileId !== id) {
				const home = groupForTile(state, id);
				if (!home) return state;
				return {
					...state,
					fullscreenTileId: null,
					sizeCycle: { tileId: id, columnId: home.column.id, previousWidth: home.column.width },
					columns: state.columns.map((column) => column.id === home.column.id
						? { ...column, width: "half", pxWidth: undefined } : column),
				};
			}
			if (state.fullscreenTileId === id) {
				return {
					...state,
					fullscreenTileId: null,
					sizeCycle: null,
					columns: state.columns.map((column) => column.id === cycle.columnId
						? { ...column, width: cycle.previousWidth, pxWidth: undefined } : column),
				};
			}
			return { ...state, fullscreenTileId: id };
		}
		case "drop": {
			const { source, target } = action;
			if (target.kind === "none") return state;

			// Resolve the travelling tabs and the tab that takes focus. A window
			// carries its whole group; its active tab is the one being dropped.
			let tabs: string[];
			let activate: string;
			if (source.kind === "tab") {
				if (!source.tabId || !state.tiles[source.tabId]) return state;
				tabs = [source.tabId];
				activate = source.tabId;
			} else {
				const group = groupById(state, source.groupId);
				if (!group) return state;
				tabs = group.tabIds.filter((tabId) => Boolean(state.tiles[tabId]));
				if (!tabs.length) return state;
				activate = group.tabIds.includes(group.activeTabId) ? group.activeTabId : tabs[0]!;
				// A window cannot join its own group via its tab bar or centre.
				if ((target.kind === "tabbar" || target.kind === "center") && target.groupId === group.id) return state;
			}

			// Capture destination coordinates BEFORE lifting the source out: its
			// group (and maybe its whole column) can disappear in the process.
			let destColumnId: string | undefined;
			let destGroupId: string | undefined;
			let destGroupIndex = -1;
			if (target.kind === "tabbar" || target.kind === "center") {
				for (let ci = 0; ci < state.columns.length; ci++) {
					const gi = state.columns[ci]!.groups.findIndex((group) => group.id === target.groupId);
					if (gi >= 0) {
						destColumnId = state.columns[ci]!.id;
						destGroupId = target.groupId;
						destGroupIndex = gi;
						break;
					}
				}
				if (!destColumnId) return state;
			} else if (target.kind === "stack") {
				const column = state.columns.find((candidate) => candidate.id === target.columnId);
				if (!column) return state;
				destColumnId = column.id;
				destGroupIndex = column.groups.findIndex((group) => group.id === target.groupId);
				if (destGroupIndex < 0) return state;
			} else if (target.kind !== "row-edge" && !isFiniteNumber(target.columnIndex)) {
				return state;
			}

			// The tab's slot in the destination group before the lift. A forward
			// move within its own group shifts the marked slot left by one once
			// the tab is removed; cross-group drops have no such index (-1).
			let originalIndex = -1;
			if (destGroupId && source.kind === "tab") {
				const destGroup = groupById(state, destGroupId);
				if (destGroup) originalIndex = destGroup.tabIds.indexOf(source.tabId);
			}

			// Lift the source tabs out of EVERY group first. The empty source
			// group (and column) is then pruned by the existing fill rules.
			let columns = removeIdsFromLayout(state, tabs);

			if (target.kind === "row-edge") {
				const first = tabs[0]!;
				let next = studySpaceReducer(state, { type: "addRow", atIndex: target.rowIndex, tileId: first });
				const toRowId = rowForTile(next, first);
				// A whole window carries several tabs: keep them together in the
				// new row's group instead of scattering them across rows.
				const home = groupFor(next, first);
				for (const rest of tabs.slice(1)) {
					next = studySpaceReducer(next, {
						type: "moveTileToRow", id: rest, toRowId,
						...(home ? { columnId: home.column.id, groupId: home.group.id } : {}),
					});
				}
				if (next === state) return state;
				return { ...next, focusedTileId: activate };
			}

			if (target.kind === "gap") {
				let at = clamp(Math.trunc(target.columnIndex), 0, columns.length);
				if (target.rowId) {
					// A gap's index is row-local: translate it into the global
					// column array after lifting the source out.
					const inRow = columnsInRow(state, target.rowId);
					const index = clamp(Math.trunc(target.columnIndex), 0, inRow.length);
					const anchor = inRow[Math.min(index, inRow.length - 1)];
					at = anchor ? columns.findIndex((column) => column.id === anchor!.id) : columns.length;
					if (at < 0) at = columns.length;
					if (index >= inRow.length) at++;
				}
				const fresh = makeColumn(nextColumnId(columns), columns, tabs, target.rowId);
				// makeColumn activates the first tab; keep the dragged window's
				// active tab in focus so the highlight matches focusedTileId.
				fresh.groups[0] = { ...fresh.groups[0]!, activeTabId: activate };
				columns.splice(at, 0, fresh);
				return {
					...state,
					columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
					focusedTileId: activate,
					activeGroupId: fresh.groups[0]!.id,
				};
			}

			if (target.kind === "stack") {
				const ci = columns.findIndex((column) => column.id === target.columnId);
				if (ci < 0) return state;
				const column = columns[ci]!;
				// T154 — a column holds at most three windows. A fourth stack
				// drop is a no-op, never a silent tab join.
				if (column.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
				const surviving = column.groups.findIndex((group) => group.id === target.groupId);
				const base = surviving >= 0 ? surviving : destGroupIndex;
				const at = clamp(target.edge === "top" ? base : base + 1, 0, column.groups.length);
				const group = { ...makeGroup(tabs, nextGroupId(allGroupsOf(columns))), activeTabId: activate };
				column.groups.splice(at, 0, group);
				column.heights = splitHeightsAt(column.heights, column.groups.length - 1, at);
				return {
					...state,
					columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
					focusedTileId: activate,
					activeGroupId: group.id,
				};
			}

			// Tab bar / centre: join the destination group.
			const ci = columns.findIndex((column) => column.id === destColumnId);
			if (ci < 0) return state;
			let gi = columns[ci]!.groups.findIndex((group) => group.id === destGroupId);
			if (gi < 0) {
				// The destination was the source group and emptied out: restore it
				// in its original slot, empty, and let the insertion below add its
				// tabs exactly once.
				const group = makeGroup([], destGroupId!);
				columns[ci]!.groups.splice(clamp(destGroupIndex, 0, columns[ci]!.groups.length), 0, group);
				gi = columns[ci]!.groups.indexOf(group);
			}
			const group = columns[ci]!.groups[gi]!;
			let at = group.tabIds.length;
			if (target.kind === "tabbar" && isFiniteNumber(target.index)) {
				at = Math.trunc(target.index);
				if (originalIndex >= 0 && originalIndex < at) at--;
				at = clamp(at, 0, group.tabIds.length);
			}
			columns[ci]!.groups[gi] = {
				...group,
				tabIds: [...group.tabIds.slice(0, at), ...tabs, ...group.tabIds.slice(at)],
				activeTabId: activate,
			};
			return {
				...state,
				columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
				focusedTileId: activate,
				activeGroupId: destGroupId,
			};
		}
		default:
			return state;
	}
}

/** Deep-enough copy of the layout fields a quarter can rearrange. */
function cloneQuarterColumns(columns: readonly Column[]): Column[] {
	return columns.map((column) => ({
		...column,
		groups: column.groups.map((group) => ({ ...group, tabIds: [...group.tabIds] })),
		...(column.heights ? { heights: [...column.heights] } : {}),
	}));
}

/** Capture the layout exactly once, before the first quarter rearrangement. */
function captureQuarterSnapshot(state: StudySpaceState): QuarterSnapshot {
	return {
		columns: cloneQuarterColumns(state.columns),
		...(state.rows ? { rows: state.rows.map((row) => ({ ...row })) } : {}),
		focusedTileId: state.focusedTileId,
		...(state.activeGroupId ? { activeGroupId: state.activeGroupId } : {}),
	};
}

/**
 * A quarter snapshot remembers COLUMNS, not the live tile map. Restore must
 * drop tabs the learner closed while quartered, repair active tabs/groups and
 * give tiles opened in the meantime a real slot again — otherwise the strip
 * renders tabs with no tile (or hides tiles with no slot).
 */
function reconcileQuarterSnapshot(state: StudySpaceState, snapshot: QuarterSnapshot): {
	columns: Column[];
	rows?: GridRow[];
	focusedTileId: string | null;
	activeGroupId?: string;
} {
	const live = new Set(Object.keys(state.tiles));
	const columns: Column[] = [];
	for (const column of cloneQuarterColumns(snapshot.columns)) {
		const groups: TabGroup[] = [];
		for (const group of column.groups) {
			const tabIds = group.tabIds.filter((id) => live.has(id));
			if (!tabIds.length) continue;
			groups.push({
				...group,
				tabIds,
				activeTabId: tabIds.includes(group.activeTabId) ? group.activeTabId : tabIds[0]!,
			});
		}
		if (groups.length) columns.push({ ...column, groups });
	}
	const rows = snapshot.rows?.map((row) => ({ ...row }));
	const placed = new Set(columns.flatMap((column) => column.groups.flatMap((group) => group.tabIds)));
	const missing = [...live].filter((id) => !placed.has(id));
	if (missing.length) {
		const rowId = rows?.at(-1)?.id ?? BASE_ROW_ID;
		columns.push(makeColumn(nextColumnId(columns), columns, missing, rowId));
	}
	const focusedTileId = snapshot.focusedTileId && live.has(snapshot.focusedTileId)
		? snapshot.focusedTileId : state.focusedTileId && live.has(state.focusedTileId) ? state.focusedTileId : null;
	const activeGroupId = columns.flatMap((column) => column.groups).find((group) => group.id === snapshot.activeGroupId)?.id;
	return {
		columns,
		...(rows ? { rows } : {}),
		focusedTileId,
		...(activeGroupId ? { activeGroupId } : {}),
	};
}

/** Keep a compatible anchor when a pane grows/shrinks, otherwise seed the
 *  first corner/edge of the new scale. */
function paneAnchorFor(scale: PaneScale, previous?: PaneAnchor): PaneAnchor {
	const anchors = paneAnchorsForScale(scale);
	return previous && anchors.includes(previous) ? previous : defaultPaneAnchor(scale);
}

/** Build the next pane marker without touching any layout field. */
function paneForScale(state: StudySpaceState, scale: PaneScale): PaneState | null {
	if (scale === "tabbed") return null;
	const id = state.focusedTileId;
	if (!id || !state.tiles[id]) return null;
	return {
		tileId: id,
		scale,
		anchor: paneAnchorFor(scale, state.pane?.anchor),
	};
}

function cyclePaneAnchor(anchor: PaneAnchor, direction: -1 | 1): PaneAnchor {
	for (const anchors of [PANE_CORNER_ANCHORS, PANE_EDGE_ANCHORS]) {
		const at = anchors.findIndex((candidate) => candidate === anchor);
		if (at < 0) continue;
		const next = (at + direction + anchors.length) % anchors.length;
		return anchors[next]!;
	}
	return anchor;
}

/** T158 — place a whole WINDOW in a screen quarter: a half-width column at
 *  the left/right edge, with its group at the top/bottom of that column. The
 *  group (all its tabs) travels as one; heights and widths stay reconciled. */
function applyQuarter(state: StudySpaceState, id: string, quadrant: Quarter): StudySpaceState {
	if (!id || !state.tiles[id] || !isQuarter(quadrant)) return state;
	// The FIRST placement saves the original layout; a later corner change
	// keeps that same snapshot so undo never loses the user's starting state.
	const snapshot = state.quarterSnapshot ?? captureQuarterSnapshot(state);
	const home = groupFor(state, id);
	if (!home) return state;
	const left = quadrant === "tl" || quadrant === "bl";
	const top = quadrant === "tl" || quadrant === "tr";
	const ci = state.columns.indexOf(home.column);
	const gi = home.column.groups.indexOf(home.group);
	const columns = state.columns.map((column) => ({
		...column,
		groups: column.groups.slice(),
		...(column.heights ? { heights: column.heights.slice() } : {}),
	}));
	const source = columns[ci]!;
	const [group] = source.groups.splice(gi, 1);
	if (!group) return state;
	let target: Column;
	let targetIndex: number;
	if (left) {
		targetIndex = 0;
	} else {
		targetIndex = columns.length;
	}
	if (ci === (left ? 0 : state.columns.length - 1)) {
		// Already at the requested edge: reuse the source column in place.
		target = source;
		targetIndex = ci;
	} else {
		columns.splice(ci, 1);
		if (source.groups.length === 0 && columns.length) {
			target = source;
		} else {
			target = makeColumn(nextColumnId(columns), columns);
		}
		columns.splice(targetIndex, 0, target);
	}
	const at = top ? 0 : target.groups.length;
	target.groups.splice(at, 0, group);
	// A quarter is HALF height too: when nothing is stacked in the target
	// column, borrow one window from the neighbouring column as its partner.
	if (target.groups.length < 2) {
		const targetAt = columns.indexOf(target);
		const otherIndex = columns.findIndex((candidate, index) => index !== targetAt && candidate.groups.length > 0);
		if (otherIndex >= 0) {
			const other = columns[otherIndex]!;
			const [partner] = other.groups.splice(0, 1);
			if (partner) {
				target.groups.splice(top ? target.groups.length : 0, 0, partner);
				if (other.groups.length === 0) columns.splice(otherIndex, 1);
			}
		}
	}
	const stackAt = target.groups.indexOf(group);
	target.heights = splitHeightsAt(target.heights, target.groups.length - 1, stackAt);
	target.split = 0.5;
	target.width = "half";
	targetIndex = columns.indexOf(target);
	// A quarter always has a visible half-width counterpart when one exists.
	const neighbour = columns[targetIndex + (left ? 1 : -1)];
	if (neighbour) neighbour.width = "half";
	const focusInGroup = group.tabIds.includes(state.focusedTileId ?? "") ? state.focusedTileId! : group.activeTabId;
	return {
		...state,
		columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
		focusedTileId: group.tabIds.includes(focusInGroup) ? focusInGroup : id,
		activeGroupId: group.id,
		quarter: { tileId: id, quadrant },
		quarterSnapshot: snapshot,
	};
}

/** When an explicit columnId is supplied, join its last group (or make one). */
function joinTargetGroupForColumn(state: StudySpaceState, columns: Column[], columnIndex: number): number {
	const column = columns[columnIndex]!;
	if (column.groups.length) return column.groups.length - 1;
	return 0;
}

/** Quarter snapshot uses the same column record as the live layout. */
function quarterColumnsToJSON(columns: readonly Column[]): unknown[] {
	return columns.map((column) => ({
		id: column.id,
		width: column.width,
		groups: column.groups.map((group) => ({
			id: group.id, tabIds: [...group.tabIds], activeTabId: group.activeTabId,
		})),
		split: column.split,
		...(Array.isArray(column.heights) ? { heights: [...column.heights] } : {}),
		...(isFiniteNumber(column.pxWidth) ? { pxWidth: column.pxWidth } : {}),
		rowId: rowIdOfColumn(column),
	}));
}

/** Fixed key order: columns first, tiles sorted by id. Empty columns are
 *  pruned here too, so a persisted layout never reintroduces a placeholder. */
export function serializeStudySpace(state: StudySpaceState): string {
	const tiles: Record<string, TileRef> = {};
	for (const id of Object.keys(state.tiles).sort()) tiles[id] = state.tiles[id]!;
	return JSON.stringify({
		columns: absorbEmptyColumns(state.columns, []).map((column) => ({
			id: column.id,
			width: column.width,
			groups: column.groups.map((group) => ({
				id: group.id,
				tabIds: [...group.tabIds],
				activeTabId: group.activeTabId,
			})),
			split: column.split,
			...(Array.isArray(column.heights) ? { heights: [...column.heights] } : {}),
			...(isFiniteNumber(column.pxWidth) ? { pxWidth: column.pxWidth } : {}),
			rowId: rowIdOfColumn(column),
		})),
		rows: rowsOf(state).map((row) => ({ id: row.id, ...(row.scratch ? { scratch: true } : {}) })),
		tiles,
		focusedTileId: state.focusedTileId,
		...(state.activeGroupId ? { activeGroupId: state.activeGroupId } : {}),
		filesWidth: state.filesWidth,
		filesCollapsed: state.filesCollapsed,
		overviewOpen: state.overviewOpen,
		...(state.quarter && isQuarter(state.quarter.quadrant) && state.tiles[state.quarter.tileId]
			? { quarter: { tileId: state.quarter.tileId, quadrant: state.quarter.quadrant } } : {}),
		...(state.quarterSnapshot ? {
			quarterSnapshot: {
				columns: quarterColumnsToJSON(state.quarterSnapshot.columns),
				...(state.quarterSnapshot.rows ? {
					rows: state.quarterSnapshot.rows.map((row) => ({ id: row.id, ...(row.scratch ? { scratch: true } : {}) })),
				} : {}),
				focusedTileId: state.quarterSnapshot.focusedTileId,
				...(state.quarterSnapshot.activeGroupId ? { activeGroupId: state.quarterSnapshot.activeGroupId } : {}),
			},
		} : {}),
	});
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Parse a persisted group array, tolerating absent/corrupt entries. Tab ids
 *  without a matching tile are dropped (layout invariant: every tab exists). */
function parseGroups(value: unknown, usedIds: Set<string>, tiles: Record<string, TileRef>): TabGroup[] {
	const groups: TabGroup[] = [];
	const rawGroups = Array.isArray(value) ? value : [];
	for (const entry of rawGroups) {
		const record = asRecord(entry);
		if (!record || typeof record.id !== "string" || !record.id || usedIds.has(record.id)) continue;
		const tabIds: string[] = [];
		const rawIds = Array.isArray(record.tabIds) ? record.tabIds : [];
		for (const candidate of rawIds) {
			if (typeof candidate !== "string" || tabIds.includes(candidate) || !tiles[candidate]) continue;
			tabIds.push(candidate);
		}
		if (!tabIds.length) continue;
		const active = typeof record.activeTabId === "string" && tabIds.includes(record.activeTabId)
			? record.activeTabId : tabIds[0]!;
		usedIds.add(record.id);
		groups.push({ id: record.id, tabIds, activeTabId: active });
	}
	return groups;
}

function parseQuarterMarker(value: unknown, tiles: Record<string, TileRef>): { tileId: string; quadrant: Quarter } | null {
	const record = asRecord(value);
	if (!record || !isQuarter(record.quadrant)) return null;
	const tileId = record.tileId;
	if (typeof tileId !== "string" || !tiles[tileId]) return null;
	return { tileId, quadrant: record.quadrant };
}

/** Reuse the normal parser for the saved snapshot so every repair rule
 *  (duplicate ids, unknown rows, orphan tiles) applies to it as well. The
 *  inner payload deliberately has no quarter fields, so this cannot recurse. */
function parseQuarterSnapshot(
	value: unknown, tiles: Record<string, TileRef>, rows: readonly GridRow[],
): QuarterSnapshot | undefined {
	const record = asRecord(value);
	if (!record || !Array.isArray(record.columns)) return undefined;
	const parsed = parseStudySpace(JSON.stringify({
		columns: record.columns,
		rows: Array.isArray(record.rows) ? record.rows : rows,
		tiles,
		focusedTileId: record.focusedTileId ?? null,
		...(typeof record.activeGroupId === "string" ? { activeGroupId: record.activeGroupId } : {}),
		filesWidth: FILES_DEFAULT_WIDTH,
	}));
	if (!parsed.columns.length) return undefined;
	return {
		columns: parsed.columns,
		rows: parsed.rows,
		focusedTileId: parsed.focusedTileId,
		...(parsed.activeGroupId ? { activeGroupId: parsed.activeGroupId } : {}),
	};
}

/**
 * Defensive parse + repair. Never throws. Duplicates keep the first id, bad
 * widths become `full`, bad splits are clamped, tiles in no column are moved
 * into the last group, and references to missing tiles are dropped. Legacy
 * `{tileIds:[…]}` records migrate to groups (1 tile → 1 group, 2 → 2 groups).
 */
export function parseStudySpace(raw: string | null | undefined): StudySpaceState {
	const fallback = emptyStudySpace();
	if (typeof raw !== "string") return fallback;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return fallback;
	}
	const root = asRecord(parsed);
	if (!root) return fallback;

	// --- tiles: keep the first valid id; drop unknown kinds / missing titles.
	const tiles: Record<string, TileRef> = {};
	const rawTiles = asRecord(root.tiles) ?? (Array.isArray(root.tiles) ? root.tiles as unknown[] : []);
	for (const value of Object.values(rawTiles)) {
		const record = asRecord(value);
		if (!record) continue;
		const id = record.id;
		if (typeof id !== "string" || !id || tiles[id]) continue;
		if (!isTileKind(record.kind) || typeof record.title !== "string" || !record.title) continue;
		if (typeof record.subjectId !== "string" || !record.subjectId) continue;
		const tile: TileRef = {
			id,
			kind: record.kind as TileKind,
			subjectId: record.subjectId,
			title: record.title,
		};
		if (typeof record.fileId === "string" && record.fileId) tile.fileId = record.fileId;
		if (typeof record.chatId === "string" && record.chatId) tile.chatId = record.chatId;
		const state = asRecord(record.state);
		if (state) tile.state = { ...state };
		tiles[id] = tile;
	}

	// --- rows: dedupe ids, drop invalid entries and keep the base row fallback.
	const rowIds = new Set<string>();
	const rows: GridRow[] = [];
	for (const value of Array.isArray(root.rows) ? root.rows : []) {
		const record = asRecord(value);
		if (!record || typeof record.id !== "string" || !record.id || rowIds.has(record.id)) continue;
		rowIds.add(record.id);
		rows.push(record.scratch === true ? { id: record.id, scratch: true } : { id: record.id });
	}
	if (!rows.length) rows.push({ id: BASE_ROW_ID });

	// --- columns: dedupe ids, migrate legacy tileIds, repair width and split.
	const columns: Column[] = [];
	const columnIds = new Set<string>();
	const groupIds = new Set<string>();
	const rawColumns = Array.isArray(root.columns) ? root.columns : [];
	for (const value of rawColumns) {
		const record = asRecord(value);
		if (!record || typeof record.id !== "string" || !record.id || columnIds.has(record.id)) continue;
		columnIds.add(record.id);
		let groups = parseGroups(record.groups, groupIds, tiles);
		// Legacy lh.studyspace.v1 records stored `tileIds`. 1 tile → one group;
		// 2 tiles → two one-tile groups preserving the old vertical stack.
		if (!groups.length && Array.isArray(record.tileIds)) {
			groups = [];
			for (const candidate of record.tileIds as unknown[]) {
				if (typeof candidate !== "string" || !tiles[candidate]) continue;
				if (groups.some((group) => group.tabIds.includes(candidate))) continue;
				// Derive an id that is unique across ALL columns seen so far.
				let id = `g-${candidate}`;
				if (groupIds.has(id)) {
					let suffix = 2;
					while (groupIds.has(`${id}-${suffix}`)) suffix++;
					id = `${id}-${suffix}`;
				}
				groupIds.add(id);
				groups.push(makeGroup([candidate], id));
			}
		}
		const heights = clampGroupHeights(record.heights, groups.length);
		columns.push({
			id: record.id,
			width: isColumnWidth(record.width) ? record.width : "full",
			groups,
			split: isFiniteNumber(record.split) ? clampSplit(record.split) : 0.5,
			// Only persist a complete, floored height set for a stacked column.
			...(heights && heights.length === groups.length && groups.length > 0 && heights.every((value) => value >= GROUP_MIN_HEIGHT)
				? { heights } : {}),
			...(isFiniteNumber(record.pxWidth) && record.pxWidth >= COLUMN_MIN_WIDTH
				? { pxWidth: record.pxWidth } : {}),
			// Persist the resolved row explicitly; absent legacy ids default to
			// the base row and unknown ids are mapped to the first row.
			rowId: typeof record.rowId === "string" && record.rowId && rowIds.has(record.rowId)
				? record.rowId : rows[0]!.id,
		});
	}
	if (columns.length === 0) columns.push(makeColumn("col-1", columns, [], rows[0]!.id));

	// --- legacy floating tiles: collect every tile a persisted float carried.
	// Frames are gone, but no tile may be lost: they are appended as one new
	// column at the strip end below. Frames/z/origin need not be valid.
	const carriedIds: string[] = [];
	// A multi-tab float remembers which of its tabs was showing. Keep it so the
	// migrated group renders the same window the user had focused.
	const floatActiveTabIds: string[] = [];
	const rawFloating = asRecord(root.floating);
	if (rawFloating) {
		const seen = new Set<string>();
		for (const [id, value] of Object.entries(rawFloating)) {
			const record = asRecord(value);
			const ids = [id, ...(record && Array.isArray(record.tabIds) ? record.tabIds : [])];
			for (const candidate of ids) {
				if (typeof candidate !== "string" || !tiles[candidate] || seen.has(candidate)) continue;
				seen.add(candidate);
				carriedIds.push(candidate);
			}
			if (record && typeof record.activeTabId === "string") floatActiveTabIds.push(record.activeTabId);
		}
	}
	const carried = new Set(carriedIds);

	// One tile may appear in only one group: keep the first occurrence.
	const placed = new Set<string>();
	for (const column of columns) {
		column.groups = column.groups.map((group) => ({
			...group,
			tabIds: group.tabIds.filter((id) => {
				if (placed.has(id)) return false;
				placed.add(id);
				return true;
			}),
		})).filter((group) => group.tabIds.length > 0);
		for (const group of column.groups) {
			if (!group.tabIds.includes(group.activeTabId)) group.activeTabId = group.tabIds[0]!;
		}
	}
	// Orphans join the last group of the last column (creating one if needed).
	// Floating tiles are excluded here: they get their own column below.
	for (const id of Object.keys(tiles)) {
		if (placed.has(id) || carried.has(id)) continue;
		let last = columns[columns.length - 1]!;
		if (!last.groups.length) last.groups.push(makeGroup([], nextGroupId(allGroupsOf(columns))));
		const group = last.groups[last.groups.length - 1]!;
		group.tabIds.push(id);
		placed.add(id);
	}
	// Every tile that was floating lands in ONE new column at the end. An id
	// already docked (a corrupt record) stays where it is rather than doubling.
	const migrated = carriedIds.filter((id) => !placed.has(id));
	if (migrated.length) {
		const column = makeColumn(nextColumnId(columns), columns, migrated, rows[0]!.id);
		// The strip renders group.activeTabId, so the window the float showed
		// must stay active — in a pre-T155 record it matches focusedTileId.
		// An invalid activeTabId falls back to the first carried id in makeGroup.
		const focusedId = typeof root.focusedTileId === "string" ? root.focusedTileId : null;
		const active = focusedId && floatActiveTabIds.includes(focusedId) && migrated.includes(focusedId)
			? focusedId
			: floatActiveTabIds.find((id) => migrated.includes(id));
		if (active) column.groups[0]!.activeTabId = active;
		columns.push(column);
	}

	const focused = typeof root.focusedTileId === "string" && tiles[root.focusedTileId]
		? root.focusedTileId
		: null;
	const activeGroupId = typeof root.activeGroupId === "string" && columns.some((column) =>
		column.groups.some((group) => group.id === root.activeGroupId))
		? root.activeGroupId : undefined;
	const width = isFiniteNumber(root.filesWidth)
		? clamp(Math.round(root.filesWidth), FILES_MIN_WIDTH, FILES_MAX_WIDTH)
		: FILES_DEFAULT_WIDTH;
	const quarter = parseQuarterMarker(root.quarter, tiles);
	const quarterSnapshot = parseQuarterSnapshot(root.quarterSnapshot, tiles, rows);
	return {
		columns: absorbEmptyColumns(columns, []).map((column) => ({
			...column, rowId: rowIdOfColumn(column),
		})),
		rows,
		tiles,
		focusedTileId: focused,
		...(activeGroupId ? { activeGroupId } : {}),
		filesWidth: width,
		filesCollapsed: typeof root.filesCollapsed === "boolean" ? root.filesCollapsed : false,
		overviewOpen: typeof root.overviewOpen === "boolean" ? root.overviewOpen : false,
		...(quarter ? { quarter } : {}),
		...(quarterSnapshot ? { quarterSnapshot } : {}),
	};
}

export function readStudySpace(raw?: string | null, storage?: StudySpaceStorage): StudySpaceState {
	let source = raw;
	if (source === undefined) {
		try {
			source = (storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined))?.getItem(STUDY_SPACE_STORAGE_KEY) ?? null;
		} catch {
			source = null;
		}
	}
	return parseStudySpace(source);
}

export function writeStudySpace(state: StudySpaceState, storage?: StudySpaceStorage): void {
	try {
		const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
		target?.setItem(STUDY_SPACE_STORAGE_KEY, serializeStudySpace(state));
	} catch {
		// Storage can be unavailable (private mode / SSR): never break the shell.
	}
}

/** One compact context entry per open tile, in reading order. Titles are
 *  never truncated; `page` is reported only for a finite positive integer. */
export function visibleContext(state: StudySpaceState): VisibleContextEntry[] {
	const out: VisibleContextEntry[] = [];
	for (const id of readingOrder(state)) {
		const tile = state.tiles[id];
		if (!tile) continue;
		const rawPage = tile.state?.page;
		const page = isFiniteNumber(rawPage) && Number.isInteger(rawPage) && rawPage > 0 ? rawPage : undefined;
		out.push({
			kind: tile.kind,
			...(tile.fileId ? { fileId: tile.fileId } : {}),
			title: tile.title,
			...(page !== undefined ? { page } : {}),
		});
	}
	return out;
}
