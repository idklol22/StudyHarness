/**
 * Snap-style workspace layout: pure types, geometry, mutation-free transforms
 * and defensive localStorage (de)serialisation. Browser-safe — no React, DOM
 * or node imports (the only sibling this reaches for is the equally pure
 * side-thread-windows record, for migrating old follow-up frames).
 *
 * `ChatRecord.sideChats`, the panel store and the tiles payload stay the source
 * of truth for WHAT can be shown. This record is only view state: which of
 * those windows are docked in which column slot, which float, which is focused
 * and which are collapsed. Anything unrecognised is dropped on read, so a stale
 * layout from another chat or version is harmless.
 *
 * T38: every placement change goes through `workspaceReducer`, which removes
 * the id from every slot/floating/auxiliary record before inserting it exactly
 * once. `assertWorkspaceInvariant` (dev/tests + after every parse) guarantees
 * an id is never present twice.
 *
 * T35: a slot is a browser-style tab stack. `activeTab` is keyed by the slot's
 * ANCHOR (its first id, mirrored in `windows[0]`); its value is the member id
 * currently rendered for that slot. An absent/invalid entry means the anchor
 * itself is active. Keying by the anchor (rather than by column + index) keeps
 * the record stable across column reordering and stack reorders.
 */

import { parseSideWindowState } from "./side-thread-windows.ts";

export type WorkspaceKind = "chat" | "reader" | "followup";
export type SnapEdge = "left" | "right" | "top" | "bottom";

export interface WorkspaceWindow {
	id: string;
	kind: WorkspaceKind;
	refId: string;
	title: string;
	/** T41: a shared tab stack this window joins when newly discovered. Only
	 *  subject files (`pdf`/`note` readers) carry `"files"`; figures, the files
	 *  picker, chats and follow-ups are unstacked. Not persisted in the layout. */
	stackKey?: string;
}

/** `windows` is kept as a mirror of `slots.map(slot => slot[0]!)` so records
 *  written before stacks existed still load. When `slots` is absent, `windows`
 *  is read as one-member slots. */
export interface WorkspaceColumn {
	id: string;
	width: number;
	windows: string[];   // px-wide column, mirror of each slot's top window
	slots?: string[][];  // one vertical stack per inner array, top→bottom
}
export interface Frame { x: number; y: number; width: number; height: number }
export interface WindowSize { width?: number; height?: number }
export interface WorkspaceLayout {
	columns: WorkspaceColumn[];          // left→right
	floating: Record<string, Frame>;     // keyed by window id
	focusedId: string | null;
	collapsed: Record<string, boolean>;
	sizes?: Record<string, WindowSize>;  // per-window override (04)
	zOrder?: string[];                   // oldest→newest floating raise (05)
	/** T35: active tab per stack, keyed by the slot's anchor id (slot[0]). */
	activeTab?: Record<string, string>;
}

/** Every workspace mutation is one of these. Later tasks extend this union;
 *  no caller bypasses it with a direct spread of `columns` or `floating`. */
export type WorkspaceAction =
	| { type: "dock"; id: string; edge: SnapEdge; width?: number; columnId?: string | null }
	| { type: "dockBeforeFilesStrip"; id: string; width?: number }
	| { type: "move"; id: string; columnId: string; index: number }
	| { type: "undock"; id: string; frame: Frame }
	| { type: "stack"; id: string; ontoId: string }
	| { type: "split"; id: string; mode?: "tile" | "float"; columnId?: string; index?: number; frame?: Frame }
	| { type: "reorderTab"; id: string; toColumnId: string; toSlot: number; toIndex: number }
	| { type: "focus"; id: string }
	| { type: "focusTab"; id: string }
	| { type: "setCollapsed"; id: string; collapsed: boolean }
	| { type: "close"; id: string }
	| { type: "setFrame"; id: string; frame: Frame }
	| { type: "resizeColumn"; index: number; dx: number }
	| { type: "bringToFront"; id: string };

export const MIN_COLUMN_WIDTH = 280;
/** T46/T47: the trailing files strip has its own narrower floor; ordinary
 *  columns keep the 280px divider floor above. */
export const FILE_COLUMN_MIN_WIDTH = 200;
/** T47: the files picker's id. Shared here so T46's resize helpers can
 *  recognise a strip column before the strip itself exists. */
export const FILES_WINDOW_ID = "reader:files:files";
/** T47: the width a freshly hydrated files strip starts at. */
export const FILES_STRIP_WIDTH = 220;
/** T34: the smallest any window (docked slot or floating frame) may become.
 *  Divider drags still stop at MIN_COLUMN_WIDTH; keyboard resize goes to 200. */
export const MIN_WINDOW_WIDTH = 200;
export const MIN_WINDOW_HEIGHT = 120;
export const SNAP_MARGIN = 48;
/** T37: the narrow snap band used only while dragging a floating window. */
export const FLOAT_SNAP_MARGIN = 24;
export const DEFAULT_COLUMN_WIDTH = 480;
export const WORKSPACE_STORAGE_PREFIX = "lh:workspace:";

/** T44: the accent ring is the ONLY focus treatment on a window. Windows are
 *  fully opaque in every focus state; never reintroduce focus-driven dimming. */
export const FOCUS_RING_CLASS = "outline outline-2 -outline-offset-2 outline-[var(--lh-focus)]";
export function windowFocusClass(focused: boolean): string {
	return focused ? FOCUS_RING_CLASS : "";
}

/** T60: follow-up/floating shells never draw a focus ring or a light border.
 *  A subtle token shadow is the only elevation cue; the active-window accent
 *  ring lives on docked tiles only. */
export const FOLLOW_UP_SHELL_CLASS =
	"lh-no-drag lh-float-fade flex min-h-[120px] min-w-[200px] flex-col overflow-hidden rounded-lg border border-transparent bg-card p-3 text-sm shadow-lg";
export function followUpWindowClass(extra?: string): string {
	return extra ? `${FOLLOW_UP_SHELL_CLASS} ${extra}` : FOLLOW_UP_SHELL_CLASS;
}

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

function clampIndex(index: number, length: number): number {
	return Math.max(0, Math.min(length, finite(index) ? Math.trunc(index) : 0));
}

function parseFrame(raw: unknown): Frame | null {
	if (!isRecord(raw)) return null;
	const { x, y, width, height } = raw;
	if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return null;
	if (width <= 0 || height <= 0) return null;
	return { x, y, width, height };
}

// Window ids carry a kind prefix and a durable/thread/material id. The suffix
// permits the colons produced by panel-store's `itemKey` (`pdf:<materialId>`)
// and the `#instance` marker used when a citation/material is opened twice
// (`reader:pdf:<materialId>#2`). Keep those stacked readers distinct from the
// plain `pdf:<materialId>` id: each instance owns its own page/nonce.
const WINDOW_ID_RE = /^(chat|reader|followup):[A-Za-z0-9_.#:-]{1,160}$/;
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

/** Read a column's stacks, falling back to legacy one-member slots. */
function slotsOf(column: WorkspaceColumn): string[][] {
	const raw = column.slots;
	const source: unknown[] = Array.isArray(raw) && raw.length
		? raw
		: Array.isArray(column.windows) ? column.windows.map((id) => [id]) : [];
	const slots: string[][] = [];
	for (const candidate of source) {
		if (!Array.isArray(candidate)) continue;
		const slot = candidate.filter((id): id is string => typeof id === "string" && id.length > 0);
		if (slot.length) slots.push(slot);
	}
	return slots;
}

/** T46/T47: a column is the files strip when any of its slot/window ids is
 *  the files picker. Checked on both representations so a column written with
 *  only `slots` (or only legacy `windows`) is recognised identically. */
export function isFilesStripColumn(column: WorkspaceColumn): boolean {
	return (Array.isArray(column.windows) && column.windows.includes(FILES_WINDOW_ID))
		|| (Array.isArray(column.slots) && column.slots.some((slot) => Array.isArray(slot) && slot.includes(FILES_WINDOW_ID)));
}

/** Write both representations: `windows` mirrors each slot's top window. */
function withSlots(column: WorkspaceColumn, slots: string[][]): WorkspaceColumn {
	return { ...column, slots, windows: slots.map((slot) => slot[0]!) };
}

function copyColumns(columns: readonly WorkspaceColumn[]): WorkspaceColumn[] {
	return columns.map((column) => {
		const slots = slotsOf(column);
		return { ...column, slots: slots.map((slot) => [...slot]), windows: slots.map((slot) => slot[0]!) };
	});
}

/** First slot containing `id`, columns left→right and slots top→bottom. */
function slotContaining(layout: WorkspaceLayout, id: string): string[] | null {
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) if (slot.includes(id)) return slot;
	}
	return null;
}

