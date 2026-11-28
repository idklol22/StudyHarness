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

export type { OpenTileOptions, StudySpaceApi, TileComponentProps, TileKind, TileRef, VisibleContextEntry } from "./kinds.ts";

/** The single persisted key. Older/later `lh.studyspace.*` keys are never used. */
export const STUDY_SPACE_STORAGE_KEY = "lh.studyspace.v1";

export type ColumnWidth = "third" | "half" | "twothirds" | "full";

/** T158 — the four screen quarters a window can occupy. `t`/`b` is the
 *  vertical slot inside a half-width column; `l`/`r` selects the column. */
export type Quarter = "tl" | "tr" | "bl" | "br";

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
/** Exact pixel floor shared by columns and floating windows. */
export const COLUMN_MIN_WIDTH = 240;
export const FLOATING_MIN_WIDTH = 240;
export const FLOATING_MIN_HEIGHT = 240;
export const FILES_MIN_WIDTH = 220;
export const FILES_MAX_WIDTH = 360;
export const FILES_DEFAULT_WIDTH = 280;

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

/** The eight resize directions of a floating frame. */
export type FloatEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Viewport-space rect of a floating tile, persisted with the layout. */
export interface FloatRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** One floating tile: its exact screen frame plus the slot it came from.
 *  Older records only carry the frame/z/origin; a float may also carry a
 *  whole Chrome-style tab group (`tabIds.length > 1`). */
export interface FloatingTile extends FloatRect {
	/** Stacking order; a new float uses `1 + max(existing z)`. */
	z: number;
	/** Column it was docked in, so `dockTile` can restore it. */
	originColumnId?: string;
	/** Group index inside that column, so `dockTile` restores the position. */
	index?: number;
	/** The group the float left, when it was docked before. */
	groupId?: string;
	/** Every tab travelling with this float. Defaults to `[tile.id]`. */
	tabIds?: string[];
	/** Which of `tabIds` the floating window renders. */
	activeTabId?: string;
	/** Group slot inside `originColumnId`, used when re-docking a group. */
	tabIndex?: number;
}

/** The tab ids carried by a float, always at least its own id. */
export function floatingTabIds(id: string, entry: FloatingTile): string[] {
	const ids = Array.isArray(entry?.tabIds)
		? entry.tabIds.filter((candidate): candidate is string => typeof candidate === "string" && Boolean(candidate))
		: [];
	return ids.length ? [...new Set(ids)] : [id];
}

