/**
 * 01-T139 — pure keyboard/follow-up mapping for the Workspace study space.
 * No React, no DOM, no IO. The connected shell maps a `ws-*` registry
 * action through `studySpaceActionForWorkspace` and dispatches the single
 * reducer action it returns; the two tile-creation chords return `null`
 * because they run the shell's async creation flows instead.
 */
import { WORKSPACE_SHORTCUTS } from "./shortcut-map.ts";
import {
	COLUMN_FRACTIONS,
	COLUMN_MIN_WIDTH,
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	FILES_DEFAULT_WIDTH,
	clampColumnWidth,
	SPLIT_MAX,
	SPLIT_MIN,
	columnTileIds,
	groupForTile,
	type Column,
	type FloatRect,
	type FloatingTile,
	type Quarter,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "./layout.ts";
import { rowForTile } from "./grid.ts";
import {
	KEYBOARD_ACTIONS,
	actionForBinding,
	bindingForAction,
	eventBinding,
	isTypingSafeWorkspaceBinding,
	type KeyAction,
} from "../keyboard.ts";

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
	| "ws-row-move-up" | "ws-row-move-down"
	| "ws-focus-prev-window" | "ws-focus-next-window" | "ws-new-chat" | "ws-new-note"
	// FIX D — pane scale/position ids (the study-space capture handler owns
	// the actual dispatch; see `isPaneScaleKeyAction` / `paneScaleActionFor`).
	| "ws-scale-up" | "ws-scale-down"
	| "ws-pane-move-left" | "ws-pane-move-right"
	| "ws-pane-move-up" | "ws-pane-move-down";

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
	// `followUpDepth` already walks the WHOLE parent chain (with a cycle guard)
	// and caps at FOLLOW_UP_MAX_DEPTH. Walking it a second time double-counts
	// every ancestor and blocks a legitimate last-level follow-up (and starts an
	// orphan chat in the shell before refusing to open its tile).
	const depth = Math.max(followUpDepth(state, parentId), Number.isFinite(storedDepth) ? storedDepth : 1);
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
		case "ws-toggle-float":
			// Floating was removed (T155). The chord stays live in the study
			// space as the fullscreen VIEW toggle, so it is no longer a dead
			// registry row here; the subject-chat workspace keeps its own
			// float/dock handler on the same event name.
			return fullscreenAction(state);
		case "ws-row-move-up":
		case "ws-row-move-down":
			// Cross-ROW moves are the grid's own gesture. They are separate
			// from ws-move-up/down (within-column moves) and ride
			// Ctrl+Shift+PgUp/PgDn so the v2 capture layer cannot hijack them.
			return { type: "moveFocusedTileRow", direction: action === "ws-row-move-up" ? -1 : 1 };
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
		case "ws-scale-up":
		case "ws-scale-down":
		case "ws-pane-move-left":
		case "ws-pane-move-right":
		case "ws-pane-move-up":
		case "ws-pane-move-down":
			// FIX D — these chords are claimed in the study-space capture
			// listener (handlePaneScaleKeyDown) and dispatch Agent C's
			// cyclePaneScale / movePane actions. The bubble listener must not
			// also map them to a layout action.
			return null;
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

/** Default frame for a float opened from the keyboard (also used by the UI). */
export function centeredFloatRect(view: FloatRect, size: { width: number; height: number }): FloatRect {
	return {
		x: Math.max(0, Math.round((view.width - size.width) / 2)),
		y: Math.max(0, Math.round((view.height - size.height) / 2)),
		width: size.width,
		height: size.height,
	};
}

/* ===========================================================================
 * T158 — shortcut gallery + tiling chords. ADDITIVE SECTION. Everything above
 * this line is the T139/T154 mapping and is left untouched, so lanes BO/BP can
 * merge cleanly. This section is pure: no React, no DOM, no IO at module scope
 * (the localStorage helpers are guarded and injectable).
 *
 * Collision policy: the legacy app registry (src/core/keyboard.ts) keeps its
 * bindings for other surfaces. The study space CLAIMS its own chords in its
 * capture-phase listener before that registry sees them, so e.g. Ctrl+Alt+↓
 * stacks a window here while remaining "restore" everywhere else. Conflict
 * checks are run over this map AND the app registry when a user rebinds.
 * =========================================================================== */

/** Ids owned by the study-space gallery (legacy ids live in `KeyAction`). */
export type StudySpaceShortcutId =
	| "ws-merge-nearest"
	| "ws-move-left" | "ws-move-right" | "ws-move-up" | "ws-move-down" | "ws-unstack-right"
	| "ws-restore-layout" | "ws-cycle-size"
	| "ws-grow-left" | "ws-grow-right" | "ws-grow-up" | "ws-grow-down"
	| "ws-join-left" | "ws-join-right" | "ws-split-out"
	| "ws-stack-above" | "ws-stack-below"
	| "ws-gather" | "ws-spread"
	| "ws-quarter-1" | "ws-quarter-2" | "ws-quarter-3" | "ws-quarter-4"
	| "ws-quarter-left" | "ws-quarter-right" | "ws-quarter-up" | "ws-quarter-down"
	| "ws-width-prev" | "ws-width-next"
	| "ws-fullscreen" | "ws-gallery"
	| "ws-toggle-files" | "ws-reset-files-width";

export type ShortcutId = KeyAction | StudySpaceShortcutId;

export const SHORTCUT_GROUPS = ["Tabs", "Windows", "Tiling", "Workflows", "Files", "Chat & notes"] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/** A tiny box in a 100×100 diagram grid — rendered as a pure CSS box. */
export interface ShortcutDiagramBox { x: number; y: number; w: number; h: number }
export interface ShortcutDiagram { before: ShortcutDiagramBox[]; after: ShortcutDiagramBox[] }

export interface StudySpaceShortcutDef {
	id: ShortcutId;
	binding: string;
	label: string;
	description: string;
	group: ShortcutGroup;
	diagram: ShortcutDiagram;
	/** Id belongs to the global registry; display binding is read from there. */
	legacy?: boolean;
	/** The study-space capture listener claims this chord (never reaches the
	 *  global registry). Legacy rows stay with their existing owner. */
	claim?: boolean;
}

const box = (x: number, y: number, w: number, h: number): ShortcutDiagramBox => ({ x, y, w, h });
const ONE: ShortcutDiagramBox[] = [box(2, 2, 96, 96)];
const TWO_COLS: ShortcutDiagramBox[] = [box(2, 2, 45, 96), box(53, 2, 45, 96)];
const TWO_ROWS: ShortcutDiagramBox[] = [box(2, 2, 96, 45), box(2, 53, 96, 45)];
const QUARTER = (col: 0 | 1, row: 0 | 1): ShortcutDiagramBox[] =>
	[box(col ? 52 : 2, row ? 52 : 2, 46, 46)];

/** The one source of truth for the gallery, the key map, the cheat sheet and
 *  conflict detection. Defaults are all distinct inside this map. */
export const STUDY_SPACE_SHORTCUTS: readonly StudySpaceShortcutDef[] = [
	// --- Tabs ---
	{ id: "ws-merge-nearest", binding: "alt+m", label: "Merge into nearest", description: "Merge the focused window/tab into the nearest one behind it.", group: "Tabs", claim: true, diagram: { before: TWO_COLS, after: [box(2, 2, 96, 96)] } },
	{ id: "ws-prev-tab", binding: "alt+bracketleft", label: "Previous tab", description: "Cycle to the tab on the left.", group: "Tabs", legacy: true, diagram: { before: [box(2, 2, 50, 96), box(52, 2, 46, 96)], after: [box(2, 2, 50, 96), box(52, 2, 46, 96)] } },
	{ id: "ws-next-tab", binding: "alt+bracketright", label: "Next tab", description: "Cycle to the tab on the right.", group: "Tabs", legacy: true, diagram: { before: [box(2, 2, 50, 96), box(52, 2, 46, 96)], after: [box(2, 2, 50, 96), box(52, 2, 46, 96)] } },
	{ id: "ws-join-left", binding: "mod+alt+shift+arrowleft", label: "Join tab left", description: "Move the focused tab into the window on its left.", group: "Tabs", claim: true, diagram: { before: TWO_COLS, after: [box(2, 2, 96, 96)] } },
	{ id: "ws-join-right", binding: "mod+alt+shift+arrowright", label: "Join tab right", description: "Move the focused tab into the window on its right.", group: "Tabs", claim: true, diagram: { before: TWO_COLS, after: [box(2, 2, 96, 96)] } },
	{ id: "ws-split-out", binding: "alt+shift+s", label: "Split tab out", description: "Pull the focused tab into a new column beside its window.", group: "Tabs", claim: true, diagram: { before: ONE, after: TWO_COLS } },
	// --- Windows ---
	{ id: "ws-stack-above", binding: "mod+alt+arrowup", label: "Move up / swap window", description: "Swap with the window above; moves a quartered pane up instead.", group: "Windows", claim: true, diagram: { before: ONE, after: TWO_ROWS } },
	{ id: "ws-stack-below", binding: "mod+alt+arrowdown", label: "Move down / swap window", description: "Swap with the window below; moves a quartered pane down instead.", group: "Windows", claim: true, diagram: { before: ONE, after: TWO_ROWS } },
	{ id: "ws-gather", binding: "mod+alt+g", label: "Gather all tabs", description: "Collect every tab on the strip into the focused window.", group: "Windows", claim: true, diagram: { before: TWO_COLS, after: ONE } },
	{ id: "ws-spread", binding: "mod+alt+shift+g", label: "Spread tabs out", description: "Give every tab of the focused window its own column.", group: "Windows", claim: true, diagram: { before: ONE, after: TWO_COLS } },
	{ id: "ws-fullscreen", binding: "mod+alt+f", label: "Fullscreen window", description: "Fill the Workspace with one window; Esc exits.", group: "Windows", claim: true, diagram: { before: TWO_COLS, after: ONE } },
	{ id: "ws-close", binding: "mod+alt+w", label: "Close window", description: "Close the focused tab.", group: "Windows", legacy: true, diagram: { before: ONE, after: [] } },
	{ id: "ws-unstack-right", binding: "alt+shift+arrowright", label: "Move stacked windows side by side", description: "Turn a vertical stack into side-by-side windows, keeping their tabs.", group: "Windows", claim: true, diagram: { before: TWO_ROWS, after: TWO_COLS } },
	{ id: "ws-cycle-size", binding: "mod+alt+s", label: "Cycle size: current → half → full", description: "Resize the focused window: current size, half, fullscreen, then back.", group: "Windows", claim: true, diagram: { before: ONE, after: [box(2, 2, 96, 96)] } },
	// --- Tiling ---
	{ id: "ws-quarter-1", binding: "mod+alt+1", label: "Top-left quarter", description: "Move the window to the top-left quarter.", group: "Tiling", claim: true, diagram: { before: ONE, after: QUARTER(0, 0) } },
	{ id: "ws-quarter-2", binding: "mod+alt+2", label: "Top-right quarter", description: "Move the window to the top-right quarter.", group: "Tiling", claim: true, diagram: { before: ONE, after: QUARTER(1, 0) } },
	{ id: "ws-quarter-3", binding: "mod+alt+3", label: "Bottom-left quarter", description: "Move the window to the bottom-left quarter.", group: "Tiling", claim: true, diagram: { before: ONE, after: QUARTER(0, 1) } },
	{ id: "ws-quarter-4", binding: "mod+alt+4", label: "Bottom-right quarter", description: "Move the window to the bottom-right quarter.", group: "Tiling", claim: true, diagram: { before: ONE, after: QUARTER(1, 1) } },
	{ id: "ws-restore-layout", binding: "alt+shift+q", label: "Restore layout before quarter", description: "Put the layout back the way it was before quartering.", group: "Tiling", claim: true, diagram: { before: QUARTER(0, 0), after: ONE } },
	{ id: "ws-quarter-left", binding: "mod+alt+arrowleft", label: "Move left / swap window", description: "Swap with the window on the left; moves a quartered pane left instead.", group: "Tiling", claim: true, diagram: { before: QUARTER(1, 0), after: QUARTER(0, 0) } },
	{ id: "ws-quarter-right", binding: "mod+alt+arrowright", label: "Move right / swap window", description: "Swap with the window on the right; moves a quartered pane right instead.", group: "Tiling", claim: true, diagram: { before: QUARTER(0, 0), after: QUARTER(1, 0) } },
	{ id: "ws-quarter-up", binding: "mod+alt+shift+pageup", label: "Quarter up", description: "Move a quartered window up; the up arrow stacks instead.", group: "Tiling", claim: true, diagram: { before: QUARTER(0, 1), after: QUARTER(0, 0) } },
	{ id: "ws-quarter-down", binding: "mod+alt+shift+pagedown", label: "Quarter down", description: "Move a quartered window down; the down arrow stacks instead.", group: "Tiling", claim: true, diagram: { before: QUARTER(0, 0), after: QUARTER(0, 1) } },
	{ id: "ws-width-prev", binding: "mod+alt+bracketleft", label: "Narrower column", description: "Cycle the column width back: full → 2/3 → 1/2 → 1/3.", group: "Tiling", claim: true, diagram: { before: [box(2, 2, 90, 96)], after: [box(2, 2, 55, 96), box(60, 2, 38, 96)] } },
	{ id: "ws-width-next", binding: "mod+alt+bracketright", label: "Wider column", description: "Cycle the column width forward: 1/3 → 1/2 → 2/3 → full.", group: "Tiling", claim: true, diagram: { before: [box(2, 2, 40, 96), box(46, 2, 52, 96)], after: [box(2, 2, 70, 96), box(76, 2, 22, 96)] } },
	{ id: "ws-overview", binding: "mod+alt+o", label: "Overview", description: "Show every window as a zoomed-out card.", group: "Tiling", legacy: true, diagram: { before: TWO_COLS, after: [box(2, 30, 28, 40), box(36, 30, 28, 40), box(70, 30, 28, 40)] } },
	// FIX D — pane scale/position. Registry-owned (legacy) so Settings →
	// Keyboard remains the one rebinding surface; the cards document the
	// cycle and appear once in the cheat sheet via the registry rows.
	{ id: "ws-scale-up", binding: "alt+equal", label: "Larger pane", description: "Step the focused pane: tabbed → 1/4 → 1/2 → full (wraps).", group: "Tiling", legacy: true, diagram: { before: QUARTER(0, 0), after: [box(2, 2, 96, 96)] } },
	{ id: "ws-scale-down", binding: "alt+minus", label: "Smaller pane", description: "Step the focused pane back: full → 1/2 → 1/4 → tabbed (wraps).", group: "Tiling", legacy: true, diagram: { before: [box(2, 2, 96, 96)], after: QUARTER(0, 0) } },
	{ id: "ws-pane-move-left", binding: "alt+arrowleft", label: "Move pane left", description: "Cycle the pane's anchor left (quarter corners / half edges).", group: "Tiling", legacy: true, diagram: { before: QUARTER(1, 0), after: QUARTER(0, 0) } },
	{ id: "ws-pane-move-right", binding: "alt+arrowright", label: "Move pane right", description: "Cycle the pane's anchor right (quarter corners / half edges).", group: "Tiling", legacy: true, diagram: { before: QUARTER(0, 0), after: QUARTER(1, 0) } },
	{ id: "ws-pane-move-up", binding: "alt+arrowup", label: "Move pane up", description: "Cycle the pane's anchor upward (quarter corners / half edges).", group: "Tiling", legacy: true, diagram: { before: QUARTER(0, 1), after: QUARTER(0, 0) } },
	{ id: "ws-pane-move-down", binding: "alt+arrowdown", label: "Move pane down", description: "Cycle the pane's anchor downward (quarter corners / half edges).", group: "Tiling", legacy: true, diagram: { before: QUARTER(0, 0), after: QUARTER(0, 1) } },
	// --- Workflows ---
	{ id: "ws-gallery", binding: "mod+/", label: "Shortcut gallery", description: "Open this searchable gallery of all shortcuts.", group: "Workflows", claim: true, diagram: { before: ONE, after: [box(8, 8, 84, 84)] } },
	{ id: "ws-move-up", binding: "mod+shift+arrowup", label: "Grow pane upward", description: "Grow the focused pane one step toward the top (quarter → half → full).", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	{ id: "ws-move-down", binding: "mod+shift+arrowdown", label: "Grow pane downward", description: "Grow the focused pane one step toward the bottom (quarter → half → full).", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	{ id: "ws-row-move-up", binding: "mod+shift+pageup", label: "Move window to previous row", description: "Move the focused window into the row above.", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	{ id: "ws-row-move-down", binding: "mod+shift+pagedown", label: "Move window to next row", description: "Move the focused window into the row below.", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	// FIX D — bare Alt+Arrow belongs to pane positioning. Alt+Shift+Arrow
	// keeps the older stacked-window focus gesture reachable and documented.
	{ id: "ws-focus-prev-window", binding: "alt+shift+arrowup", label: "Focus window above", description: "Focus the stacked window above.", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	{ id: "ws-focus-next-window", binding: "alt+shift+arrowdown", label: "Focus window below", description: "Focus the stacked window below.", group: "Workflows", legacy: true, diagram: { before: TWO_ROWS, after: TWO_ROWS } },
	// --- Files ---
	{ id: "ws-toggle-files", binding: "mod+alt+shift+e", label: "Toggle Files panel", description: "Hide or reveal the files rail.", group: "Files", claim: true, diagram: { before: [box(2, 2, 25, 96), box(31, 2, 67, 96)], after: ONE } },
	{ id: "ws-reset-files-width", binding: "mod+alt+shift+0", label: "Reset Files width", description: "Restore the default files-rail width.", group: "Files", claim: true, diagram: { before: [box(2, 2, 38, 96), box(44, 2, 54, 96)], after: [box(2, 2, 30, 96), box(36, 2, 62, 96)] } },
	// --- Chat & notes ---
	{ id: "ws-new-chat", binding: "mod+alt+n", label: "New chat tile", description: "Open a new chat beside the focused window.", group: "Chat & notes", legacy: true, diagram: { before: ONE, after: TWO_COLS } },
	{ id: "ws-new-note", binding: "mod+shift+n", label: "New note tile", description: "Open a blank note in the Workspace.", group: "Chat & notes", legacy: true, diagram: { before: ONE, after: TWO_COLS } },
];

/** Printed-character aliases accepted for rebinding/input events. */
function normalizeShortcutBinding(binding: string): string {
	const canonical = binding.replace(/(^|\+)([[\]])/g, (_w, sep: string, key: string) =>
		`${sep}${key === "[" ? "bracketleft" : "bracketright"}`);
	return canonical === "mod+slash" ? "mod+/" : canonical;
}

/** Persisted overrides ({actionId: binding}) under `lh.studyspace.keys`. */
export type StudySpaceShortcutOverrides = Partial<Record<ShortcutId, string>>;
export const STUDY_SPACE_KEYS_STORAGE = "lh.studyspace.keys";
export const STUDY_SPACE_KEYS_CHANGED_EVENT = "lh:studyspace-keys-changed";

type KeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function shortcutStorage(storage?: KeyStorage | null): KeyStorage | null {
	if (storage) return storage;
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage as unknown as KeyStorage;
	} catch {
		return null;
	}
}

export function loadShortcutOverrides(storage?: KeyStorage | null): StudySpaceShortcutOverrides {
	const source = shortcutStorage(storage);
	if (!source) return {};
	try {
		const raw = source.getItem(STUDY_SPACE_KEYS_STORAGE);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		// A hand-edited/corrupt store must never break the global key handler:
		// keep only known ids with string bindings (the one shape we can honour).
		const clean: StudySpaceShortcutOverrides = {};
		for (const [id, binding] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof binding !== "string" || !binding.trim()) continue;
			if (!STUDY_SPACE_SHORTCUTS.some((def) => def.id === id)) continue;
			clean[id as ShortcutId] = normalizeShortcutBinding(binding);
		}
		return clean;
	} catch {
		return {};
	}
}

export function saveShortcutOverrides(overrides: StudySpaceShortcutOverrides, storage?: KeyStorage | null): void {
	const target = shortcutStorage(storage);
	if (!target) return;
	try {
		if (Object.keys(overrides).length) target.setItem(STUDY_SPACE_KEYS_STORAGE, JSON.stringify(overrides));
		else target.removeItem(STUDY_SPACE_KEYS_STORAGE);
	} catch {
		/* storage unavailable = defaults keep working */
	}
	if (!storage && typeof window !== "undefined") {
		window.dispatchEvent?.(new window.Event(STUDY_SPACE_KEYS_CHANGED_EVENT));
	}
}

export function resetShortcutOverrides(storage?: KeyStorage | null): void {
	saveShortcutOverrides({}, storage);
}

/** Effective binding for one gallery card (override-aware, legacy rows read
 *  the app registry so the cheat sheet and gallery never drift). */
export function bindingForShortcut(id: ShortcutId, overrides: StudySpaceShortcutOverrides = loadShortcutOverrides()): string {
	const def = STUDY_SPACE_SHORTCUTS.find((candidate) => candidate.id === id);
	if (!def) return "";
	if (def.legacy) return bindingForAction(id as KeyAction) || def.binding;
	const override = overrides[id];
	return typeof override === "string" && override.trim() ? override : def.binding;
}

/** Which card a normalized combo fires. */
export function studySpaceShortcutForBinding(binding: string, overrides: StudySpaceShortcutOverrides = loadShortcutOverrides()): ShortcutId | undefined {
	const normalized = normalizeShortcutBinding(binding);
	for (const def of STUDY_SPACE_SHORTCUTS) {
		if (normalizeShortcutBinding(bindingForShortcut(def.id, overrides)) === normalized) return def.id;
	}
	return undefined;
}

/**
 * The shell consults the canonical chord map BEFORE the override-aware gallery
 * map. That is only safe while the two agree: once a card is rebound, its old
 * chord must be released and its new chord must belong to the gallery. This
 * pure guard prevents the static map from shadowing either side of a rebind.
 */
export function canonicalShortcutActive(
	binding: string,
	overrides: StudySpaceShortcutOverrides = loadShortcutOverrides(),
): boolean {
	const canonical = WORKSPACE_SHORTCUTS.find((def) => def.binding === binding);
	if (!canonical) return false;
	const own = overrides[canonical.id as ShortcutId];
	if (typeof own === "string" && normalizeShortcutBinding(own) !== binding) return false;
	const movedHere = Object.entries(overrides).some(([id, value]) =>
		id !== canonical.id && typeof value === "string" && normalizeShortcutBinding(value) === binding);
	return !movedHere;
}

/** Other gallery cards using a combo — used by "Change" to warn before saving. */
export function shortcutConflicts(
	binding: string, ignore?: ShortcutId, overrides: StudySpaceShortcutOverrides = loadShortcutOverrides(),
): ShortcutId[] {
	const normalized = normalizeShortcutBinding(binding);
	return STUDY_SPACE_SHORTCUTS
		.filter((def) => def.id !== ignore && normalizeShortcutBinding(bindingForShortcut(def.id, overrides)) === normalized)
		.map((def) => def.id);
}

/** Other APP-REGISTRY actions using a combo (legacy rows exempt themselves). */
export function appShortcutConflicts(binding: string, ignore?: ShortcutId): KeyAction[] {
	const normalized = normalizeShortcutBinding(binding);
	return KEYBOARD_ACTIONS
		.filter((def) => !def.displayOnly && def.id !== ignore
			&& normalizeShortcutBinding(bindingForAction(def.id)) === normalized)
		.map((def) => def.id);
}

/* ---- FIX D — pane scale/position keys (pure contract for the shell) ---- */

export const PANE_SCALE_KEY_ACTION_IDS = [
	"ws-scale-up", "ws-scale-down",
	"ws-pane-move-left", "ws-pane-move-right", "ws-pane-move-up", "ws-pane-move-down",
] as const;
export type PaneScaleKeyAction = (typeof PANE_SCALE_KEY_ACTION_IDS)[number];
export type PaneMoveDirection = "left" | "right" | "up" | "down";

/** The action shapes Agent C's layout reducer accepts. Kept here so the shell
 *  patch has one import and the names stay pinned by a pure test. */
export type PaneScaleAction =
	| { type: "cyclePaneScale"; delta: -1 | 1 }
	| { type: "movePane"; direction: PaneMoveDirection };

export function isPaneScaleKeyAction(id: ShortcutId): id is PaneScaleKeyAction {
	return (PANE_SCALE_KEY_ACTION_IDS as readonly ShortcutId[]).includes(id);
}

/** +1 = larger (tabbed → quarter → half → full), -1 = smaller (wraps). */
export function paneScaleDeltaForAction(id: PaneScaleKeyAction): -1 | 1 {
	return id === "ws-scale-up" ? 1 : -1;
}

/** Anchor cycle direction; tabbed/full are a no-op inside the reducer. */
export function paneMoveDirectionForAction(id: PaneScaleKeyAction): PaneMoveDirection {
	return id.slice("ws-pane-move-".length) as PaneMoveDirection;
}

/** One action factory for the capture handler and a gallery card click. */
export function paneKeyActionFor(id: ShortcutId): PaneScaleAction | null {
	if (!isPaneScaleKeyAction(id)) return null;
	return id.startsWith("ws-scale-")
		? { type: "cyclePaneScale", delta: paneScaleDeltaForAction(id) }
		: { type: "movePane", direction: paneMoveDirectionForAction(id) };
}

/**
 * The pure resolution behind `handlePaneScaleKeyDown`: registry/override aware
 * and typing-guard aware. The shell only has to claim the resulting event and
 * dispatch the action; this module owns the chord→action decision so a card
 * click, a chord and a test cannot disagree.
 */
export function paneScaleActionForEvent(
	event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
	typing = false,
): PaneScaleAction | null {
	const binding = eventBinding(event as KeyboardEvent);
	const action = actionForBinding(binding);
	if (!action || !isPaneScaleKeyAction(action)) return null;
	if (typing && !isTypingSafeWorkspaceBinding(binding, action)) return null;
	return paneKeyActionFor(action);
}

/* ---- FIX SHORTCUTS — context-dependent move / resize ---- */

/** Ctrl+Alt+Arrow: move a quartered/half pane; otherwise move the tab/window. */
export function contextMoveAction(
	state: StudySpaceState,
	event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): StudySpaceAction | null {
	if (!event.altKey || !(event.ctrlKey || event.metaKey) || event.shiftKey) return null;
	const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
	const axis = key === "arrowleft" ? -1 : key === "arrowright" ? 1
		: key === "arrowup" ? -1 : key === "arrowdown" ? 1 : 0;
	if (axis === 0) return null;
	const id = state.focusedTileId;
	if (!id || !state.tiles[id]) return null;
	const scale = state.pane?.tileId === id ? state.pane.scale : "tabbed";
	if (scale === "quarter" || scale === "half") return { type: "movePane", direction: axis as -1 | 1 };
	if (key === "arrowleft" || key === "arrowright") {
		// A pure swap: merge-into-tab has its own single shortcut (Alt+M).
		return { type: "swapWithNeighbour", id, direction: axis as -1 | 1 };
	}
	return { type: "moveWindow", id, direction: axis as -1 | 1 };
}

/** Ctrl+Shift+Arrow: grow the focused pane one scale step (quarter → half → full). */
export function resizePaneActionForEvent(
	event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): StudySpaceAction | null {
	if (!event.shiftKey || !(event.ctrlKey || event.metaKey) || event.altKey) return null;
	const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
	const direction = key === "arrowleft" ? "left" : key === "arrowright" ? "right"
		: key === "arrowup" ? "up" : key === "arrowdown" ? "down" : null;
	return direction ? { type: "resizePane", direction } : null;
}

/* ---- FIX D — cheat-sheet merge: one chord, one row, correct label ---- */

export interface CheatSheetRow {
	id: ShortcutId;
	label: string;
	binding: string;
	source: "registry" | "gallery";
}

/**
 * Workspace rows for the cheat sheet, de-duplicated by EFFECTIVE binding.
 * A gallery card with `claim` owns its chord and replaces the registry row so
 * the label matches what the chord actually does in the study space; every
 * other registry row keeps its own label. Both sides are override-aware.
 */
export function cheatSheetWorkspaceRows(
	galleryOverrides: StudySpaceShortcutOverrides = loadShortcutOverrides(),
): CheatSheetRow[] {
	const rows: CheatSheetRow[] = [];
	const indexByBinding = new Map<string, number>();
	// FIX SHORTCUTS — the canonical map is display authority: the helper shows
	// exactly the bindings the shell actually resolves, with one row per chord.
	const canonicalLabels: Record<string, string> = {
		"ws-merge-nearest": "Merge into nearest",
		"ws-split-out": "Split tab out",
		"ws-prev-tab": "Previous tab",
		"ws-next-tab": "Next tab",
		"ws-move-left": "Move left / swap window",
		"ws-move-right": "Move right / swap window",
		"ws-move-up": "Move up",
		"ws-move-down": "Move down",
		"ws-unstack-right": "Move stacked windows side by side",
		"ws-restore-layout": "Restore layout before quarter",
		"ws-cycle-size": "Cycle size: current → half → full",
		"ws-quarter-1": "Top-left quarter",
		"ws-quarter-2": "Top-right quarter",
		"ws-quarter-3": "Bottom-left quarter",
		"ws-quarter-4": "Bottom-right quarter",
		"ws-grow-left": "Grow toward left",
		"ws-grow-right": "Grow toward right",
		"ws-grow-up": "Grow upward",
		"ws-grow-down": "Grow downward",
		"ws-fullscreen": "Fullscreen",
		"ws-overview": "Overview",
		"ws-new-chat": "New chat tile",
		"ws-new-note": "New note tile",
		"ws-close": "Close focused tile",
	};
	for (const def of WORKSPACE_SHORTCUTS) {
		indexByBinding.set(def.binding, rows.length);
		rows.push({ id: def.id as ShortcutId, label: canonicalLabels[def.id] ?? def.id, binding: def.binding, source: "gallery" });
	}
	for (const def of KEYBOARD_ACTIONS) {
		if (def.scope !== "workspace" || def.displayOnly) continue;
		const binding = bindingForAction(def.id);
		if (!binding || indexByBinding.has(binding)) continue;
		indexByBinding.set(binding, rows.length);
		rows.push({ id: def.id, label: def.label, binding, source: "registry" });
	}
	for (const def of STUDY_SPACE_SHORTCUTS) {
		if (def.legacy) continue; // the canonical/registry row already renders this id
		const binding = bindingForShortcut(def.id, galleryOverrides);
		if (!binding || indexByBinding.has(binding)) continue;
		indexByBinding.set(binding, rows.length);
		rows.push({ id: def.id, label: def.label, binding, source: "gallery" });
	}
	return rows;
}

/** Row whose strip a paging chord should scroll — never hard-coded row 0. */
export function pagingRowForShortcut(state: StudySpaceState): string {
	return rowForTile(state, state.focusedTileId ?? "");
}

export function isStudySpaceShortcutId(id: ShortcutId): id is StudySpaceShortcutId {
	return STUDY_SPACE_SHORTCUTS.some((def) => def.id === id && !def.legacy);
}

export function shouldClaimStudySpaceShortcut(id: ShortcutId, state: StudySpaceState): boolean {
	const def = STUDY_SPACE_SHORTCUTS.find((candidate) => candidate.id === id);
	if (!def?.claim) return false;
	// Left/right only mean "quarter move" while a window is actually quartered;
	// otherwise they stay with the legacy snap handlers.
	if (id === "ws-quarter-left" || id === "ws-quarter-right") {
		return Boolean(state.focusedTileId && state.quarter?.tileId === state.focusedTileId);
	}
	return true;
}

/* ---- Pure action factories: shortcuts.ts → reducer ---- */

/**
 * FIX SHORTCUTS — merge the focused tile into the nearest tile that is not in
 * its own group. Adjacent columns win (a real tab dock); otherwise the nearest
 * other group in the same column is used. Never merges into itself.
 */
export function mergeNearestAction(state: StudySpaceState): StudySpaceAction | null {
	const id = state.focusedTileId;
	if (!id || !state.tiles[id]) return null;
	const home = groupForTile(state, id);
	if (!home) return null;
	const order = readingOrderForShortcuts(state).filter((candidate) => candidate !== id);
	if (order.length === 0) return null;
	const targetId = order.find((candidate) => groupForTile(state, candidate)?.group.id !== home.group.id);
	if (!targetId) return null;
	const target = groupForTile(state, targetId)!;
	const ci = state.columns.indexOf(home.column);
	const ti = state.columns.indexOf(target.column);
	if (ti !== ci) return { type: "joinNeighbour", id, direction: ti < ci ? -1 : 1 };
	return { type: "joinTab", id, ontoId: targetId };
}

export function joinNeighbourAction(state: StudySpaceState, direction: -1 | 1): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id]
		? { type: "joinNeighbour", id, direction } : null;
}

export function splitOutAction(state: StudySpaceState): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "splitOut", id } : null;
}