/** The tab a slot renders. `activeTab` is keyed by the slot's anchor (slot[0]);
 *  a stale/foreign value falls back to the anchor, so a legacy layout (or a
 *  layout whose anchor was just removed) always shows a real member. */
export function activeTabForSlot(layout: WorkspaceLayout, slot: readonly string[]): string {
	const anchor = slot[0] ?? "";
	const active = layout.activeTab?.[anchor];
	return active && slot.includes(active) ? active : anchor;
}

/** A window id's shared-stack membership, derived from the id because the
 *  layout stores ids only (and T41 deliberately persists no `stackKey`).
 *  `reader:pdf:*` and `reader:note:*` — including citation instances like
 *  `reader:pdf:m1#1` — are subject files in the `"files"` stack. Figures, the
 *  `reader:files:files` picker, chats and follow-ups belong to no stack. */
function stackKeyForWindowId(id: string): string | undefined {
	return /^reader:(?:pdf|note):/.test(id) ? "files" : undefined;
}

/**
 * T41 — the single reducer action for a window first seen in the registry
 * reconcile effect. A window carrying `stackKey` joins the matching live stack:
 * scan columns left→right / slots top→bottom for the first slot holding a
 * member of that stack, then stack onto that slot's ACTIVE tab (never a stored
 * id that may since have been removed). With no key, or no live member, dock a
 * fresh column on `edge` of `width`.
 *
 * Pure and total: `layout` is only read; an empty/unknown input still yields a
 * valid dock action.
 */
export function newWindowAction(
	layout: WorkspaceLayout,
	win: WorkspaceWindow,
	width?: number,
	edge?: SnapEdge,
): WorkspaceAction {
	const dock: WorkspaceAction = {
		type: "dock",
		id: win?.id ?? "",
		edge: edge ?? "right",
		width: width ?? DEFAULT_COLUMN_WIDTH,
	};
	if (!win?.stackKey || !layout?.columns?.length) return dock;
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) {
			if (slot.some((id) => stackKeyForWindowId(id) === win.stackKey)) {
				return { type: "stack", id: win.id, ontoId: activeTabForSlot(layout, slot) };
			}
		}
	}
	return dock;
}

/** Rebuild the anchor-keyed active-tab record after any slot change. Entries
 *  for non-anchors, departed ids and ids no longer in their slot are dropped;
 *  a valid `focusedId` inside a slot repairs a stale anchor key. Entries for
 *  the anchor itself are omitted (absence already means "anchor is active"). */
function normalizeActiveTabs(layout: WorkspaceLayout): WorkspaceLayout {
	const activeTab: Record<string, string> = {};
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) {
			const anchor = slot[0]!;
			const stored = layout.activeTab?.[anchor];
			const focused = layout.focusedId;
			const active = stored && slot.includes(stored) ? stored
				: focused && slot.includes(focused) ? focused
				: anchor;
			if (active !== anchor) activeTab[anchor] = active;
		}
	}
	const before = layout.activeTab;
	if (before && Object.keys(before).length === Object.keys(activeTab).length
		&& Object.keys(activeTab).every((key) => before[key] === activeTab[key])) return layout;
	const next = { ...layout };
	if (Object.keys(activeTab).length) next.activeTab = activeTab;
	else delete next.activeTab;
	return next;
}

/** Mark the tab `id` active in its slot. The anchor of a one-member slot never
 *  gets an entry — absence is the canonical "anchor active" representation. */
function withActiveTab(layout: WorkspaceLayout, slot: readonly string[], id: string): WorkspaceLayout {
	const anchor = slot[0];
	if (!anchor || !slot.includes(id)) return layout;
	const activeTab = { ...layout.activeTab };
	if (id === anchor) delete activeTab[anchor];
	else activeTab[anchor] = id;
	return { ...layout, activeTab };
}

export function emptyWorkspaceLayout(): WorkspaceLayout {
	return { columns: [], floating: {}, focusedId: null, collapsed: {} };
}

/**
 * T47 — the layout a fresh subject chat starts with: one narrow files strip
 * docked at the very right edge and nothing else. Every call returns a fresh
 * record (including fresh nested arrays), so no caller can mutate a shared
 * default. The caller skips this when the chat has no `subjectId`.
 */