export interface StudySpaceState {
	columns: Column[];
	tiles: Record<string, TileRef>;
	focusedTileId: string | null;
	/** Last group a file/note joined. */
	activeGroupId?: string;
	/** Floating tiles are excluded from `columns` but stay in `tiles`. */
	floating: Record<string, FloatingTile>;
	filesWidth: number;
	filesCollapsed: boolean;
	overviewOpen: boolean;
	/** T158 — fullscreen is a VIEW of one window: no column/tab is removed, so
	 *  exiting restores the exact layout. Transient; never persisted. */
	fullscreenTileId?: string | null;
	/** T158 — the quarter the focused window was last placed in, so
	 *  Ctrl+Alt+Arrow can move to the adjacent quarter. */
	quarter?: { tileId: string; quadrant: Quarter } | null;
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
	| { type: "moveTile"; id: string; toColumnId: string; index?: number; newColumn?: boolean; width?: ColumnWidth }
	| { type: "stackTile"; id: string; ontoId: string }
	/** T154 — move the focused window's whole group above/below another
	 *  window, creating a SEPARATE group (never a tab). */
	| { type: "stackWindow"; id: string; ontoId: string; edge?: "top" | "bottom" }
	/** T154 — pull a stacked window back out into its own column. */
	| { type: "unstackWindow"; id: string }
	/** T154 — move a whole window up/down; at the edge, split into the
	 *  neighbouring column. */
	| { type: "moveWindow"; id: string; direction: -1 | 1 }
	/** T154 — focus the active tab of the group above/below in this column. */
	| { type: "focusStackedWindow"; id: string; direction: -1 | 1 }
	/** T154 — persist divider-dragged pixel heights (each >= 240px). */
	| { type: "setGroupHeights"; columnId: string; heights: number[] }
	| { type: "splitTile"; id: string; newColumn?: boolean }
	| { type: "joinTab"; id: string; ontoId: string }
	| { type: "reorderTab"; id: string; toGroupId: string; index: number }
	| { type: "splitTab"; id: string }
	| { type: "setActiveTab"; groupId: string; tabId: string }
	| { type: "floatTile"; id: string; rect?: FloatRect }
	| { type: "floatTab"; id: string; rect?: FloatRect }
	| { type: "dockTile"; id: string; columnId?: string; index?: number; ontoId?: string; newGroup?: boolean; activeTabId?: string }
	| { type: "setFloatFrame"; id: string; x: number; y: number; width?: number; height?: number }
	| { type: "raiseFloat"; id: string }
	| { type: "resetSizes" }
	| { type: "resizeColumn"; columnId: string; width: ColumnWidth }
	| { type: "setColumnPxWidth"; columnId: string; width: number }
	| { type: "resizeFloat"; id: string; edge: FloatEdge; dx: number; dy: number; frame?: FloatRect }
	| { type: "cycleWidth"; columnId: string }
	| { type: "setSplit"; columnId: string; split: number }
	| { type: "moveColumn"; columnId: string; toIndex: number }
	| { type: "moveFocus"; direction: -1 | 1 }
	| { type: "moveFocusedColumn"; direction: -1 | 1 }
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
	/** Cycle the focused column's width one preset step (1/3 → 1/2 → 2/3 → full). */
	| { type: "stepColumnWidth"; id: string; direction: -1 | 1 }
	/** Fullscreen one window (null restores the untouched layout). */
	| { type: "setFullscreen"; id: string | null }
	| DropAction;

/** Storage seam — localStorage by default, injectable in tests. */
export type StudySpaceStorage = Pick<Storage, "getItem" | "setItem">;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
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

function isFloatEdge(value: unknown): value is FloatEdge {
	return value === "n" || value === "s" || value === "e" || value === "w"
		|| value === "ne" || value === "nw" || value === "se" || value === "sw";
}

/**
 * Pure float resize: `dx`/`dy` move the dragged edges while the opposite edge
 * stays put; the frame never drops below `min` on either axis. Invalid frame,
 * edge or deltas return the SAME frame reference (no-op).
 */
export function resizeFloatFrame(
	frame: FloatRect,
	edge: FloatEdge,
	dx: number,
	dy: number,
	min: number = FLOATING_MIN_WIDTH,
): FloatRect {
	if (!frame || !isFloatEdge(edge) || !isFiniteNumber(dx) || !isFiniteNumber(dy)) return frame;
	if (!isFiniteNumber(frame.x) || !isFiniteNumber(frame.y)
		|| !isFiniteNumber(frame.width) || !isFiniteNumber(frame.height)
		|| !isFiniteNumber(min)) return frame;
	const limit = min;
	let { x, y, width, height } = frame;
	const west = edge === "w" || edge === "nw" || edge === "sw";
	const east = edge === "e" || edge === "ne" || edge === "se";
	const north = edge === "n" || edge === "ne" || edge === "nw";
	const south = edge === "s" || edge === "se" || edge === "sw";
	if (west) {
		const right = x + width;
		x = Math.min(right - limit, x + dx);
		width = right - x;
	} else if (east) {
		width = Math.max(limit, width + dx);
	}
	if (north) {
		const bottom = y + height;
		y = Math.min(bottom - limit, y + dy);
		height = bottom - y;
	} else if (south) {
		height = Math.max(limit, height + dy);
	}
	// Guard against absurd (though finite) deltas and negative geometry.
	if (![x, y, width, height].every(isFiniteNumber)) return frame;
	return { x, y, width, height };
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
function makeColumn(id: string, allColumns: readonly Column[], tabIds: string[] = []): Column {
	return { id, width: "half", groups: [makeGroup(tabIds, nextGroupId(allGroupsOf(allColumns)))], split: 0.5 };
}

/** Copy of `floating` without one id; no-op when the id is absent. */
function omitFloating(floating: StudySpaceState["floating"], id: string): StudySpaceState["floating"] {
	if (!(id in floating)) return floating;
	const next = { ...floating };
	delete next[id];
	return next;
}

/** Closing one tab of a multi-tab float keeps the other tabs in that window.
 *  The closed id may be carried by a float keyed under a different tab. */
function omitFloatTab(floating: StudySpaceState["floating"], id: string): StudySpaceState["floating"] {
	const find = (candidateId: string): [string, FloatingTile] | undefined => {
		const entry = floating[candidateId];
		if (entry && floatingTabIds(candidateId, entry).includes(id)) return [candidateId, entry];
		return Object.entries(floating).find(([key, value]) => floatingTabIds(key, value).includes(id));
	};
	const found = find(id);
	if (!found) return floating;
	const [key, entry] = found;
	const ids = floatingTabIds(key, entry);
	if (ids.length <= 1) return omitFloating(floating, key);
	const tabIds = ids.filter((candidate) => candidate !== id);
	return {
		...floating,
		[key]: {
			...entry,
			tabIds,
			activeTabId: entry.activeTabId === id || !tabIds.includes(entry.activeTabId ?? "")
				? tabIds[0]! : entry.activeTabId,
		},
	};
}

/** Off-viewport-free fallback frame, used when no DOM rect was supplied. */
function defaultFloatRect(columnIndex: number): FloatRect {
	const slot = Math.max(0, columnIndex);
	return { x: 80 + slot * 24, y: 80 + slot * 16, width: 480, height: 320 };
}

export function emptyStudySpace(): StudySpaceState {
	return {
		columns: [{ id: "col-1", width: "half", groups: [], split: 0.5 }],
		tiles: {},
		focusedTileId: null,
		filesWidth: FILES_DEFAULT_WIDTH,
		filesCollapsed: false,
		overviewOpen: false,
		floating: {},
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

/** Columns left to right, tabs top to bottom in each group, then floats in z order. */
export function readingOrder(state: StudySpaceState): string[] {
	const out: string[] = [];
	for (const column of state.columns) for (const id of columnTileIds(column)) if (!out.includes(id)) out.push(id);
	const floating = Object.entries(state.floating).sort((a, b) => a[1].z - b[1].z);
	for (const [id, entry] of floating) {
		for (const tabId of floatingTabIds(id, entry)) {
			if (state.tiles[tabId] && !out.includes(tabId)) out.push(tabId);
		}
	}
	return out;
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
				if (floatingIds.has(id)) {
					if (!errors.includes(`tile ${id} is both docked and floating`)) {
						errors.push(`tile ${id} is both docked and floating`);
					}
				}
			}
		}
	}
	for (const id of floatingIds) {
		if (placed.has(id) && !errors.includes(`tile ${id} is both docked and floating`)) {
			errors.push(`tile ${id} is both docked and floating`);
		}
	}
	const empty = state.columns.length === 1 && state.columns[0]!.groups.length === 0
		&& Object.keys(state.tiles).length === 0 && Object.keys(floating).length === 0;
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

/** Removes every occurrence of `id` from all groups/floats. Returns fresh columns. */
function removeFromLayout(state: StudySpaceState, id: string): Column[] {
	return removeIdsFromLayout(state, [id]);
}

/** All floating ids that must leave the strip with a group of tabs. */
function floatIds(state: StudySpaceState, id: string): string[] {
	const entry = state.floating[id];
	return entry ? floatingTabIds(id, entry) : [id];
}

/** A fresh floating entry for a docked group, carrying its group identity. */
function floatEntryFor(
	state: StudySpaceState,
	id: string,
	home: { column: Column; group: TabGroup },
	rect?: FloatRect,
): FloatingTile {
	const z = 1 + Object.values(state.floating).reduce((max, entry) => Math.max(max, entry.z), 0);
	return {
		...(rect ?? defaultFloatRect(state.columns.indexOf(home.column))),
		z,
		originColumnId: home.column.id,
		index: home.column.groups.indexOf(home.group),
		groupId: home.group.id,
		tabIds: [id],
		activeTabId: id,
		tabIndex: home.column.groups.indexOf(home.group),
	};
}

/** Prune groups that became empty, then columns that became empty. */
function pruneEmptyGroups(columns: Column[]): Column[] {
	const withGroups = columns.map((column) => ({
		...column,
		groups: column.groups.filter((group) => group.tabIds.length > 0),
	}));
	return absorbEmptyColumns(withGroups, []);
}

/** The group a new file/note joins: focused tab, else activeGroupId, else last. */
function joinTargetGroup(state: StudySpaceState): { columnIndex: number; groupIndex: number } {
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
			if (gi >= 0) return { columnIndex: ci, groupIndex: gi };
		}
	}
	const ci = Math.max(0, state.columns.length - 1);
	const column = state.columns[ci]!;
	if (column.groups.length) return { columnIndex: ci, groupIndex: column.groups.length - 1 };
	// A one-column empty workspace: create the first group in place.
	return { columnIndex: ci, groupIndex: 0 };
}

