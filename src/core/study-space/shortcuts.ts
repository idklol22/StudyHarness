/**
 * 01-T139 — pure keyboard/follow-up mapping for the Workspace study space.
 * No React, no DOM, no IO. The connected shell maps a `ws-*` registry
 * action through `studySpaceActionForWorkspace` and dispatches the single
 * reducer action it returns; the two tile-creation chords return `null`
 * because they run the shell's async creation flows instead.
 */
import {
	COLUMN_FRACTIONS,
	COLUMN_MIN_WIDTH,
	clampColumnWidth,
	SPLIT_MAX,
	SPLIT_MIN,
	columnTileIds,
	groupForTile,
	type Column,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "./layout.ts";
import type { KeyAction } from "../keyboard.ts";

/** Every id in the subject-chat workspace family (registry-driven). */
export type WorkspaceFocusAction =
	| "ws-snap-left" | "ws-snap-right" | "ws-maximize" | "ws-restore"
	| "ws-col-prev" | "ws-col-next" | "ws-scroll-prev" | "ws-scroll-next"
	| "ws-focus-1" | "ws-focus-2" | "ws-focus-3" | "ws-focus-4" | "ws-focus-5"
	| "ws-focus-6" | "ws-focus-7" | "ws-focus-8" | "ws-focus-9"
	| "ws-close"
	| "ws-grow-width" | "ws-shrink-width" | "ws-grow-height" | "ws-shrink-height"
	| "ws-reset-size" | "ws-prev-tab" | "ws-next-tab" | "ws-overview"
	| "ws-stack" | "ws-split-tab" | "ws-move-up" | "ws-move-down"
	| "ws-focus-prev-window" | "ws-focus-next-window" | "ws-new-chat" | "ws-new-note";

/** Nominal strip width used to turn a preset fraction into a starting pixel
 *  width for keyboard resizing when a column has no persisted `pxWidth`. */
const KEYBOARD_STRIP_WIDTH = 1200;

/** Maximum follow-up nesting: a fourth request focuses its nearest ancestor. */
export const FOLLOW_UP_MAX_DEPTH = 3;
/** How many leading characters of a selection become a follow-up's title. */
export const FOLLOW_UP_TITLE_CHARS = 28;

/** "Follow-up: <first 28 chars>" (no raw newlines), or the bare label when empty. */
export function followUpTitle(selection: string): string {
	const short = String(selection ?? "").replace(/\s+/g, " ").trim();
	if (!short) return "Follow-up";
	return `Follow-up: ${short.slice(0, FOLLOW_UP_TITLE_CHARS)}${short.length > FOLLOW_UP_TITLE_CHARS ? "…" : ""}`;
}

/** Depth of a tile in its `parentTileId` chain, cycle-safe (a cycle stops at 1). */
export function followUpDepth(state: StudySpaceState, id: string): number {
	const seen = new Set<string>([id]);
	let cursor = id;
	let depth = 1;
	while (depth < FOLLOW_UP_MAX_DEPTH) {
		const next: unknown = state.tiles[cursor]?.state?.parentTileId;
		if (typeof next !== "string" || !next || next === cursor || seen.has(next) || !state.tiles[next]) break;
		seen.add(next);
		cursor = next;
		depth += 1;
	}
	return depth;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** Column holding a tile, if it is docked. */
function columnForTile(state: StudySpaceState, id: string): { column?: Column; index: number } {
	const direct = state.columns.find((candidate) => columnTileIds(candidate).includes(id));
	return direct ? { column: direct, index: state.columns.indexOf(direct) } : { index: -1 };
}

/** Which column a row-paging chord targets from the current focus. */
export function scrollDeltaFor(state: StudySpaceState, direction: -1 | 1 = 1, columnCount?: number): number {
	const count = isFiniteNumber(columnCount) ? Math.max(1, Math.trunc(columnCount!)) : state.columns.length;
	if (count === 0) return 0;
	const focused = state.focusedTileId;
	const at = focused ? state.columns.findIndex((column) => columnTileIds(column).includes(focused)) : -1;
	const base = at < 0 ? (direction === 1 ? -1 : count) : at;
	return clamp(base + direction, 0, count - 1);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/**
 * Where a new chat tile that follows `parentId` lands. `focus: false` keeps
 * the parent visible; the new column is immediately right of the parent's.
 */
export function followUpOpenAction(
	state: StudySpaceState,
	parentId: string,
	selection: string,
	tile: TileRef,
): StudySpaceAction | null {
	const parent = state.tiles[parentId];
	if (!parent || tile.id === parentId) return null;
	const parentHome = state.columns.find((column) => columnTileIds(column).includes(parentId));
	if (!parentHome) return null;
	const storedDepth = Number(parent.state?.depth ?? 1);
	if (Number.isFinite(storedDepth) && storedDepth >= FOLLOW_UP_MAX_DEPTH) return null;
	let depth = Math.max(followUpDepth(state, parentId), Number.isFinite(storedDepth) ? storedDepth : 1);
	const seen = new Set<string>([parentId, tile.id]);
	let cursor: string | undefined = parentId;
	while (cursor) {
		const next: unknown = state.tiles[cursor]?.state?.parentTileId;
		if (typeof next !== "string" || !next || seen.has(next)) break;
		seen.add(next);
		depth += 1;
		cursor = next;
	}
	if (depth >= FOLLOW_UP_MAX_DEPTH) return null; // deeper requests focus the nearest ancestor in the shell
	const short = selection.trim().slice(0, FOLLOW_UP_TITLE_CHARS);
	const title = followUpTitle(selection);
	return {
		type: "open",
		tile: {
			...tile,
			title,
			state: {
				...(tile.state ?? {}),
				parentTileId: parentId,
				parentTitle: parent.title,
				selection,
				depth: depth + 1,
			},
		},
		opts: { columnId: parentHome.id, newColumn: true, focus: false },
	};
}

/** Nearest ancestor still within the depth cap (used when a follow-up is capped). */
export function followUpFocusTarget(state: StudySpaceState, parentId: string): string | null {
	const seen = new Set<string>([parentId]);
	let cursor = parentId;
	let depth = 1;
	while (depth < FOLLOW_UP_MAX_DEPTH) {
		const next: unknown = state.tiles[cursor]?.state?.parentTileId;
		if (typeof next !== "string" || !next || seen.has(next) || !state.tiles[next]) break;
		seen.add(next);
		cursor = next;
		depth += 1;
	}
	return cursor && state.tiles[cursor] ? cursor : null;
}

/**
 * T154 — the predecessor of `id` is the previous WINDOW in reading order
 * (columns left-to-right, groups top-to-bottom), never another tab of the same
 * group. The returned action puts `id` in a new group BELOW that predecessor.
 * Shared by the `ws-stack` chord and the tile-menu stack control so both obey
 * exactly the same vertical-tiling rule.
 */
export function stackBelowPreviousAction(
	state: StudySpaceState, id: string,
): Extract<StudySpaceAction, { type: "stackWindow" }> | null {
	if (!id || !state.tiles[id]) return null;
	const home = groupForTile(state, id);
	if (!home) return null;
	const groups = state.columns.flatMap((candidate) => candidate.groups);
	const at = groups.indexOf(home.group);
	const previous = at > 0 ? groups[at - 1] : undefined;
	if (!previous) return null;
	const ontoId = previous.tabIds.includes(previous.activeTabId)
		? previous.activeTabId : previous.tabIds[0];
	return ontoId ? { type: "stackWindow", id, ontoId, edge: "bottom" } : null;
}

/**
 * THE pure ws-* mapping. Every binding name is the registry id; an unmapped
 * id, a missing target or an out-of-range focus index returns `null`.
 */
export function studySpaceActionForWorkspace(action: KeyAction, state: StudySpaceState): StudySpaceAction | null {
	const focused = state.focusedTileId;
	const { column } = focused ? columnForTile(state, focused) : { column: undefined };
	const at = column ? state.columns.indexOf(column) : -1;

	switch (action) {
		case "ws-snap-left":
		case "ws-snap-right": {
			if (!focused || !column) return null;
			// Snap to half: move into a fresh column on the requested side and
			// set both the source and destination columns to half width.
			const direction = action === "ws-snap-left" ? -1 : 1;
			const neighbour = state.columns[at + direction];
			const targetId = direction < 0 ? (neighbour?.id ?? column.id) : column.id;
			return { type: "moveTile", id: focused, toColumnId: targetId, newColumn: true, width: "half" };
		}
		case "ws-maximize":
			return column ? { type: "resizeColumn", columnId: column.id, width: "full" } : null;
		case "ws-restore":
			return column ? { type: "resizeColumn", columnId: column.id, width: "third" } : null;
		case "ws-col-prev":
			return { type: "moveFocusedColumn", direction: -1 };
		case "ws-col-next":
			return { type: "moveFocusedColumn", direction: 1 };
		case "ws-scroll-prev":
		case "ws-scroll-next":
			return null; // the effect scrolls the strip directly (rowPageScroll rule)
		case "ws-focus-1": case "ws-focus-2": case "ws-focus-3":
		case "ws-focus-4": case "ws-focus-5": case "ws-focus-6":
		case "ws-focus-7": case "ws-focus-8": case "ws-focus-9": {
			const index = Number(action.slice("ws-focus-".length)) - 1;
			const target = readingOrderForShortcuts(state)[index];
			return target ? { type: "focus", id: target } : null;
		}
		case "ws-close":
			return focused ? { type: "close", id: focused } : null;
		case "ws-grow-width":
		case "ws-shrink-width":
		case "ws-grow-height":
		case "ws-shrink-height": {
			const isWidth = action === "ws-grow-width" || action === "ws-shrink-width";
			const delta = action === "ws-grow-width" || action === "ws-grow-height" ? 40 : -40;
			if (!column) return null;
			if (isWidth) {
				// Docked columns nudge their exact pixel width. Without one yet,
				// start from the preset's measured fraction on the nominal strip.
				const measured = Math.max(COLUMN_MIN_WIDTH,
					(KEYBOARD_STRIP_WIDTH + 12) * COLUMN_FRACTIONS[column.width] - 12);
				const width = clampColumnWidth((column.pxWidth ?? measured) + delta);
				if (width === null) return null;
				return { type: "setColumnPxWidth", columnId: column.id, width };
			}
			// Docked height adjusts the column's group split. A single group has
			// nothing to split, so the chord is a no-op then.
			if (column.groups.length < 2) return null;
			const split = clamp(column.split + (action === "ws-grow-height" ? 0.05 : -0.05), SPLIT_MIN, SPLIT_MAX);
			return { type: "setSplit", columnId: column.id, split };
		}
		case "ws-reset-size":
			return { type: "resetSizes" };
		case "ws-prev-tab":
		case "ws-next-tab": {
			// Cycle tabs inside the focused tile's group (Chrome-like). With two
			// tabs either direction lands on the other one; with three or more it
			// moves one slot and wraps.
			if (!focused || !column) return null;
			const home = groupForTile(state, focused);
			if (!home || home.group.tabIds.length < 2) return null;
			const tabs = home.group.tabIds;
			const at = tabs.indexOf(focused);
			const step = action === "ws-next-tab" ? 1 : -1;
			const other = tabs[(at + step + tabs.length) % tabs.length]!;
			return other === focused ? null
				: { type: "setActiveTab", groupId: home.group.id, tabId: other };
		}
		case "ws-stack":
			return focused ? stackBelowPreviousAction(state, focused) : null;
		case "ws-split-tab":
			return focused && state.tiles[focused] ? { type: "splitTile", id: focused } : null;
		case "ws-move-up":
			return focused && state.tiles[focused] ? { type: "moveWindow", id: focused, direction: -1 } : null;
		case "ws-move-down":
			return focused && state.tiles[focused] ? { type: "moveWindow", id: focused, direction: 1 } : null;
		case "ws-focus-prev-window":
			return focused && state.tiles[focused] ? { type: "focusStackedWindow", id: focused, direction: -1 } : null;
		case "ws-focus-next-window":
			return focused && state.tiles[focused] ? { type: "focusStackedWindow", id: focused, direction: 1 } : null;
		case "ws-overview":
			return { type: "setOverview", open: !state.overviewOpen };
		case "ws-new-chat":
		case "ws-new-note":
			return null; // async shell flows (SessionStarter / note creation)
		default:
			return null;
	}
}

/** Local import-free copy of reading order, so this module stays leaf-pure. */
function readingOrderForShortcuts(state: StudySpaceState): string[] {
	const out: string[] = [];
	for (const column of state.columns) for (const id of columnTileIds(column)) if (!out.includes(id)) out.push(id);
	return out;
}