export function defaultWorkspaceLayout(): WorkspaceLayout {
	return {
		columns: [{
			id: "col-files-strip",
			width: FILES_STRIP_WIDTH,
			slots: [[FILES_WINDOW_ID]],
			windows: [FILES_WINDOW_ID],
		}],
		floating: {},
		focusedId: null,
		collapsed: {},
	};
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

/** T37: snap band for an active drag. Holding Shift forces free placement, so
 *  no edge is reported (and the caller shows no preview). `snapEdge` keeps its
 *  48 px default for callers that are not dragging.
 *  T45: a FLOATING window only snaps onto the top bar. Left/right/bottom returns
 *  null so the window keeps its exact free frame; docked drags (the default)
 *  and keyboard snaps are unchanged. */
export function snapEdgeForDrag(
	pointer: WorkspacePoint,
	area: WorkspaceRect,
	shiftHeld: boolean,
	margin: number = FLOAT_SNAP_MARGIN,
	floating: boolean = false,
): SnapEdge | null {
	if (shiftHeld) return null;
	const edge = snapEdge(pointer, area, margin);
	return floating && edge !== "top" ? null : edge;
}

/**
 * T39 — the single, pure snap/move/free decision behind every workspace drag,
 * including floating follow-ups. The DOM-owning caller detects stack/reorder/
 * tab-split targets and passes the already-measured geometry in; this helper
 * only resolves the three placement outcomes. No DOM, no React, no mutation,
 * and no viewport clamp — an exact free frame survives verbatim (04).
 * T43: a click without movement resolves to `null` (no action to commit).
 */
export interface DragDecisionInput {
	pointer: { x: number; y: number; shiftKey: boolean };
	/** Workspace area rect, in the same coordinate space as `pointer`. */
	bounds: WorkspaceRect;
	/** `layout.floating[id]` for a float; measured DOM frame for a docked tile. */
	start: Frame;
	/** Grab offset (pointer minus frame origin) captured on pointerdown. */
	offset: { x: number; y: number };
	/** Pointer inside the board rect — gates `move` (columnAtPoint clamps x). */
	inside: boolean;
	/** Column under the pointer, used by `move` and top/bottom `dock`. */
	columnId?: string;
	/** Insertion index inside that column, used by `move`. */
	index?: number;
	/** Dock width from the caller's `widthOf()`. */
	width: number;
	/** Suppress only top/bottom snap (phone-sized boards keep left/right). */
	shortAxis?: boolean;
	/** T45: true when the dragged window is floating. Only the top edge snaps,
	 *  and a drop inside a column keeps the exact free frame instead of moving
	 *  into that column. Docked drags leave this unset and behave as before. */
	floating?: boolean;
	/** T43: false until the pointer travels past the 4 px click threshold.
	 *  A plain click decides nothing: no snap/point check runs and the caller
	 *  keeps the stack intact (focus alone is handled by its own handler). */
	moved: boolean;
}

export type DragDecision =
	| { kind: "dock"; edge: SnapEdge; columnId?: string; width: number }
	| { kind: "move"; columnId: string; index: number }
	| { kind: "undock"; frame: Frame }
	| null;

export function dragDecisionFor(input: DragDecisionInput): DragDecision {
	const { moved, pointer, bounds, start, offset, inside, columnId, index, width, shortAxis, floating } = input;
	if (!moved) return null;
	const detected = snapEdgeForDrag(pointer, bounds, pointer.shiftKey, FLOAT_SNAP_MARGIN, floating);
	const edge = shortAxis && (detected === "top" || detected === "bottom") ? null : detected;
	if (edge) return { kind: "dock", edge, columnId, width };
	// A floating window is never inserted into a column: the only docking path
	// is the top snap zone above. Everywhere else it stays at the dropped frame.
	if (!floating && !pointer.shiftKey && inside && columnId) return { kind: "move", columnId, index: index ?? 0 };
	return { kind: "undock", frame: {
		x: pointer.x - offset.x,
		y: pointer.y - offset.y,
		width: start.width,
		height: start.height,
	} };
}

/**
 * T45 — the pure state of a placement gesture. A pointerdown on a drag handle
 * arms a session; a move is accepted only while the primary button is held and
 * the pointer has travelled at least DRAG_MOVE_THRESHOLD (Manhattan) px. A lost
 * pointerup followed by a buttonless hover cancels an armed session instead of
 * letting it place a window. No DOM, no React, no mutation of the inputs.
 */
export const DRAG_MOVE_THRESHOLD = 5;

export interface DragGesture {
	origin: { x: number; y: number };
	active: boolean;
	started: boolean;
}

export function beginDragGesture(at: { x: number; y: number }): DragGesture {
	return { origin: { x: at.x, y: at.y }, active: true, started: false };
}

export function dragMoveState(
	gesture: DragGesture | null,
	move: { x: number; y: number; buttons: number },
): { gesture: DragGesture | null; accepted: boolean } {
	if (!gesture || !gesture.active || (move.buttons & 1) === 0) return { gesture: null, accepted: false };
	const distance = Math.abs(move.x - gesture.origin.x) + Math.abs(move.y - gesture.origin.y);
	if (distance < DRAG_MOVE_THRESHOLD) return { gesture, accepted: false };
	return { gesture: { ...gesture, started: true }, accepted: true };
}

export function endDragGesture(): null {
	return null;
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

/**
 * T36 — pure seams for the zoomed-out overview. The overview is only a view
 * over the 01 layout: dropping a card never invents a new record, it resolves
 * to one of the existing 01/06 reducer actions.
 */

/** True only for the second press inside `windowMs`. The caller owns the
 *  state (and clears it after any other key, blur, rebind and unmount). */
export function isDoubleTap(lastAt: number | null, now: number, windowMs = 400): boolean {
	if (lastAt === null || !Number.isFinite(lastAt) || !Number.isFinite(now)) return false;
	const elapsed = now - lastAt;
	return elapsed >= 0 && elapsed < windowMs;
}

/** A card target may carry the underlying row position when the drop is a
 *  same-column reorder; otherwise a card drop stacks as a tab. */
export type OverviewDropTarget =
	| { kind: "card"; id: string; move?: { columnId: string; index: number } }
	| { kind: "edge"; edge: SnapEdge };

/** Resolve an overview drop to the single 01/06 action to dispatch.
 *  - card (other window) → `stack`, or `move` for a same-column reorder;
 *  - card (the dragged window itself) → null (self-drop);
 *  - edge → `dock` on that edge;
 *  - empty space → `undock` with the card's current centre under the pointer.
 *
 *  The dragged `id` is explicit: the action union carries it and self-drop
 *  is an identity check, so it cannot be recovered from pointer + rect alone.
 */
export function overviewDropAction(
	id: string,
	pointer: WorkspacePoint,
	cardRect: WorkspaceRect,
	target?: OverviewDropTarget | null,
): WorkspaceAction | null {
	if (target?.kind === "card") {
		if (target.id === id) return null;
		if (target.move) return { type: "move", id, columnId: target.move.columnId, index: target.move.index };
		return { type: "stack", id, ontoId: target.id };
	}
	if (target?.kind === "edge") return { type: "dock", id, edge: target.edge };
	const rect = origin(cardRect);
	const at = point(pointer);
	return {
		type: "undock", id,
		frame: {
			x: at.x - rect.width / 2,
			y: at.y - rect.height / 2,
			width: rect.width,
			height: rect.height,
		},
	};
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

/** Ids present more than once across all slots + floating, in first-seen
 *  order. A duplicate inside one stack counts too. */
export function duplicateWorkspaceIds(layout: WorkspaceLayout): string[] {
	const counts = new Map<string, number>();
	const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) for (const id of slot) bump(id);
	}
	for (const id of Object.keys(layout.floating)) bump(id);
	return [...counts].filter(([, count]) => count > 1).map(([id]) => id);
}

/** Throws with the offending ids when a window is placed twice. */
export function assertWorkspaceInvariant(layout: WorkspaceLayout): void {
	const duplicates = duplicateWorkspaceIds(layout);
	if (duplicates.length) throw new Error(`Duplicate workspace ids: ${duplicates.join(", ")}`);
}

function checkInvariant(layout: WorkspaceLayout): void {
	if (typeof process !== "undefined" && process.env.NODE_ENV === "production") return;
	assertWorkspaceInvariant(layout);
}

type RemoveMode = "split-all" | "split-anchor" | "preserve";

/** The atomic first half of every reducer action: remove `id` from all slots,
 *  floating, collapsed, sizes and zOrder; prune empty slots/columns. Returns
 *  the same reference when `id` was nowhere to be found.
 *
 *  `split-all` is the T38 behaviour (every other member becomes its own slot)
 *  kept for the exported helper; `split-anchor` does that only when the anchor
 *  itself is removed (close); `preserve` keeps the surviving tabs in their
 *  stack (stack/split/reorder/move/…). */
function removeIdImpl(layout: WorkspaceLayout, id: string, mode: RemoveMode): WorkspaceLayout {
	let changed = false;
	const columns: WorkspaceColumn[] = [];
	for (const column of layout.columns) {
		const slots = slotsOf(column);
		let touched = false;
		const kept: string[][] = [];
		for (const slot of slots) {
			if (!slot.includes(id)) { kept.push(slot); continue; }
			touched = true;
			if (mode === "preserve" || (mode === "split-anchor" && slot[0] !== id)) {
				// T35: a stack tab is filtered out in place, so closing/stacking
				// a non-anchor member leaves its siblings as one stack.
				const survivors = slot.filter((window) => window !== id);
				if (survivors.length) kept.push(survivors);
			} else {
				// The removed id was the stack's anchor: keep every other member
				// as its own slot so `windows` still mirrors (and renders) it.
				for (const window of slot) if (window !== id) kept.push([window]);
			}
		}
		if (!touched) { columns.push(column); continue; }
		changed = true;
		if (kept.length) columns.push(withSlots(column, kept));
	}
	const floating = { ...layout.floating };
	if (id in floating) { delete floating[id]; changed = true; }
	const collapsed = { ...layout.collapsed };
	if (id in collapsed) { delete collapsed[id]; changed = true; }
	let sizes = layout.sizes;
	if (sizes && id in sizes) { sizes = { ...sizes }; delete sizes[id]; changed = true; }
	let zOrder = layout.zOrder;
	if (zOrder && zOrder.includes(id)) { zOrder = zOrder.filter((entry) => entry !== id); changed = true; }
	const focusedId = layout.focusedId === id ? null : layout.focusedId;
	if (focusedId !== layout.focusedId) changed = true;
	let activeTab = layout.activeTab;
	if (activeTab && (Object.hasOwn(activeTab, id) || Object.values(activeTab).includes(id))) {
		activeTab = Object.fromEntries(Object.entries(activeTab).filter(([key, value]) => key !== id && value !== id));
		changed = true;
	}
	if (!changed) return layout;
	const next: WorkspaceLayout = {
		...layout, columns, floating, collapsed, focusedId,
		...(sizes ? { sizes } : {}),
		...(zOrder ? { zOrder } : {}),
	};
	if (activeTab && activeTab !== layout.activeTab) {
		if (Object.keys(activeTab).length) next.activeTab = activeTab;
		else delete next.activeTab;
	}
	return next;
}

/** Exported T38 helper: removes an id from every placement, splitting every
 *  stack it touched into one-member slots. */
export function removeId(layout: WorkspaceLayout, id: string): WorkspaceLayout {
	return removeIdImpl(layout, id, "split-all");
}

type Placement =
	| { kind: "slot"; column: WorkspaceColumn; columnIndex: number; slotIndex: number; index: number }
	| { kind: "float"; frame: Frame };

/** First placement of `id`: columns left→right, slots top→bottom, then
 *  floating. Used to keep a non-moving action (focus/bringToFront) in place
 *  while still repairing duplicates. */
function firstPlacement(layout: WorkspaceLayout, id: string): Placement | null {
	for (let columnIndex = 0; columnIndex < layout.columns.length; columnIndex++) {
		const column = layout.columns[columnIndex]!;
		const slots = slotsOf(column);
		for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
			const index = slots[slotIndex]!.indexOf(id);
			if (index >= 0) return { kind: "slot", column, columnIndex, slotIndex, index };
		}
	}
	const frame = layout.floating[id];
	return frame ? { kind: "float", frame: { ...frame } } : null;
}