export function stackFocusedAction(state: StudySpaceState, edge: "top" | "bottom"): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "stackFocused", id, edge } : null;
}

export function gatherAction(state: StudySpaceState): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "gatherStrip", id } : null;
}

export function spreadAction(state: StudySpaceState): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "spreadWindow", id } : null;
}

export function quarterAction(state: StudySpaceState, quadrant: Quarter): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "setQuarter", id, quadrant } : null;
}

export function quarterMoveAction(state: StudySpaceState, direction: -1 | 1 | "up" | "down"): StudySpaceAction | null {
	const id = state.focusedTileId;
	if (!id || !state.tiles[id] || state.floating?.[id]) return null;
	const quadrant = state.quarter?.tileId === id ? state.quarter.quadrant : "tl";
	// Quadrant ids are row-first ("tl", "tr", "bl", "br").
	const row = quadrant[0] === "t" ? "t" : "b";
	const side = quadrant[1] === "l" ? "l" : "r";
	const nextSide = direction === -1 ? "l" : direction === 1 ? "r" : side;
	const nextRow = direction === "up" ? "t" : direction === "down" ? "b" : row;
	return { type: "setQuarter", id, quadrant: `${nextRow}${nextSide}` as Quarter };
}

export function widthStepAction(state: StudySpaceState, direction: -1 | 1): StudySpaceAction | null {
	const id = state.focusedTileId;
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "stepColumnWidth", id, direction } : null;
}

