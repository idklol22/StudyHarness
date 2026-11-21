/**
 * Snap-style workspace layout: pure types, geometry, mutation-free transforms
 * and defensive localStorage (de)serialisation. Browser-safe — no React, DOM
 * or node imports (the only sibling this reaches for is the equally pure
 * side-thread-windows record, for migrating old follow-up frames).
 *
 * `ChatRecord.sideChats`, the panel store and the tiles payload stay the source
 * of truth for WHAT can be shown. This record is only view state: which of
 * those windows are docked in which columns, which float, which is focused and
 * which are collapsed. Anything unrecognised is dropped on read, so a stale
 * layout from another chat or version is harmless.
 */

import { parseSideWindowState } from "./side-thread-windows.ts";

export type WorkspaceKind = "chat" | "reader" | "followup";
export type SnapEdge = "left" | "right" | "top" | "bottom";

export interface WorkspaceWindow { id: string; kind: WorkspaceKind; refId: string; title: string }
export interface WorkspaceColumn { id: string; width: number; windows: string[] } // px, top→bottom
export interface Frame { x: number; y: number; width: number; height: number }
export interface WorkspaceLayout {
	columns: WorkspaceColumn[];          // left→right
	floating: Record<string, Frame>;     // keyed by window id
	focusedId: string | null;
	collapsed: Record<string, boolean>;
}

export const MIN_COLUMN_WIDTH = 280;
export const SNAP_MARGIN = 48;
export const DEFAULT_COLUMN_WIDTH = 480;
export const WORKSPACE_STORAGE_PREFIX = "lh:workspace:";

/** localStorage keys are namespaced per chat: `<prefix><chatId>`. */
export function workspaceStorageKey(chatId: string): string {
	return `${WORKSPACE_STORAGE_PREFIX}${chatId}`;
}

/** Rectangles arrive either from layout math (`{left,top,…}`) or from a DOM
 *  frame (`{x,y,…}`). Both are accepted so callers never have to reshape. */
export interface RectLike { left: number; top: number; width: number; height: number }
export type WorkspaceRect = RectLike | Frame;
export type WorkspacePoint = { x: number; y: number } | { clientX: number; clientY: number };

export interface PreviewRect { left: number; top: number; width: number; height: number }

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function origin(rect: WorkspaceRect): RectLike {
	return {
		left: "left" in rect ? rect.left : rect.x,
		top: "top" in rect ? rect.top : rect.y,
		width: Math.max(0, Number.isFinite(rect.width) ? rect.width : 0),
		height: Math.max(0, Number.isFinite(rect.height) ? rect.height : 0),
	};
}

function point(at: WorkspacePoint): { x: number; y: number } {
	return "x" in at ? { x: at.x, y: at.y } : { x: at.clientX, y: at.clientY };
}

function finite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function parseFrame(raw: unknown): Frame | null {
	if (!isRecord(raw)) return null;
	const { x, y, width, height } = raw;
	if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return null;
	if (width <= 0 || height <= 0) return null;
	return { x, y, width, height };
}

// Window ids carry a kind prefix and a durable/thread/material id. The suffix
// permits the colons produced by panel-store's `itemKey` (`pdf:<materialId>`).
const WINDOW_ID_RE = /^(chat|reader|followup):[A-Za-z0-9_.:-]{1,160}$/;
const COLUMN_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

function validWindowId(id: string, allowed: Set<string> | null): boolean {
	return WINDOW_ID_RE.test(id) && (!allowed || allowed.has(id));
}

function uniqueColumnId(columns: readonly WorkspaceColumn[], base: string): string {
	let id = base;
	let suffix = 2;
	while (columns.some((column) => column.id === id)) id = `${base}-${suffix++}`;
	return id;
}