function restorePlacement(layout: WorkspaceLayout, id: string, placement: Placement): WorkspaceLayout {
	if (placement.kind === "float") {
		return { ...layout, floating: { ...layout.floating, [id]: placement.frame } };
	}
	let column = layout.columns.find((candidate) => candidate.id === placement.column.id);
	if (!column) {
		// removeId pruned a column whose only member was this id — bring it back
		// with the original width and position, but with a single copy of `id`.
		const slots = slotsOf(placement.column).map((slot) => slot.filter((window) => window !== id)).filter((slot) => slot.length);
		const at = clampIndex(placement.slotIndex, slots.length);
		const target = slots[at] ?? [];
		target.splice(clampIndex(placement.index, target.length), 0, id);
		if (!slots[at]) slots.push(target);
		const columns = [...layout.columns];
		columns.splice(Math.min(placement.columnIndex, columns.length), 0, withSlots(placement.column, slots));
		return { ...layout, columns };
	}
	const slots = slotsOf(column).map((slot) => [...slot]);
	const at = clampIndex(placement.slotIndex, slots.length);
	const target = slots[at] ?? [];
	target.splice(clampIndex(placement.index, target.length), 0, id);
	if (!slots[at]) slots.push(target);
	return { ...layout, columns: layout.columns.map((candidate) => candidate.id === column!.id ? withSlots(candidate, slots) : candidate) };
}

function withFocus(layout: WorkspaceLayout, id: string): WorkspaceLayout {
	return layout.focusedId === id ? layout : { ...layout, focusedId: id };
}

function moveFloatingLast(floating: Record<string, Frame>, id: string): Record<string, Frame> {
	if (!(id in floating)) return floating;
	const next: Record<string, Frame> = {};
	for (const [key, frame] of Object.entries(floating)) if (key !== id) next[key] = frame;
	next[id] = floating[id]!;
	return next;
}

function insertDock(base: WorkspaceLayout, action: Extract<WorkspaceAction, { type: "dock" }>): WorkspaceLayout {
	const { id, edge } = action;
	const target = action.columnId ? base.columns.find((column) => column.id === action.columnId) : undefined;
	let columns = copyColumns(base.columns).filter((column) => slotsOf(column).length > 0);
	const fresh: WorkspaceColumn = {
		id: uniqueColumnId(columns, slug(id)),
		width: Math.max(MIN_COLUMN_WIDTH, finite(action.width) ? action.width : DEFAULT_COLUMN_WIDTH),
		slots: [[id]],
		windows: [id],
	};
	if (edge === "left") columns.unshift(fresh);
	else if (edge === "right") columns.push(fresh);
	else {
		const hostId = target?.id ?? (edge === "top" ? columns[0]?.id : columns[columns.length - 1]?.id);
		if (!hostId) columns.push(fresh);
		else columns = columns.map((column) => {
			if (column.id !== hostId) return column;
			const slots = slotsOf(column);
			return withSlots(column, edge === "top" ? [[id], ...slots] : [...slots, [id]]);
		});
	}
	return { ...base, columns, focusedId: id, collapsed: { ...base.collapsed, [id]: false } };
}

function insertMove(base: WorkspaceLayout, action: Extract<WorkspaceAction, { type: "move" }>, target: WorkspaceColumn, targetIndex: number): WorkspaceLayout {
	// Rebuild from the ORIGINAL column so slot indices survive the atomic
	// removal, then overwrite (or restore at its original position) in base.
	const slots = slotsOf(target).map((slot) => slot.filter((window) => window !== action.id));
	slots.splice(clampIndex(action.index, slots.length), 0, [action.id]);
	const columns = [...base.columns];
	const at = columns.findIndex((column) => column.id === target.id);
	const rebuilt = withSlots(target, slots.filter((slot) => slot.length > 0));
	if (at >= 0) columns[at] = rebuilt;
	else columns.splice(Math.min(targetIndex, columns.length), 0, rebuilt);
	return withFocus({ ...base, columns }, action.id);
}

function insertStack(base: WorkspaceLayout, action: Extract<WorkspaceAction, { type: "stack" }>): WorkspaceLayout {
	let inserted: string[] | null = null;
	const columns = base.columns.map((column) => {
		if (inserted) return column;
		const slots = slotsOf(column);
		const at = slots.findIndex((slot) => slot.includes(action.ontoId));
		if (at < 0) return column;
		const next = slots.map((slot) => [...slot]);
		next[at] = [...next[at]!, action.id];
		inserted = next[at]!;
		return withSlots(column, next);
	});
	if (!inserted) return base;
	return withFocus(withActiveTab({ ...base, columns }, inserted, action.id), action.id);
}

/** T35: the frame a split-out tab floats to — 32 px down/right of the source
 *  window. A docked source has no stored frame, so the caller's measured
 *  frame (or the slot anchor's last float) is used when available, otherwise
 *  a default origin. `measured` is the +32 gesture's anchor: both the pure
 *  helper and the pointer drag place a float next to the window it left. */
function splitFrame(source: WorkspaceLayout, id: string, placement: Placement, measured?: Frame): Frame {
	const anchor = placement.kind === "slot" ? slotsOf(placement.column)[placement.slotIndex]?.[0] : undefined;
	const origin = source.floating[id]
		?? (anchor ? source.floating[anchor] : undefined)
		?? measured
		?? { x: 80, y: 80, width: DEFAULT_COLUMN_WIDTH, height: 320 };
	return { x: origin.x + 32, y: origin.y + 32, width: origin.width, height: origin.height };
}