/**
 * The one mutation entry point. Unknown actions and no-ops return the exact
 * input reference; nothing (including `TileRef.state`) is ever mutated.
 */
export function studySpaceReducer(state: StudySpaceState, action: StudySpaceAction): StudySpaceState {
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
				const at = target >= 0 ? target + 1 : columns.length;
				columns = [...columns.slice(0, at), makeColumn(nextColumnId(columns), columns), ...columns.slice(at)];
				target = at;
				groupIndex = 0;
				// The only empty column permitted is the single empty root. Fill
				// it in place instead of leaving a zombie column behind.
				if (state.columns.length === 1 && state.columns[0]!.groups.length === 0) {
					const root = columns[0]!;
					const fresh = columns[1]!;
					columns = [{ ...root, groups: fresh.groups }, ...columns.slice(2)];
					target = 0;
				}
			} else if (opts.columnId) {
				target = columns.findIndex((column) => column.id === opts.columnId);
				if (target < 0) return state;
				const at = joinTargetGroupForColumn(state, columns, target);
				groupIndex = at;
			} else {
				const at = joinTargetGroup(state);
				target = at.columnIndex;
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
				if (!groups[groupIndex]) groups[groupIndex] = makeGroup([], nextGroupId(groups));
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
				floating: omitFloatTab(state.floating, action.id),
			};
		}
		case "floatTile":
		case "floatTab": {
			const { id, rect } = action;
			if (!id || !state.tiles[id] || state.floating[id]) return state;
			// A tab carried by another float is already in exactly one place.
			if (Object.values(state.floating).some((entry) => floatingTabIds("", entry).includes(id))) return state;
			const home = groupFor(state, id);
			if (!home) return state;
			const measured = rect && [rect.x, rect.y, rect.width, rect.height].every(isFiniteNumber)
				? {
					x: rect.x,
					y: rect.y,
					width: Math.max(FLOATING_MIN_WIDTH, rect.width),
					height: Math.max(FLOATING_MIN_HEIGHT, rect.height),
				}
				: undefined;
			const entry = floatEntryFor(state, id, home, measured);
			// The id leaves EVERY group first, so it can never be in two places.
			const columns = reconcileHeights(state.columns, pruneEmptyGroups(removeFromLayout(state, id)));
			const floating = { ...state.floating, [id]: entry };
			const activeGroupId = state.activeGroupId;
			const repaired = activeGroupId && !columns.some((column) => column.groups.some((group) => group.id === activeGroupId));
			return {
				...state,
				columns,
				floating,
				focusedTileId: id,
				...(repaired ? { activeGroupId: undefined } : {}),
			};
		}
		case "setFloatFrame": {
			const entry = state.floating[action.id];
			if (!entry) return state;
			const patch: Partial<FloatingTile> = {};
			for (const key of ["x", "y", "width", "height"] as const) {
				const value = action[key];
				if (isFiniteNumber(value)) patch[key] = key === "width" || key === "height"
					? Math.max(FLOATING_MIN_WIDTH, value)
					: value;
			}
			if (!Object.keys(patch).length) return state;
			return { ...state, floating: { ...state.floating, [action.id]: { ...entry, ...patch } } };
		}
		case "resizeFloat": {
			const entry = state.floating[action.id];
			if (!entry || !isFloatEdge(action.edge)) return state;
			// A resolved frame (sent by the DOM gesture after viewport clamping)
			// is authoritative: render and store can never disagree. Callers
			// without a DOM still send dx/dy and get the pure delta path.
			let next: FloatRect;
			if (action.frame) {
				const f = action.frame;
				if (![f.x, f.y, f.width, f.height].every(isFiniteNumber)
					|| f.width < FLOATING_MIN_WIDTH || f.height < FLOATING_MIN_HEIGHT) return state;
				next = { x: f.x, y: f.y, width: f.width, height: f.height };
			} else {
				next = resizeFloatFrame(entry, action.edge, action.dx, action.dy);
			}
			if (next.x === entry.x && next.y === entry.y
				&& next.width === entry.width && next.height === entry.height) return state;
			return { ...state, floating: { ...state.floating, [action.id]: { ...entry, ...next } } };
		}
		case "dockTile": {
			const { id, columnId, index, ontoId, newGroup, activeTabId } = action;
			const entry = state.floating[id];
			if (!id || !entry || !state.tiles[id]) return state;
			const ids = floatingTabIds(id, entry).filter((tabId) => Boolean(state.tiles[tabId]));
			if (!ids.length) return state;
			// Which of the dragged float's tabs the user actually dropped. When
			// omitted it is the map key, preserving the older callers.
			const activate = activeTabId && ids.includes(activeTabId) ? activeTabId : id;
			// Resolve the drop target BEFORE removing anything: a group that
			// holds the dragged tile itself is not a valid destination.
			const onto = ontoId && !ids.includes(ontoId) && ontoId !== id ? ontoId : undefined;
			const ontoHome = onto ? groupFor(state, onto) : undefined;
			const ontoFloat = onto && !newGroup ? state.floating[onto] : undefined;
			// Remove the whole float from the layout in one step: its tabs can
			// never remain docked (or in another float) after this action.
			let columns = removeIdsFromLayout(state, ids);
			const floating = { ...state.floating };
			for (const tabId of ids) delete floating[tabId];
			if (ontoFloat) {
				// Dropping onto another floating window's tab bar joins that
				// window's group rather than inserting a docked column slot.
				const targetIds = floatingTabIds(onto!, ontoFloat);
				const joined = [...new Set([...targetIds, ...ids])];
				const z = 1 + Object.values(floating).reduce((max, other) => Math.max(max, other.z), 0);
				floating[onto!] = { ...ontoFloat, tabIds: joined, activeTabId: activate, z };
				return { ...state, columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)), floating, focusedTileId: activate };
			}
			const preferred = columnId ?? ontoHome?.column.id ?? entry.originColumnId ?? columns[0]?.id;
			let target = columns.findIndex((column) => column.id === preferred);
			if (target < 0) target = columns.length - 1;
			if (target < 0) return state;
			const bucket = columns[target]!;
			const home = !newGroup && ontoHome
				? columns.find((column) => column.id === ontoHome.column.id)
					?.groups.find((group) => group.id === ontoHome.group.id)
				: undefined;
			if (home) {
				const group: TabGroup = {
					...home,
					tabIds: [...home.tabIds.filter((tabId) => !ids.includes(tabId)), ...ids],
					activeTabId: activate,
				};
				columns = columns.map((column) => column.id === ontoHome!.column.id
					? { ...column, groups: column.groups.map((candidate) => candidate.id === group.id ? group : candidate) }
					: column);
				return { ...state, columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)), floating, focusedTileId: activate, activeGroupId: group.id };
			}
			// T154 — a column holds at most three windows.
			if (bucket.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const slot = isFiniteNumber(index) ? index : (isFiniteNumber(entry.tabIndex) ? entry.tabIndex : entry.index);
			const at = isFiniteNumber(slot) ? clamp(Math.trunc(slot), 0, bucket.groups.length) : bucket.groups.length;
			const group = makeGroup(ids, nextGroupId(bucket.groups));
			bucket.groups.splice(at, 0, group);
			return {
				...state,
				columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)),
				floating,
				focusedTileId: activate,
				activeGroupId: group.id,
			};
		}
		case "raiseFloat": {
			const entry = state.floating[action.id];
			if (!entry) return state;
			const max = Object.values(state.floating).reduce((top, other) => Math.max(top, other.z), 0);
			if (entry.z >= max) return state; // already topmost: repeat focus is a no-op
			return { ...state, floating: { ...state.floating, [action.id]: { ...entry, z: max + 1 } } };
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
				const at = target + 1;
				columns.splice(at, 0, makeColumn(nextColumnId(columns), columns));
				target = at;
			}
			const bucket = columns[target];
			if (!bucket) return state;
			// T154 — a column holds at most three windows.
			if (bucket.groups.length >= MAX_GROUPS_PER_COLUMN) return state;
			const at = isFiniteNumber(index) ? clamp(Math.trunc(index), 0, bucket.groups.length) : bucket.groups.length;
			const group = makeGroup([id], nextGroupId(bucket.groups));
			bucket.groups.splice(at, 0, group);
			columns = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			if (isColumnWidth(width)) {
				for (const column of columns) {
					if (column.id === sourceWidthId || column.id === bucket.id) {
						column.width = width;
					}
				}
			}
			return { ...state, columns, activeGroupId: group.id, floating: omitFloating(state.floating, id) };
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
			const group = { ...makeGroup(tabs, nextGroupId(column.groups)), activeTabId: activate };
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
			// 04-T143 review: a tab bar can belong to a floating group too. A
			// docked source joining one must land in that float atomically.
			if (!groupFor(state, ontoId)) {
				const match = Object.entries(state.floating).find(([key, entry]) =>
					(key === ontoId || floatingTabIds(key, entry).includes(ontoId))
					&& !floatingTabIds(key, entry).includes(id));
				if (!match) return state;
				const [floatKey, entry] = match;
				const tabIds = [...floatingTabIds(floatKey, entry), id];
				const z = 1 + Object.values(state.floating).reduce((max, other) => Math.max(max, other.z), 0);
				return {
					...state,
					columns: reconcileHeights(state.columns, pruneEmptyGroups(removeFromLayout(state, id))),
					floating: { ...state.floating, [floatKey]: { ...entry, tabIds, activeTabId: id, z } },
					focusedTileId: id,
				};
			}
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
			return { ...state, columns: pruned, activeGroupId: group.id, floating: omitFloating(state.floating, id) };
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
			return { ...state, columns: reconcileHeights(state.columns, pruneEmptyGroups(columns)), activeGroupId: toGroupId, floating: omitFloating(state.floating, id) };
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
			const fresh = makeColumn(nextColumnId(columns), columns, [id]);
			columns.splice(at, 0, fresh);
			const pruned = reconcileHeights(state.columns, pruneEmptyGroups(columns));
			return { ...state, columns: pruned, activeGroupId: fresh.groups[0]!.id };
		}
		case "setActiveTab": {
			const { groupId, tabId } = action;
			if (!groupId || !tabId || !state.tiles[tabId]) return state;
			const home = groupById(state, groupId);
			if (!home) {
				// A floating group's tab strip uses the same action; its group
				// lives in `floating`, not in a column.
				const match = Object.entries(state.floating).find(([id, entry]) =>
					(!entry.groupId || entry.groupId === groupId) && floatingTabIds(id, entry).includes(tabId));
				if (!match) return state;
				const [floatId, entry] = match;
				if (entry.activeTabId === tabId && state.focusedTileId === tabId) return state;
				return {
					...state,
					focusedTileId: tabId,
					floating: { ...state.floating, [floatId]: { ...entry, activeTabId: tabId } },
				};
			}
			if (!home.tabIds.includes(tabId)) return state;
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
			const to = clamp(Math.trunc(action.toIndex), 0, state.columns.length - 1);
			if (from === to) return state;
			const columns = state.columns.slice();
			const [moved] = columns.splice(from, 1);
			if (!moved) return state;
			columns.splice(to, 0, moved);
			return { ...state, columns };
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
			const to = from + action.direction;
			if (to < 0 || to >= state.columns.length) return state;
			const columns = state.columns.slice();
			const [moved] = columns.splice(from, 1);
			if (!moved) return state;
			columns.splice(to, 0, moved);
			return { ...state, columns };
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
			const group = { ...makeGroup(tabs, nextGroupId(column.groups)), activeTabId: id };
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
		case "setQuarter":
			return applyQuarter(state, action.id, action.quadrant);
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
			} else if (!isFiniteNumber(target.columnIndex)) {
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

			if (target.kind === "gap") {
				const at = clamp(Math.trunc(target.columnIndex), 0, columns.length);
				const fresh = makeColumn(nextColumnId(columns), columns, tabs);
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
				const group = { ...makeGroup(tabs, nextGroupId(column.groups)), activeTabId: activate };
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

/** T158 — place a whole WINDOW in a screen quarter: a half-width column at
 *  the left/right edge, with its group at the top/bottom of that column. The
 *  group (all its tabs) travels as one; heights and widths stay reconciled. */
function applyQuarter(state: StudySpaceState, id: string, quadrant: Quarter): StudySpaceState {
	if (!id || !state.tiles[id] || !["tl", "tr", "bl", "br"].includes(quadrant)) return state;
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
	};
}

/** When an explicit columnId is supplied, join its last group (or make one). */
function joinTargetGroupForColumn(state: StudySpaceState, columns: Column[], columnIndex: number): number {
	const column = columns[columnIndex]!;
	if (column.groups.length) return column.groups.length - 1;
	return 0;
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
		})),
		tiles,
		focusedTileId: state.focusedTileId,
		...(state.activeGroupId ? { activeGroupId: state.activeGroupId } : {}),
		filesWidth: state.filesWidth,
		filesCollapsed: state.filesCollapsed,
		overviewOpen: state.overviewOpen,
		floating: Object.fromEntries(Object.keys(state.floating).sort().map((id) => {
			const entry = state.floating[id]!;
			return [id, {
				x: entry.x,
				y: entry.y,
				width: entry.width,
				height: entry.height,
				z: entry.z,
				...(entry.originColumnId ? { originColumnId: entry.originColumnId } : {}),
				...(isFiniteNumber(entry.index) ? { index: entry.index } : {}),
				...(entry.groupId ? { groupId: entry.groupId } : {}),
				...(Array.isArray(entry.tabIds) ? { tabIds: floatingTabIds(id, entry) } : {}),
				...(entry.activeTabId ? { activeTabId: entry.activeTabId } : {}),
				...(isFiniteNumber(entry.tabIndex) ? { tabIndex: entry.tabIndex } : {}),
			}];
		})),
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
		});
	}
	if (columns.length === 0) columns.push(makeColumn("col-1", columns));

	// --- floating: valid frames only, and only for tiles that exist. An id
	// cannot be both floating and docked: floating wins.
	const floating: Record<string, FloatingTile> = {};
	const rawFloating = asRecord(root.floating);
	if (rawFloating) {
		for (const [id, value] of Object.entries(rawFloating)) {
			const record = asRecord(value);
			if (!record || !tiles[id]) continue;
			if (!isFiniteNumber(record.x) || !isFiniteNumber(record.y)
				|| !isFiniteNumber(record.width) || !isFiniteNumber(record.height)
				|| !isFiniteNumber(record.z)) continue;
			const rawIds = Array.isArray(record.tabIds) ? record.tabIds : [];
			const tabIds: string[] = [];
			for (const candidate of rawIds) {
				if (typeof candidate !== "string" || !tiles[candidate] || tabIds.includes(candidate)) continue;
				tabIds.push(candidate);
			}
			if (!tabIds.includes(id)) tabIds.unshift(id);
			const active = typeof record.activeTabId === "string" && tabIds.includes(record.activeTabId)
				? record.activeTabId : id;
			floating[id] = {
				x: record.x,
				y: record.y,
				width: Math.max(FLOATING_MIN_WIDTH, record.width),
				height: Math.max(FLOATING_MIN_HEIGHT, record.height),
				z: Math.max(1, Math.trunc(record.z)),
				...(typeof record.originColumnId === "string" && record.originColumnId
					? { originColumnId: record.originColumnId } : {}),
				...(isFiniteNumber(record.index) ? { index: Math.max(0, Math.trunc(record.index)) } : {}),
				...(typeof record.groupId === "string" && record.groupId ? { groupId: record.groupId } : {}),
				tabIds,
				activeTabId: active,
				...(isFiniteNumber(record.tabIndex) ? { tabIndex: Math.max(0, Math.trunc(record.tabIndex)) } : {}),
			};
		}
	}
	const floatingIds = new Set<string>();
	for (const [id, entry] of Object.entries(floating)) {
		for (const tabId of floatingTabIds(id, entry)) floatingIds.add(tabId);
	}
	// Remove every floating tab id from every group; prune any group left empty.
	for (const column of columns) {
		column.groups = column.groups
			.map((group) => ({ ...group, tabIds: group.tabIds.filter((id) => !floatingIds.has(id)) }))
			.filter((group) => group.tabIds.length > 0)
			.map((group) => floatingIds.has(group.activeTabId)
				? { ...group, activeTabId: group.tabIds[group.tabIds.length - 1]! } : group);
	}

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
	for (const id of Object.keys(tiles)) {
		if (placed.has(id) || floatingIds.has(id)) continue;
		let last = columns[columns.length - 1]!;
		if (!last.groups.length) last.groups.push(makeGroup([], nextGroupId(last.groups)));
		const group = last.groups[last.groups.length - 1]!;
		group.tabIds.push(id);
		placed.add(id);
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
	return {
		columns: absorbEmptyColumns(columns, []),
		tiles,
		focusedTileId: focused,
		...(activeGroupId ? { activeGroupId } : {}),
		filesWidth: width,
		filesCollapsed: typeof root.filesCollapsed === "boolean" ? root.filesCollapsed : false,
		overviewOpen: typeof root.overviewOpen === "boolean" ? root.overviewOpen : false,
		floating,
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