function slug(id: string): string {
	return `col-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function copyColumns(columns: readonly WorkspaceColumn[]): WorkspaceColumn[] {
	return columns.map((column) => ({ ...column, windows: [...column.windows] }));
}

export function emptyWorkspaceLayout(): WorkspaceLayout {
	return { columns: [], floating: {}, focusedId: null, collapsed: {} };
}

/** Nearest edge within `margin`; center and outside the rect mean no snap.
 *  Ties are resolved left → right → top → bottom by the strict `<` test. */
export function snapEdge(pointer: WorkspacePoint, rect: WorkspaceRect, margin: number = SNAP_MARGIN): SnapEdge | null {
	const at = point(pointer);
	const area = origin(rect);
	const right = area.left + area.width;
	const bottom = area.top + area.height;
	if (at.x < area.left || at.x > right || at.y < area.top || at.y > bottom) return null;
	const distances: Record<SnapEdge, number> = {
		left: at.x - area.left,
		right: right - at.x,
		top: at.y - area.top,
		bottom: bottom - at.y,
	};
	let best: SnapEdge | null = null;
	let bestDistance = Infinity;
	for (const edge of ["left", "right", "top", "bottom"] as const) {
		const distance = distances[edge];
		if (distance <= margin && distance < bestDistance) {
			best = edge;
			bestDistance = distance;
		}
	}
	return best;
}

/** The translucent drop target. Left/right take 40% of the whole board;
 *  top/bottom take 40% of the hovered column (or the board when none given). */
export function previewRect(edge: SnapEdge, area: WorkspaceRect, columnRect?: WorkspaceRect | null): PreviewRect {
	const board = origin(area);
	const target = columnRect ? origin(columnRect) : board;
	if (edge === "left") return { left: board.left, top: board.top, width: board.width * 0.4, height: board.height };
	if (edge === "right") return { left: board.left + board.width * 0.6, top: board.top, width: board.width * 0.4, height: board.height };
	if (edge === "top") return { left: target.left, top: target.top, width: target.width, height: target.height * 0.4 };
	return { left: target.left, top: target.top + target.height * 0.6, width: target.width, height: target.height * 0.4 };
}

/** Which column is under an x coordinate. A boundary belongs to the column on
 *  its right; points past the row clamp to the last column. */
export function columnAtPoint(columns: readonly WorkspaceColumn[], x: number, areaLeft: number): string | null {
	if (!columns.length) return null;
	if (x < areaLeft) return columns[0]!.id;
	let cursor = areaLeft;
	for (const column of columns) {
		const next = cursor + Math.max(0, column.width);
		if (x >= cursor && x < next) return column.id;
		cursor = next;
	}
	return columns[columns.length - 1]!.id;
}

/** Dock a window. Left/right add a column; top/bottom insert at the edge of
 *  the target column (first/last when no target is supplied). Re-docking an
 *  already docked id moves it instead of duplicating it. */
export function dockWindow(
	layout: WorkspaceLayout,
	id: string,
	edge: SnapEdge,
	width: number = DEFAULT_COLUMN_WIDTH,
	columnId?: string | null,
): WorkspaceLayout {
	const hostId = columnId ?? null;
	const target = hostId ? layout.columns.find((column) => column.id === hostId) : undefined;
	let columns = copyColumns(layout.columns)
		.map((column) => ({ ...column, windows: column.windows.filter((window) => window !== id) }))
		.filter((column) => column.windows.length > 0);
	const floating = { ...layout.floating };
	delete floating[id];
	const fresh: WorkspaceColumn = {
		id: uniqueColumnId(columns, slug(id)),
		width: Math.max(MIN_COLUMN_WIDTH, finite(width) ? width : DEFAULT_COLUMN_WIDTH),
		windows: [id],
	};
	if (edge === "left") columns.unshift(fresh);
	else if (edge === "right") columns.push(fresh);
	else {
		const host = target && columns.find((column) => column.id === target.id)
			? target.id
			: edge === "top" ? columns[0]?.id : columns[columns.length - 1]?.id;
		if (!host) columns.push(fresh);
		else columns = columns.map((column) => column.id === host
			? { ...column, windows: edge === "top" ? [id, ...column.windows] : [...column.windows, id] }
			: column);
	}
	return { ...layout, columns, floating, focusedId: id, collapsed: { ...layout.collapsed, [id]: false } };
}

/** Pull a window out of the columns into a fixed frame. Empty columns go away. */
export function undockWindow(layout: WorkspaceLayout, id: string, frame: Frame): WorkspaceLayout {
	const parsed = parseFrame(frame);
	const columns = copyColumns(layout.columns)
		.map((column) => ({ ...column, windows: column.windows.filter((window) => window !== id) }))
		.filter((column) => column.windows.length > 0);
	return {
		...layout,
		columns,
		floating: { ...layout.floating, [id]: parsed ?? { x: 0, y: 0, width: DEFAULT_COLUMN_WIDTH, height: 320 } },
	};
}

/** Transfer pixels between the two columns a divider touches. The pair's sum
 *  is preserved and neither neighbour drops below MIN_COLUMN_WIDTH. */
export function resizeColumns(columns: readonly WorkspaceColumn[], dividerIndex: number, dx: number): WorkspaceColumn[] {
	const next = copyColumns(columns);
	if (dividerIndex < 0 || dividerIndex >= next.length - 1 || !finite(dx)) return next;
	const left = next[dividerIndex]!;
	const right = next[dividerIndex + 1]!;
	const pair = left.width + right.width;
	if (pair < MIN_COLUMN_WIDTH * 2) return next;
	const wanted = left.width + dx;
	left.width = Math.max(MIN_COLUMN_WIDTH, Math.min(pair - MIN_COLUMN_WIDTH, wanted));
	right.width = pair - left.width;
	return next;
}

/** Reorder within a column or drop into another one; empty columns are pruned. */
export function moveWindow(columns: readonly WorkspaceColumn[], id: string, toColumnId: string, toIndex: number): WorkspaceColumn[] {
	const next = copyColumns(columns);
	if (!next.some((column) => column.id === toColumnId)) return next;
	for (const column of next) column.windows = column.windows.filter((window) => window !== id);
	const target = next.find((column) => column.id === toColumnId)!;
	const index = Math.max(0, Math.min(target.windows.length, Number.isFinite(toIndex) ? toIndex : 0));
	target.windows.splice(index, 0, id);
	return next.filter((column) => column.windows.length > 0);
}

/** T28 seam: put `childId` in a fresh column immediately right of the one
 *  holding `parentId`, with the child at its top. The parent is never moved. */
export function dockBesideWindow(layout: WorkspaceLayout, childId: string, parentId: string): WorkspaceLayout {
	const parent = layout.columns.find((column) => column.windows.includes(parentId));
	let next: WorkspaceLayout = layout;
	if (!parent) return dockWindow(layout, childId, "right");
	const parentColumnId = parent.id;
	next = {
		...layout,
		columns: copyColumns(layout.columns).map((column) => ({ ...column, windows: column.windows.filter((window) => window !== childId) })),
		floating: Object.fromEntries(Object.entries(layout.floating).filter(([id]) => id !== childId)),
	};
	const target = next.columns.find((column) => column.id === parentColumnId);
	if (!target) return dockWindow(layout, childId, "right");
	const child: WorkspaceColumn = {
		id: uniqueColumnId(next.columns, slug(childId)),
		width: DEFAULT_COLUMN_WIDTH,
		windows: [childId],
	};
	next.columns.splice(next.columns.indexOf(target) + 1, 0, child);
	return { ...next, columns: next.columns.filter((column) => column.windows.length > 0), focusedId: childId, collapsed: { ...next.collapsed, [childId]: false } };
}

/** Every window id in the layout: docked ones first (columns left→right,
 *  each top→bottom), then floating ones. Deliberately not deduplicated — the
 *  duplicate check below is the invariant over both slots. */
export function layoutWindowIds(layout: WorkspaceLayout): string[] {
	return [
		...layout.columns.flatMap((column) => column.windows),
		...Object.keys(layout.floating),
	];
}

/** True when a window occupies more than one slot (a column twice, or both a
 *  column and `floating`). A well-formed layout never trips this; it is the
 *  cheap load-repair guard used by `parseWorkspaceLayout` and the randomized
 *  invariant tests. */
export function hasDuplicateWindows(layout: WorkspaceLayout): boolean {
	const ids = layoutWindowIds(layout);
	return new Set(ids).size !== ids.length;
}

/** Atomic nested follow-up open. Strip the child from EVERY column and from
 *  `floating` first, then delegate placement to `dockBesideWindow`: a fresh
 *  column immediately right of the parent's column (or right of the row when
 *  the parent is floating). The parent is never closed, moved or duplicated. */
export function openNestedFollowup(layout: WorkspaceLayout, childId: string, parentId: string): WorkspaceLayout {
	const cleaned: WorkspaceLayout = {
		...layout,
		columns: copyColumns(layout.columns).map((column) => ({ ...column, windows: column.windows.filter((window) => window !== childId) })),
		floating: Object.fromEntries(Object.entries(layout.floating).filter(([id]) => id !== childId)),
	};
	return dockBesideWindow(cleaned, childId, parentId);
}

/** Read a stored layout from a string or an already-parsed value. Junk ids,
 *  bad frames, non-positive widths and dangling focus/collapse entries are
 *  dropped; a partial record still yields a valid (empty-ish) layout. A
 *  result that still violates the duplicate-window invariant is rejected. */
export function parseWorkspaceLayout(raw: unknown, knownIds?: readonly string[]): WorkspaceLayout | null {
	let value = raw;
	if (typeof value === "string") {
		try { value = JSON.parse(value); } catch { return null; }
	}
	if (!isRecord(value)) return null;
	const allowed = knownIds ? new Set(knownIds) : null;
	const columns: WorkspaceColumn[] = [];
	const seenWindows = new Set<string>();
	const seenColumns = new Set<string>();
	if (Array.isArray(value.columns)) {
		for (const rawColumn of value.columns) {
			if (!isRecord(rawColumn) || typeof rawColumn.id !== "string" || !COLUMN_ID_RE.test(rawColumn.id) || seenColumns.has(rawColumn.id)) continue;
			const width = finite(rawColumn.width) && rawColumn.width >= MIN_COLUMN_WIDTH ? rawColumn.width : MIN_COLUMN_WIDTH;
			const windows: string[] = [];
			if (Array.isArray(rawColumn.windows)) {
				for (const id of rawColumn.windows) {
					if (typeof id !== "string" || !validWindowId(id, allowed) || seenWindows.has(id)) continue;
					seenWindows.add(id);
					windows.push(id);
				}
			}
			if (!windows.length) continue;
			seenColumns.add(rawColumn.id);
			columns.push({ id: rawColumn.id, width, windows });
		}
	}
	const floating: Record<string, Frame> = {};
	if (isRecord(value.floating)) {
		for (const [id, rawFrame] of Object.entries(value.floating)) {
			if (!validWindowId(id, allowed) || seenWindows.has(id)) continue;
			const frame = parseFrame(rawFrame);
			if (!frame) continue;
			seenWindows.add(id);
			floating[id] = frame;
		}
	}
	const collapsed: Record<string, boolean> = {};
	if (isRecord(value.collapsed)) {
		for (const [id, flag] of Object.entries(value.collapsed)) {
			if (flag === true && seenWindows.has(id)) collapsed[id] = true;
		}
	}
	const focus = value.focusedId;
	const focusedId = typeof focus === "string" && seenWindows.has(focus) ? focus : null;
	const parsed: WorkspaceLayout = { columns, floating, focusedId, collapsed };
	// The dedupe above must leave exactly one slot per window. Defensive load
	// repair: reject a record that somehow still breaks the invariant.
	return hasDuplicateWindows(parsed) ? null : parsed;
}

export function serializeWorkspaceLayout(layout: WorkspaceLayout): string {
	return JSON.stringify(layout);
}

/** First-run migration: old follow-up frames become floating `followup:` windows.
 *  The old record remains untouched; only the NEW key is written afterwards. */
export function layoutFromSideWindows(raw: unknown, knownThreadIds?: readonly string[]): WorkspaceLayout | null {
	const state = parseSideWindowState(raw, knownThreadIds);
	if (!state) return null;
	const floating: Record<string, Frame> = {};
	const collapsed: Record<string, boolean> = {};
	for (const [threadId, entry] of Object.entries(state.windows)) {
		const id = `followup:${threadId}`;
		floating[id] = { ...entry.frame };
		if (entry.collapsed) collapsed[id] = true;
	}
	const focused = state.focusedThreadId ? `followup:${state.focusedThreadId}` : null;
	return { columns: [], floating, focusedId: focused && floating[focused] ? focused : null, collapsed };
}