function insertSplit(
	base: WorkspaceLayout,
	action: Extract<WorkspaceAction, { type: "split" }>,
	source: Placement,
	frame?: Frame,
): WorkspaceLayout {
	if (action.mode === "float") {
		const at = frame ?? { x: 112, y: 112, width: DEFAULT_COLUMN_WIDTH, height: 320 };
		return withFocus({ ...base, floating: { ...base.floating, [action.id]: at } }, action.id);
	}
	let columns = copyColumns(base.columns);
	let targetId = action.columnId;
	let slotIndex = action.index;
	if (source.kind === "slot") {
		targetId ??= source.column.id;
		if (slotIndex === undefined) slotIndex = source.slotIndex + 1;
	}
	let target = targetId ? columns.find((column) => column.id === targetId) : undefined;
	if (!target) {
		// No host (floating source or an emptied/pruned source column): give the
		// tab its own column on the right instead of dropping it.
		columns.push({
			id: uniqueColumnId(columns, slug(action.id)),
			width: DEFAULT_COLUMN_WIDTH,
			slots: [[action.id]],
			windows: [action.id],
		});
		return withFocus({ ...base, columns }, action.id);
	}
	const slots = slotsOf(target).map((slot) => [...slot]);
	slots.splice(clampIndex(slotIndex ?? slots.length, slots.length), 0, [action.id]);
	const targetColumnId = target.id;
	columns = columns.map((column) => column.id === targetColumnId ? withSlots(column, slots) : column);
	return withFocus({ ...base, columns }, action.id);
}

function insertReorderTab(base: WorkspaceLayout, action: Extract<WorkspaceAction, { type: "reorderTab" }>, original: WorkspaceColumn, targetIndex: number): WorkspaceLayout {
	const slots = slotsOf(original).map((slot) => slot.filter((window) => window !== action.id));
	if (action.toSlot < 0 || action.toSlot >= slots.length) return base;
	const target = slots.map((slot) => [...slot]);
	const slot = target[action.toSlot]!;
	slot.splice(clampIndex(action.toIndex, slot.length), 0, action.id);
	const columns = [...base.columns];
	const at = columns.findIndex((column) => column.id === original.id);
	const kept = target.filter((entry) => entry.length > 0);
	const rebuilt = withSlots(original, kept);
	if (at >= 0) columns[at] = rebuilt;
	else columns.splice(Math.min(targetIndex, columns.length), 0, rebuilt);
	const activeSlot = kept.find((entry) => entry.includes(action.id));
	return withFocus(withActiveTab({ ...base, columns }, activeSlot ?? [], action.id), action.id);
}

/** The single mutation entry point. Invalid inputs (non-finite geometry,
 *  unknown column, missing target) return the input unchanged. */
export function workspaceReducer(layout: WorkspaceLayout, action: WorkspaceAction): WorkspaceLayout {
	let next: WorkspaceLayout;
	switch (action.type) {
		case "focus": {
			const placement = firstPlacement(layout, action.id);
			if (!placement) return layout;
			// Repair any duplicate copy while leaving the window where it was.
			next = withFocus(restorePlacement(removeIdImpl(layout, action.id, "preserve"), action.id, placement), action.id);
			break;
		}
		case "setCollapsed": {
			// T51: collapse is view state only. Return before the shared tail so
			// neither active-tab normalization nor invariant repair can touch a
			// slot/float, focus or tab selection on the way through.
			const collapsed = action.collapsed === true;
			if ((layout.collapsed[action.id] ?? false) === collapsed) return layout;
			return { ...layout, collapsed: { ...layout.collapsed, [action.id]: collapsed } };
		}
		case "close": {
			const placement = firstPlacement(layout, action.id);
			if (!placement) return layout;
			// Closing the active tab focuses the neighbour on the right, else
			// the one on the left. A hidden (inactive) tab keeps the current
			// stack selection untouched.
			let neighbour: string | null = null;
			if (placement.kind === "slot") {
				const slot = slotsOf(placement.column)[placement.slotIndex] ?? [];
				if (activeTabForSlot(layout, slot) === action.id || layout.focusedId === action.id) {
					const index = slot.indexOf(action.id);
					neighbour = slot[index + 1] ?? slot[index - 1] ?? null;
				}
			}
			// T38 kept the legacy anchor split on close; T35 keeps a non-anchor
			// tab's siblings together and focuses the neighbour.
			const base = removeIdImpl(layout, action.id, "split-anchor");
			next = base;
			if (neighbour && firstPlacement(base, neighbour)) {
				next = withFocus(withActiveTab(base, slotContaining(base, neighbour) ?? [], neighbour), neighbour);
			}
			break;
		}
		case "resizeColumn": {
			if (!finite(action.dx) || action.index < 0 || action.index >= layout.columns.length) return layout;
			// T46: the last divider has no left neighbour to grow — it resizes
			// the last column itself (a lone column included). Earlier dividers
			// keep the T34 left-neighbour rule below.
			if (action.index === layout.columns.length - 1) {
				next = resizeLastColumn(layout, action.dx);
				break;
			}
			const target = layout.columns[action.index]!;
			const anchor = target.windows[0] ?? target.slots?.[0]?.[0] ?? null;
			const override = anchor ? layout.sizes?.[anchor] : undefined;
			const overrideWidth = override?.width;
			// The component renders `sizes[anchor].width ?? column.width`, so a
			// keyboard override shadows the stored column width. Seed the drag
			// from the edge the user actually sees and keep the override in
			// lockstep below, or the divider goes dead after a size nudge.
			const renderedWidth = finite(overrideWidth) ? overrideWidth : target.width;
			const seeded = renderedWidth === target.width ? layout.columns
				: layout.columns.map((column, index) => index === action.index ? { ...column, width: renderedWidth } : column);
			const columns = resizeColumns(seeded, action.index, action.dx);
			if (columns.every((column, index) => column.width === layout.columns[index]!.width)) return layout;
			let sizes = layout.sizes;
			if (anchor) sizes = { ...layout.sizes, [anchor]: { ...override, width: columns[action.index]!.width } };
			next = { ...layout, columns, ...(sizes !== layout.sizes ? { sizes } : {}) };
			break;
		}
		case "dock": {
			if (action.width !== undefined && !finite(action.width)) return layout;
			next = insertDock(removeIdImpl(layout, action.id, "preserve"), action);
			break;
		}
		case "dockBeforeFilesStrip": {
			if (action.width !== undefined && !finite(action.width)) return layout;
			next = dockBeforeFilesStrip(layout, action.id, action.width);
			break;
		}
		case "move": {
			const targetIndex = layout.columns.findIndex((column) => column.id === action.columnId);
			if (targetIndex < 0 || !firstPlacement(layout, action.id)) return layout;
			next = insertMove(removeIdImpl(layout, action.id, "preserve"), action, layout.columns[targetIndex]!, targetIndex);
			break;
		}
		case "undock": {
			const frame = parseFrame(action.frame);
			// An absent id is introduced into `floating` (e.g. a brand-new
			// follow-up in the reconcile effect). `removeId` still repairs any
			// duplicates for an id that already has a placement.
			if (!frame) return layout;
			const wasFocused = layout.focusedId === action.id;
			const base = removeIdImpl(layout, action.id, "preserve");
			next = {
				...base,
				floating: { ...base.floating, [action.id]: frame },
				...(wasFocused ? { focusedId: action.id } : {}),
			};
			break;
		}
		case "stack": {
			if (action.id === action.ontoId) return layout;
			// T41: a newly discovered file is stacked before it has any
			// placement, so — like `dock`/`undock` — `stack` may introduce an
			// absent id. `removeIdImpl` still repairs an id that IS present, and
			// the target check below rejects a missing `ontoId`.
			const exists = layout.columns.some((column) => slotsOf(column).some((slot) => slot.includes(action.ontoId)));
			if (!exists) return layout;
			next = insertStack(removeIdImpl(layout, action.id, "preserve"), action);
			break;
		}
		case "split": {
			const source = firstPlacement(layout, action.id);
			if (!source) return layout;
			const mode = action.mode ?? "tile";
			// A solo tab is already its own slot: a tile split would only leave
			// an empty slot behind, so it is a no-op.
			if (mode === "tile" && source.kind === "slot"
				&& (slotsOf(source.column)[source.slotIndex]?.length ?? 0) === 1) return layout;
			// Compute the +32 px offset from the ORIGINAL layout (removeId drops
			// the frame before the float is inserted). A docked source has no
			// stored frame, so the gesture's measured frame is the fallback.
			const frame = mode === "float" ? splitFrame(layout, action.id, source, action.frame) : undefined;
			next = insertSplit(removeIdImpl(layout, action.id, "preserve"), { ...action, mode }, source, frame);
			break;
		}
		case "focusTab": {
			const placement = firstPlacement(layout, action.id);
			if (!placement) return layout;
			const base = restorePlacement(removeIdImpl(layout, action.id, "preserve"), action.id, placement);
			next = withFocus(withActiveTab(base, slotContaining(base, action.id) ?? [], action.id), action.id);
			break;
		}
		case "reorderTab": {
			if (!firstPlacement(layout, action.id)) return layout;
			const targetIndex = layout.columns.findIndex((column) => column.id === action.toColumnId);
			const target = targetIndex >= 0 ? layout.columns[targetIndex]! : undefined;
			if (!target || action.toSlot < 0 || action.toSlot >= slotsOf(target).length) return layout;
			next = insertReorderTab(removeIdImpl(layout, action.id, "preserve"), action, target, targetIndex);
			break;
		}
		case "setFrame": {
			const frame = parseFrame(action.frame);
			// Symmetric with `undock`: a valid frame also introduces an absent
			// id. Frame validation and `removeId` keep duplicates repaired.
			if (!frame) return layout;
			const wasFocused = layout.focusedId === action.id;
			const base = removeIdImpl(layout, action.id, "preserve");
			next = {
				...base,
				floating: { ...base.floating, [action.id]: frame },
				...(wasFocused ? { focusedId: action.id } : {}),
			};
			break;
		}
		case "bringToFront": {
			const placement = firstPlacement(layout, action.id);
			if (!placement) return layout;
			const base = restorePlacement(removeIdImpl(layout, action.id, "preserve"), action.id, placement);
			next = withFocus({
				...base,
				zOrder: [...(base.zOrder ?? []).filter((entry) => entry !== action.id), action.id],
				floating: moveFloatingLast(base.floating, action.id),
			}, action.id);
			break;
		}
	}
	next = normalizeActiveTabs(next);
	if (JSON.stringify(next) === JSON.stringify(layout)) return layout;
	checkInvariant(next);
	return next;
}

