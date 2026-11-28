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
/** Exact pixel floor for columns. */
export const COLUMN_MIN_WIDTH = 240;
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

export interface StudySpaceState {
	columns: Column[];
	tiles: Record<string, TileRef>;
	focusedTileId: string | null;
	/** Last group a file/note joined. */
	activeGroupId?: string;
	filesWidth: number;
	filesCollapsed: boolean;
	overviewOpen: boolean;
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
	| { type: "setFilesWidth"; width: number }
	| { type: "toggleFilesCollapsed" }
	| { type: "setOverview"; open: boolean }
	| { type: "overviewDrop"; id: string; drop: OverviewDrop }
	| DropAction;

/** Storage seam — localStorage by default, injectable in tests. */
export type StudySpaceStorage = Pick<Storage, "getItem" | "setItem">;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function clampSplit(value: number): number {
	return clamp(value, SPLIT_MIN, SPLIT_MAX);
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
function makeColumn(id: string, allColumns: readonly Column[], tabIds: string[] = []): Column {
	return { id, width: "half", groups: [makeGroup(tabIds, nextGroupId(allGroupsOf(allColumns)))], split: 0.5 };
}

export function emptyStudySpace(): StudySpaceState {
	return {
		columns: [{ id: "col-1", width: "half", groups: [], split: 0.5 }],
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

/** Columns left to right, tabs top to bottom in each group. */
export function readingOrder(state: StudySpaceState): string[] {
	const out: string[] = [];
	for (const column of state.columns) for (const id of columnTileIds(column)) if (!out.includes(id)) out.push(id);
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
			const nextColumns = columns.map((column, index) => {
				if (index !== target) return column;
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
			const nextGroup = nextColumns[target]!.groups[groupIndex]!;
			return {
				...state,
				columns: nextColumns,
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
			let columns = pruneEmptyGroups(removeFromLayout(state, action.id));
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
			};
		}
		case "resetSizes": {
			const needsReset = state.columns.some((column) => column.width !== "full" || column.split !== 0.5
				|| column.pxWidth !== undefined);
			if (!needsReset) return state;
			return {
				...state,
				columns: state.columns.map(({ pxWidth: _pxWidth, ...column }) => ({ ...column, width: "full" as const, split: 0.5 })),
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
			const at = isFiniteNumber(index) ? clamp(Math.trunc(index), 0, bucket.groups.length) : bucket.groups.length;
			const group = makeGroup([id], nextGroupId(bucket.groups));
			bucket.groups.splice(at, 0, group);
			columns = pruneEmptyGroups(columns);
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
			// Alias of joinTab: joining a tab appends it to the target's group.
			return studySpaceReducer(state, { type: "joinTab", id: action.id, ontoId: action.ontoId });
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
			const pruned = pruneEmptyGroups(columns);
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
			return { ...state, columns: pruneEmptyGroups(columns), activeGroupId: toGroupId };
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
			const pruned = pruneEmptyGroups(columns);
			return { ...state, columns: pruned, activeGroupId: fresh.groups[0]!.id };
		}
		case "setActiveTab": {
			const { groupId, tabId } = action;
			if (!groupId || !tabId || !state.tiles[tabId]) return state;
			const home = groupById(state, groupId);
			if (!home) return state;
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
			columns[at] = { ...columns[at]!, split };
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
					columns: pruneEmptyGroups(columns),
					focusedTileId: activate,
					activeGroupId: fresh.groups[0]!.id,
				};
			}

			if (target.kind === "stack") {
				const ci = columns.findIndex((column) => column.id === target.columnId);
				if (ci < 0) return state;
				const column = columns[ci]!;
				const surviving = column.groups.findIndex((group) => group.id === target.groupId);
				const base = surviving >= 0 ? surviving : destGroupIndex;
				const at = clamp(target.edge === "top" ? base : base + 1, 0, column.groups.length);
				const group = { ...makeGroup(tabs, nextGroupId(column.groups)), activeTabId: activate };
				column.groups.splice(at, 0, group);
				return {
					...state,
					columns: pruneEmptyGroups(columns),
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
				columns: pruneEmptyGroups(columns),
				focusedTileId: activate,
				activeGroupId: destGroupId,
			};
		}
		default:
			return state;
	}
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
			...(isFiniteNumber(column.pxWidth) ? { pxWidth: column.pxWidth } : {}),
		})),
		tiles,
		focusedTileId: state.focusedTileId,
		...(state.activeGroupId ? { activeGroupId: state.activeGroupId } : {}),
		filesWidth: state.filesWidth,
		filesCollapsed: state.filesCollapsed,
		overviewOpen: state.overviewOpen,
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
 * Tiles carried by a persisted floating window migrate to a new column at the
 * end, so removing floating mode never loses a tile.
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
		columns.push({
			id: record.id,
			width: isColumnWidth(record.width) ? record.width : "full",
			groups,
			split: isFiniteNumber(record.split) ? clampSplit(record.split) : 0.5,
			...(isFiniteNumber(record.pxWidth) && record.pxWidth >= COLUMN_MIN_WIDTH
				? { pxWidth: record.pxWidth } : {}),
		});
	}
	if (columns.length === 0) columns.push(makeColumn("col-1", columns));

	// --- legacy floating tiles: collect every tile a persisted float carried.
	// Frames are gone, but no tile may be lost: they are appended as a new
	// column at the strip end below. Frames/z/origin need not be valid.
	const carriedIds: string[] = [];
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
		if (!last.groups.length) last.groups.push(makeGroup([], nextGroupId(last.groups)));
		const group = last.groups[last.groups.length - 1]!;
		group.tabIds.push(id);
		placed.add(id);
	}
	// Every tile that was floating lands in ONE new column at the end. An id
	// already docked (a corrupt record) stays where it is rather than doubling.
	const migrated = carriedIds.filter((id) => !placed.has(id));
	if (migrated.length) columns.push(makeColumn(nextColumnId(columns), columns, migrated));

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