export function fullscreenAction(state: StudySpaceState): StudySpaceAction | null {
	if (state.fullscreenTileId) return { type: "setFullscreen", id: null };
	const id = state.focusedTileId;
	// Only a docked window can fill the strip: the fullscreen VIEW has no float
	// frame to resize, so a floating tile would stay a small floating tile with
	// the chrome hidden (review 4). The ⋯ item is hidden for the same reason.
	return id && state.tiles[id] && !state.floating?.[id] ? { type: "setFullscreen", id } : null;
}

/** The single resolution used by the gallery, the capture listener and tests. */
export function studySpaceShortcutAction(
	id: ShortcutId, state: StudySpaceState,
): StudySpaceAction | null {
	// ONE resolution for the chord listener AND a gallery card click: a
	// contextually claimed action (left/right quarter move) is a no-op in both
	// paths while its chord still belongs to the legacy snap handler.
	const def = STUDY_SPACE_SHORTCUTS.find((candidate) => candidate.id === id);
	if (def?.claim && !shouldClaimStudySpaceShortcut(id, state)) return null;
	switch (id) {
		case "ws-merge-nearest": return mergeNearestAction(state);
		case "ws-join-left": return joinNeighbourAction(state, -1);
		case "ws-join-right": return joinNeighbourAction(state, 1);
		case "ws-split-out": return splitOutAction(state);
		// Ctrl+Alt+↑/↓ stack normally, but once the focused window is in a
		// quarter they move it to the adjacent vertical quarter instead.
		case "ws-stack-above":
			return state.quarter?.tileId === state.focusedTileId
				? quarterMoveAction(state, "up") : stackFocusedAction(state, "top");
		case "ws-stack-below":
			return state.quarter?.tileId === state.focusedTileId
				? quarterMoveAction(state, "down") : stackFocusedAction(state, "bottom");
		case "ws-gather": return gatherAction(state);
		case "ws-spread": return spreadAction(state);
		case "ws-quarter-1": return quarterAction(state, "tl");
		case "ws-quarter-2": return quarterAction(state, "tr");
		case "ws-quarter-3": return quarterAction(state, "bl");
		case "ws-quarter-4": return quarterAction(state, "br");
		case "ws-quarter-left": return quarterMoveAction(state, -1);
		case "ws-quarter-right": return quarterMoveAction(state, 1);
		case "ws-quarter-up": return quarterMoveAction(state, "up");
		case "ws-quarter-down": return quarterMoveAction(state, "down");
		case "ws-width-prev": return widthStepAction(state, -1);
		case "ws-width-next": return widthStepAction(state, 1);
		case "ws-fullscreen": return fullscreenAction(state);
		// These two cards advertise the canonical chords (mod+Alt+S /
		// Alt+Shift+Q) but had no reducer resolution of their own, so clicking
		// the card did nothing. Resolve the SAME action the chord dispatches.
		case "ws-cycle-size": {
			const id = state.focusedTileId;
			return id && state.tiles[id] ? { type: "cycleWindowSize", id } : null;
		}
		case "ws-restore-layout": return state.quarterSnapshot ? { type: "restoreQuarter" } : null;
		case "ws-toggle-files": return { type: "toggleFilesCollapsed" };
		case "ws-reset-files-width": return { type: "setFilesWidth", width: FILES_DEFAULT_WIDTH };
		case "ws-gallery": return null; // UI overlay, not a reducer action
		default: return studySpaceActionForWorkspace(id as KeyAction, state);
	}
}