/** T35: add `id` as a tab of `ontoId`'s stack. The id is removed from every
 *  old slot/floating frame first (so stacking a floating window drops its
 *  frame), appended to the target slot, and made that stack's active tab.
 *  Stacking onto a member of the same slot is just a reorder of that slot. */
export function stackWindow(layout: WorkspaceLayout, id: string, ontoId: string): WorkspaceLayout {
	return workspaceReducer(layout, { type: "stack", id, ontoId });
}

/** T35: pull a tab out of its stack. `tile` inserts it as a neighbour slot;
 *  `float` gives it its own frame 32 px down/right of the source window. A
 *  single-member source slot is simply moved (never left empty). `frame` is
 *  the measured source frame for a docked window, so a float split lands
 *  next to what the user actually dragged. */
export function splitTab(
	layout: WorkspaceLayout,
	id: string,
	mode: "tile" | "float" = "tile",
	targetColumnId?: string,
	index?: number,
	frame?: Frame,
): WorkspaceLayout {
	return workspaceReducer(layout, {
		type: "split", id, mode,
		...(targetColumnId !== undefined ? { columnId: targetColumnId } : {}),
		...(index !== undefined ? { index } : {}),
		...(frame ? { frame } : {}),
	});
}

/** T35: move a tab to an explicit column/slot/index within the stacks. */
export function reorderTab(
	layout: WorkspaceLayout,
	id: string,
	toColumnId: string,
	toSlot: number,
	toIndex: number,
): WorkspaceLayout {
	return workspaceReducer(layout, { type: "reorderTab", id, toColumnId, toSlot, toIndex });
}

/** T35: focus a tab and make it the active (rendered) member of its stack. */
export function focusTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
	return workspaceReducer(layout, { type: "focusTab", id });
}

/** T51: flip only `layout.collapsed[id]`. A collapsed window keeps its exact
 *  slot/width or float frame and its focus/tab selection, so restoring it puts
 *  it back where it was rather than re-placing it through the registry. */
export function setWindowCollapsed(layout: WorkspaceLayout, id: string, collapsed: boolean): WorkspaceLayout {
	return workspaceReducer(layout, { type: "setCollapsed", id, collapsed });
}

/** T35: the next (dir = 1) or previous (dir = -1) tab in `id`'s stack, wrapping
 *  at both ends. Pure: it starts from the slot's ACTIVE tab so Alt+[ / Alt+]
 *  follow what the user sees, and returns null outside a stack (a single tab,
 *  a floating window, or an unknown id). */
export function nextTabId(layout: WorkspaceLayout, id: string, dir: number): string | null {
	const slot = slotContaining(layout, id);
	if (!slot || slot.length < 2) return null;
	const active = activeTabForSlot(layout, slot);
	const current = slot.indexOf(active) >= 0 ? active : id;
	const index = slot.indexOf(current);
	if (index < 0) return null;
	const step = dir < 0 ? -1 : 1;
	return slot[(index + step + slot.length) % slot.length] ?? null;
}

/**
 * T40 — the window `ws-stack` should stack onto: the nearest predecessor of
 * `focusedId` in focus order that lives in a DIFFERENT docked slot. Two kinds
 * of candidate are skipped: a sibling tab in the focused window's own slot
 * (the reducer would only reorder that same stack), and a FLOATING window
 * (the `stack` reducer only accepts an `ontoId` living in a column, so a float
 * target would be a silent no-op). Thus a window whose only predecessors are
 * its own tabs or floats has no target.
 *
 * The local `focusSequence` mirrors `workspaceFocusOrder` (keyboard.ts) line
 * for line — docked columns left→right, slots top→bottom with the focused tab
 * first, then floats in zOrder (or floating key order). It stays here rather
 * than importing keyboard.ts, which already imports this module. Pure: no DOM,
 * no mutation, and `focusedId` unknown or first in the order returns null.
 */
export function stackTargetForFocus(layout: WorkspaceLayout, focusedId: string): string | null {
	const order: string[] = [];
	const seen = new Set<string>();
	const push = (id: string) => {
		if (seen.has(id)) return;
		seen.add(id);
		order.push(id);
	};
	for (const column of layout.columns) {
		const slots = slotsOf(column);
		for (const slot of slots) {
			if (layout.focusedId && slot.includes(layout.focusedId)) push(layout.focusedId);
			for (const id of slot) push(id);
		}
	}
	const floatingIds = layout.zOrder?.length ? layout.zOrder : Object.keys(layout.floating);
	for (const id of floatingIds) if (id in layout.floating) push(id);

	const index = order.indexOf(focusedId);
	if (index <= 0) return null; // unknown id or first in focus order
	const focusedSlot = slotContaining(layout, focusedId);
	for (let i = index - 1; i >= 0; i--) {
		const candidate = order[i]!;
		const candidateSlot = slotContaining(layout, candidate);
		// Floats are not docked: the `stack` reducer rejects a float `ontoId`,
		// so targeting one would make `ws-stack` a silent no-op. Keep walking
		// back to the nearest docked predecessor (null if there is none).
		if (!candidateSlot) continue;
		if (focusedSlot && candidateSlot.includes(focusedId)) continue;
		return candidate;
	}
	return null;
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
	return workspaceReducer(layout, {
		type: "dock", id, edge,
		width: finite(width) ? width : DEFAULT_COLUMN_WIDTH,
		columnId: columnId ?? undefined,
	});
}

/**
 * T47 — dock `id` into a fresh column immediately LEFT of the first files
 * strip, so new PDFs, citations, figures and chats never push the strip off
 * the right edge. Atomic: `id` is removed from every slot/floating frame first
 * and the fresh column is built through `insertDock`, keeping the duplicate
 * invariant, column-id uniqueness, focus and collapse behaviour identical to
 * an ordinary right dock. With no strip present it degrades to a plain right
 * dock. Pure: the input is never mutated.
 */
export function dockBeforeFilesStrip(layout: WorkspaceLayout, id: string, width?: number): WorkspaceLayout {
	const w = finite(width) ? width : DEFAULT_COLUMN_WIDTH;
	const base = removeIdImpl(layout, id, "preserve");
	const stripIndex = base.columns.findIndex((column) => isFilesStripColumn(column));
	if (stripIndex < 0) return dockWindow(base, id, "right", w);
	const docked = insertDock(base, { type: "dock", id, edge: "right", width: w });
	const columns = copyColumns(docked.columns);
	const fresh = columns.pop()!;
	// The strip-adjacent column uses the narrow floor, not the ordinary 280.
	fresh.width = Math.max(FILE_COLUMN_MIN_WIDTH, w);
	columns.splice(stripIndex, 0, fresh);
	return { ...docked, columns };
}

/** Pull a window out of the columns into a fixed frame. Empty columns go away. */
export function undockWindow(layout: WorkspaceLayout, id: string, frame: Frame): WorkspaceLayout {
	const parsed = parseFrame(frame);
	return workspaceReducer(layout, {
		type: "undock", id,
		frame: parsed ?? { x: 0, y: 0, width: DEFAULT_COLUMN_WIDTH, height: 320 },
	});
}

/**
 * T46 — resize one column by id, from the edge the user actually sees.
 * Rendered width is the slot-anchored size override when present, else the
 * stored column width. Both are written together (the height of an override
 * is preserved), so the trailing divider and the keyboard chords keep moving
 * the same edge. Pure: unknown ids, non-finite dx and an unchanged width are
 * no-ops and the input is never mutated.
 */
export function resizedColumnWidth(layout: WorkspaceLayout, columnId: string, dx: number): WorkspaceLayout {
	if (!finite(dx)) return layout;
	const index = layout.columns.findIndex((column) => column.id === columnId);
	if (index < 0) return layout;
	const column = layout.columns[index]!;
	const anchor = column.windows[0] ?? column.slots?.[0]?.[0] ?? null;
	const override = anchor ? layout.sizes?.[anchor] : undefined;
	const overrideWidth = override?.width;
	const floor = isFilesStripColumn(column) ? FILE_COLUMN_MIN_WIDTH : MIN_COLUMN_WIDTH;
	const renderedWidth = finite(overrideWidth) ? overrideWidth
		: finite(column.width) ? column.width : floor;
	const width = Math.max(floor, renderedWidth + dx);
	if (width === renderedWidth) return layout;
	const columns = layout.columns.map((candidate, at) => at === index ? { ...candidate, width } : candidate);
	const sizes = anchor ? { ...layout.sizes, [anchor]: { ...override, width } } : layout.sizes;
	return { ...layout, columns, ...(sizes !== layout.sizes ? { sizes } : {}) };
}

/** T46: resize the rightmost column, including a lone one. */
export function resizeLastColumn(layout: WorkspaceLayout, dx: number): WorkspaceLayout {
	const last = layout.columns[layout.columns.length - 1];
	return last ? resizedColumnWidth(layout, last.id, dx) : layout;
}

/** T46: the host splitter resizes the rightmost MAIN column (not a trailing
 *  files strip). When every column is a strip, or there is only one column,
 *  that column is the target. `dx > 0` grows it. */
export function resizeMainColumn(layout: WorkspaceLayout, dx: number): WorkspaceLayout {
	const main = layout.columns.filter((column) => !isFilesStripColumn(column));
	const target = main[main.length - 1] ?? layout.columns[layout.columns.length - 1];
	return target ? resizedColumnWidth(layout, target.id, dx) : layout;
}

/** T46: which window a resize chord targets. The focused window when it is
 *  docked, else the first docked window. A floating focused id is never a
 *  resize target, so the chords work before the user clicks a lone window. */
export function resizeTargetId(layout: WorkspaceLayout): string | null {
	const focused = layout.focusedId;
	if (focused && slotContaining(layout, focused)) return focused;
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) if (slot[0]) return slot[0];
	}
	return null;
}

/** T34: a divider drag grows/shrinks ONLY the column on its left. There is no
 *  pair-sum preservation and no screen-width cap — the tiling row simply
 *  scrolls when a column is wider than the host. The left neighbour stops at
 *  MIN_COLUMN_WIDTH (280); every other column keeps its width verbatim. */
export function resizeColumns(columns: readonly WorkspaceColumn[], dividerIndex: number, dx: number): WorkspaceColumn[] {
	const next = copyColumns(columns);
	if (dividerIndex < 0 || dividerIndex >= next.length - 1 || !finite(dx)) return next;
	const left = next[dividerIndex]!;
	left.width = Math.max(MIN_COLUMN_WIDTH, left.width + dx);
	return next;
}

/** T34: nudge the focused window's width/height by `delta*` (the keyboard
 *  rows use ±40), clamped at 200×120. Docked windows keep the override in
 *  `sizes`, keyed by the SLOT'S ANCHOR (its top id) so a tabbed slot resizes
 *  as one unit: `width` means the column width, `height` that slot's height.
 *  A pure layout has no slot height, so the DOM-owning caller passes the
 *  measured height as `slotHeight` for the first nudge; later ones accumulate
 *  from the stored override. Floating windows change their frame directly — a
 *  workspace-owned frame is never re-clamped against the viewport. Non-finite
 *  deltas are a no-op. */
export function sizeWindow(
	layout: WorkspaceLayout,
	id: string,
	deltaWidth: number,
	deltaHeight: number,
	slotHeight?: number,
): WorkspaceLayout {
	if (!finite(deltaWidth) || !finite(deltaHeight) || (deltaWidth === 0 && deltaHeight === 0)) return layout;

	const floating = layout.floating[id];
	if (floating) {
		const next: Frame = { ...floating };
		if (deltaWidth !== 0) next.width = Math.max(MIN_WINDOW_WIDTH, floating.width + deltaWidth);
		if (deltaHeight !== 0) next.height = Math.max(MIN_WINDOW_HEIGHT, floating.height + deltaHeight);
		if (next.width === floating.width && next.height === floating.height) return layout;
		return { ...layout, floating: { ...layout.floating, [id]: next } };
	}

	let anchor: string | null = null;
	let columnWidth = MIN_COLUMN_WIDTH;
	for (const column of layout.columns) {
		for (const slot of slotsOf(column)) {
			if (!slot.includes(id)) continue;
			anchor = slot[0]!;
			columnWidth = column.width;
			break;
		}
		if (anchor) break;
	}
	if (!anchor) return layout;

	const previous: WindowSize = layout.sizes?.[anchor] ?? {};
	const next: WindowSize = { ...previous };
	if (deltaWidth !== 0) {
		// The first width nudge establishes the override at the column's
		// current width; later ones accumulate from the stored value.
		const oldWidth = finite(previous.width) ? previous.width : columnWidth;
		next.width = Math.max(MIN_WINDOW_WIDTH, oldWidth + deltaWidth);
	}
	if (deltaHeight !== 0) {
		// Seed the first nudge from the slot's measured height so a normal flex
		// tile grows from what the user sees instead of collapsing to the floor.
		const measured = finite(slotHeight) && slotHeight > 0 ? slotHeight : MIN_WINDOW_HEIGHT;
		const oldHeight = finite(previous.height) ? previous.height : measured;
		next.height = Math.max(MIN_WINDOW_HEIGHT, oldHeight + deltaHeight);
	}
	if (next.width === previous.width && next.height === previous.height) return layout;
	return { ...layout, sizes: { ...layout.sizes, [anchor]: next } };
}

/** T34/T47: equal-split reset. Clears every per-window override. Strip columns
 *  are pinned back to `FILES_STRIP_WIDTH` (220) and skipped in the split; the
 *  remaining host width is divided equally over the other columns, each with a
 *  280 floor. Floating frames, focus, collapse and z-order are untouched; a
 *  layout with no columns (or a non-finite host width) is returned unchanged. */
export function resetSizes(layout: WorkspaceLayout, hostWidth: number): WorkspaceLayout {
	if (!layout.columns.length || !finite(hostWidth)) return layout;
	const stripCount = layout.columns.filter((column) => isFilesStripColumn(column)).length;
	const hostCount = layout.columns.length - stripCount;
	// A strip's own size entry is cleared with every other override above; we
	// pin it directly through the column width instead of re-adding one.
	const width = hostCount > 0
		? Math.max(MIN_COLUMN_WIDTH, Math.floor((hostWidth - stripCount * FILES_STRIP_WIDTH) / hostCount))
		: MIN_COLUMN_WIDTH;
	const columns = layout.columns.map((column) => isFilesStripColumn(column)
		? { ...column, width: FILES_STRIP_WIDTH }
		: { ...column, width });
	return {
		columns,
		floating: layout.floating,
		focusedId: layout.focusedId,
		collapsed: layout.collapsed,
		...(layout.zOrder ? { zOrder: layout.zOrder } : {}),
		...(layout.activeTab ? { activeTab: layout.activeTab } : {}),
	};
}

/** Reorder within a column or drop into another one; empty columns are pruned. */
export function moveWindow(columns: readonly WorkspaceColumn[], id: string, toColumnId: string, toIndex: number): WorkspaceColumn[] {
	const next = copyColumns(columns);
	if (!next.some((column) => column.id === toColumnId)) return next;
	for (const column of next) {
		const slots = slotsOf(column).map((slot) => slot.filter((window) => window !== id)).filter((slot) => slot.length);
		column.slots = slots;
		column.windows = slots.map((slot) => slot[0]!);
	}
	const target = next.find((column) => column.id === toColumnId)!;
	const slots = slotsOf(target).map((slot) => [...slot]);
	slots.splice(clampIndex(toIndex, slots.length), 0, [id]);
	target.slots = slots;
	target.windows = slots.map((slot) => slot[0]!);
	return next.filter((column) => slotsOf(column).length > 0);
}

/** T28 seam: put `childId` in a fresh column immediately right of the one
 *  holding `parentId`, with the child at its top. The parent is never moved. */
export function dockBesideWindow(layout: WorkspaceLayout, childId: string, parentId: string): WorkspaceLayout {
	const parent = layout.columns.find((column) => slotsOf(column).some((slot) => slot.includes(parentId)));
	if (!parent) return dockWindow(layout, childId, "right");
	const parentColumnId = parent.id;
	const next = removeId(layout, childId);
	if (!next.columns.some((column) => column.id === parentColumnId)) return dockWindow(layout, childId, "right");
	const child: WorkspaceColumn = {
		id: uniqueColumnId(next.columns, slug(childId)),
		width: DEFAULT_COLUMN_WIDTH,
		slots: [[childId]],
		windows: [childId],
	};
	const columns = copyColumns(next.columns);
	columns.splice(columns.findIndex((column) => column.id === parentColumnId) + 1, 0, child);
	return {
		...next,
		columns: columns.filter((column) => slotsOf(column).length > 0),
		focusedId: childId,
		collapsed: { ...next.collapsed, [childId]: false },
	};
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
 *  bad frames, non-positive widths, later duplicate placements and dangling
 *  focus/collapse/size entries are dropped; a partial record still yields a
 *  valid (empty-ish) layout. Legacy `windows` become one-member `slots`. A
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
			const source: unknown[] = Array.isArray(rawColumn.slots) && rawColumn.slots.length
				? rawColumn.slots
				: Array.isArray(rawColumn.windows) ? rawColumn.windows.map((id) => [id]) : [];
			// T47: a files strip keeps a narrow (>=200) width on reload;
			// ordinary columns still floor at 280. Recognise both slot and
			// legacy window representations. Duplicate strip ids are already
			// dropped by the `seenWindows` check below.
			const strip = source.some((rawSlot) => Array.isArray(rawSlot) && rawSlot.includes(FILES_WINDOW_ID));
			const floor = strip ? FILE_COLUMN_MIN_WIDTH : MIN_COLUMN_WIDTH;
			const width = finite(rawColumn.width) && rawColumn.width >= floor ? rawColumn.width : floor;
			const slots: string[][] = [];
			for (const rawSlot of source) {
				if (!Array.isArray(rawSlot)) continue;
				const slot: string[] = [];
				for (const id of rawSlot) {
					if (typeof id !== "string" || !validWindowId(id, allowed) || seenWindows.has(id)) continue;
					seenWindows.add(id);
					slot.push(id);
				}
				if (slot.length) slots.push(slot);
			}
			if (!slots.length) continue;
			seenColumns.add(rawColumn.id);
			columns.push({ id: rawColumn.id, width, slots, windows: slots.map((slot) => slot[0]!) });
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
	let sizes: Record<string, WindowSize> | undefined;
	if (isRecord(value.sizes)) {
		const parsed: Record<string, WindowSize> = {};
		for (const [id, rawSize] of Object.entries(value.sizes)) {
			if (!seenWindows.has(id) || !isRecord(rawSize)) continue;
			const size: WindowSize = {};
			if (finite(rawSize.width)) size.width = rawSize.width;
			if (finite(rawSize.height)) size.height = rawSize.height;
			if (Object.keys(size).length) parsed[id] = size;
		}
		if (Object.keys(parsed).length) sizes = parsed;
	}
	let zOrder: string[] | undefined;
	if (Array.isArray(value.zOrder)) {
		const order: string[] = [];
		for (const id of value.zOrder) {
			if (typeof id !== "string" || !seenWindows.has(id) || order.includes(id)) continue;
			order.push(id);
		}
		if (order.length) zOrder = order;
	}
	let activeTab: Record<string, string> | undefined;
	if (isRecord(value.activeTab)) {
		const parsed: Record<string, string> = {};
		for (const [anchor, active] of Object.entries(value.activeTab)) {
			if (typeof active !== "string" || Object.hasOwn(parsed, anchor)) continue;
			const slot = columns.flatMap((column) => slotsOf(column)).find((entry) => entry[0] === anchor);
			if (!slot || !slot.includes(active) || active === anchor) continue;
			parsed[anchor] = active;
		}
		if (Object.keys(parsed).length) activeTab = parsed;
	}
	const focus = value.focusedId;
	const focusedId = typeof focus === "string" && seenWindows.has(focus) ? focus : null;
	const result: WorkspaceLayout = {
		columns, floating, focusedId, collapsed,
		...(sizes ? { sizes } : {}),
		...(zOrder ? { zOrder } : {}),
		...(activeTab ? { activeTab } : {}),
	};
	// The dedupe above must leave exactly one slot per window. Defensive load
	// repair: reject a record that somehow still breaks the invariant rather
	// than letting a corrupt layout reach the app.
	return hasDuplicateWindows(result) ? null : result;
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
