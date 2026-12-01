"use client";

/**
 * 03-T125 — the connected study-space shell. One persisted `StudySpaceState`
 * (under the single `lh.studyspace.v1` key) drives the Files panel and the
 * scrolling tile strip. All layout rules live in the pure core module; this
 * file only wires library data, browser state, persistence and shortcuts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	actionForBinding,
	ASK_ABOUT_EVENT,
	blocksToMarkdown,
	canonicalShortcutActive,
	loadShortcutOverrides,
	FOLLOW_UP_MAX_DEPTH,
	followUpDepth,
	followUpOpenAction,
	followUpTitle,
	gridKeyFor,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
	isTypingSafeWorkspaceBinding,
	makeTileId,
	FALLBACK_STRIP_WIDTH,
	nearestChatTile,
	newColumnPlacement,
	openFileOptions,
	parseAskAboutDetail,
	readStudySpace,
	readingOrder,
	rowPageScroll,
	rowPagingIndex,
	rowsOf,
	STUDY_SPACE_STORAGE_KEY,
	studySpaceActionForWorkspace,
	studySpaceReducer,
	studySpaceShortcutAction,
	studySpaceShortcutForBinding,
	shouldClaimStudySpaceShortcut,
	visibleContext,
	writeStudySpace,
	activeWorkflow,
	parseWorkflowState,
	readWorkflowState,
	workflowReducer,
	WORKFLOW_STORAGE_KEY,
	writeWorkflowState,
	zoomStepFromPinch,
	columnTileIds,
	groupForTile,
	rowForTile,
	contextMoveAction,
	resizePaneActionForEvent,
	resolveWorkspaceShortcut,
	mergeNearestAction,
	eventBinding,
	paneGeometry,
	paneKeyActionFor,
	paneScaleActionForEvent,
	type AskAboutDetail,
	type Column,
	type FileEntry,
	type KeyAction,
	type Library,
	type OpenTileOptions,
	type PaneRect,
	type PaneState,
	type ShortcutId,
	type StudySpaceAction,
	type StudySpaceApi,
	type StudySpaceState,
	type TileRef,
	type WorkflowAction,
	type WorkflowState,
	type WorkflowZoom,
} from "@/src/core";
import { FilePlus2Icon, KeyboardIcon, LayoutGridIcon, MessageSquarePlusIcon } from "lucide-react";
import { useLibrary } from "@/components/study/subject-panel";
import { useServerEvent } from "@/components/server-events";
import { clearOpeningPrompt } from "@/components/opening-prompt";
import { SessionStarter } from "@/components/start-session";
import { FILES_DEFAULT_WIDTH, FilesPanel, type FilesPanelState } from "./files-panel";
import type { NoteDocument, NoteSearchResult } from "@/src/core/study-space/note-search.ts";
import type { NoteTemplate } from "@/src/core/study-space/note-templates.ts";
import { isMarkdownMaterial, loadNoteText } from "@/lib/note-text.ts";
import { createIdleWriter } from "@/lib/idle-write.ts";
import { StudySpaceProvider } from "./tile-registry.tsx";
import { TileStrip } from "./tile-strip.tsx";
import type { DragDescriptor } from "./tile-strip.tsx";
import { Overview } from "./overview.tsx";
import { ShortcutGallery } from "./shortcut-gallery.tsx";
import { isShortcutRecording } from "./shortcut-capture.ts";
import { dinoOwnsKeyEvent } from "@/components/today/widgets/key-ownership.ts";
import { WorkflowSwitcher } from "./workflow-switcher.tsx";
import "./tiles/placeholder-tile.tsx";
// T129 — the Markdown note tile replaces the "note" placeholder. Imported last
// so last-registration-wins hands the kind to this renderer in every bundle.
import { NOTE_SAVE_REQUEST_EVENT } from "./tiles/note-tile.tsx";
import noteStyles from "./tiles/note-tile.module.css";
// T130: the real chat renderer registers at module load; placeholder first,
// this import last, so last-registration-wins installs ChatTile for "chat".
import "./tiles/chat-tile.tsx";
import "./tiles/pdf-tile.tsx";
import "./tiles/slides-tile.tsx";
import styles from "./study-space.module.css";

export { STUDY_SPACE_STORAGE_KEY, WORKFLOW_STORAGE_KEY };

/** The three zoom stages, shared by Ctrl+O and the toolbar button. */
export const NEXT_ZOOM: Readonly<Record<WorkflowZoom, WorkflowZoom>> = {
	grid: "overview",
	overview: "workflows",
	workflows: "grid",
};
export const ZOOM_BUTTON_TITLE: Readonly<Record<WorkflowZoom, string>> = {
	grid: "Overview",
	overview: "All workflows",
	workflows: "Back to grid",
};

export function nextWorkflowZoom(zoom: WorkflowZoom): WorkflowZoom {
	return NEXT_ZOOM[zoom];
}

export function workflowZoomTitle(zoom: WorkflowZoom): string {
	return ZOOM_BUTTON_TITLE[zoom];
}

const isWorkflowState = (value: StudySpaceState | WorkflowState): value is WorkflowState =>
	Boolean(value) && Array.isArray((value as WorkflowState).workflows);

const isTypingTarget = (target: EventTarget | null): boolean => {
	const element = target as HTMLElement | null;
	if (!element || typeof element.tagName !== "string") return false;
	const tag = element.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return element.isContentEditable || element.getAttribute("contenteditable") === "true";
};

/**
 * The `open` reducer derives its new `col-N` id internally; mirror that rule so
 * a follow-up `moveColumn` can target the column that was just created (the
 * reducer itself stays untouched). Used only for the "nothing focused" case,
 * where `newColumn` without a `columnId` lands at the strip end.
 */
function nextChatColumnId(columns: readonly Column[]): string {
	let max = 0;
	for (const column of columns) {
		const match = /^col-(\d+)$/.exec(column.id);
		if (match) max = Math.max(max, Number(match[1]));
	}
	let candidate = `col-${max + 1}`;
	const used = new Set(columns.map((column) => column.id));
	while (used.has(candidate)) candidate = `col-${max + 1}-${candidate.length}`;
	return candidate;
}

/** FIX D — Alt+= / Alt+- step the focused pane's scale; Alt+Arrow cycles its
 *  anchor. Registry/override/typing-guard resolution lives in the pure core
 *  helper; the shell only claims the event and dispatches the reducer action. */
function handlePaneScaleKeyDown(
	event: KeyboardEvent,
	dispatch: (action: StudySpaceAction) => void,
): boolean {
	const action = paneScaleActionForEvent(event, isTypingTarget(event.target));
	if (!action) return false;
	event.preventDefault();
	event.stopPropagation();
	dispatch(action as StudySpaceAction);
	return true;
}

/** FIX SHORTCUTS — try the one canonical map before any legacy/gallery path. */
function resolveCanonicalShortcut(
	event: KeyboardEvent,
	grid: StudySpaceState,
	overrides = loadShortcutOverrides(),
): StudySpaceAction | null {
	const binding = eventBinding(event);
	// A rebound gallery card owns its new chord; its old chord is released.
	if (!canonicalShortcutActive(binding, overrides)) return null;
	const focusedId = grid.focusedTileId;
	const merge = mergeNearestAction(grid);
	const home = focusedId ? groupForTile(grid, focusedId) : undefined;
	return resolveWorkspaceShortcut(binding, {
		scale: grid.pane?.tileId === focusedId ? grid.pane.scale : "tabbed",
		focused: Boolean(focusedId),
		typing: isTypingTarget(event.target),
	}, {
		focusedId,
		nearestId: merge && "ontoId" in merge ? merge.ontoId : null,
		quarter: focusedId && grid.quarter?.tileId === focusedId ? grid.quarter.quadrant : null,
		stacked: Boolean(focusedId && grid.columns.some((column) =>
			column.groups.length > 1 && columnTileIds(column).includes(focusedId))),
		groupId: home?.group.id,
		tabIds: home?.group.tabIds,
		activeTabId: home?.group.activeTabId,
	});
}

/**
 * FIX SHORTCUTS — claim regular workspace registry chords in the capture layer.
 * They used to rely solely on the global bubble dispatcher; a surfaced layer or
 * another capture handler could stop the event and the chord silently died.
 * Claiming here routes through the same window-event seam the mounted surface
 * already listens to, so the action is applied exactly once.
 */
function claimRegistryWorkspaceShortcut(event: KeyboardEvent): boolean {
	const binding = eventBinding(event);
	const action = actionForBinding(binding);
	if (!action?.startsWith("ws-")) return false;
	if (isTypingTarget(event.target) && !isTypingSafeWorkspaceBinding(binding, action)) return false;
	event.preventDefault();
	event.stopPropagation();
	// Creation must not fire repeatedly while the key is held down.
	if (event.repeat && (action === "ws-new-chat" || action === "ws-new-note")) return true;
	window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
	return true;
}

/** The one capture-phase keyboard handler for the v2 root state. */
export function handleWorkflowKeyDown(
	event: KeyboardEvent,
	current: WorkflowState,
	dispatch: (action: WorkflowAction) => void,
	options?: KeyHandlerOptions,
): void {
	// T181: the Dino tile publishes focus/hover ownership before this earlier
	// window capture listener runs, so its plain arrows are never consumed by
	// the grid's focus walk. Modified chords still belong to this handler.
	if (dinoOwnsKeyEvent(event)) return;
	if (options?.recording) return;
	// Fullscreen exit is checked BEFORE the typing guard: inside a fullscreen
	// note/chat the focus is a textarea/contenteditable, which used to swallow
	// Escape. Other typing layers stay owned by their own handlers.
	if (event.key === "Escape" && !options?.galleryOpen) {
		const inFullscreen = activeWorkflow(current).grid.fullscreenTileId;
		if (inFullscreen) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: { type: "setFullscreen", id: null } });
			return;
		}
	}
	if (handlePaneScaleKeyDown(event, (action) => dispatch({ type: "grid", action }))) return;
	const grid = activeWorkflow(current).grid;
	const canonical = resolveCanonicalShortcut(event, grid);
	if (canonical && !event.repeat) {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "grid", action: canonical });
		return;
	}
	if (isTypingTarget(event.target)) return;
	// FIX SHORTCUTS — Ctrl+Alt+Arrow moves, Ctrl+Shift+Arrow resizes. These are
	// checked before gallery claims so the new scheme owns the chords that used
	// to switch workflows (Ctrl+Alt+Left/Right).
	const resize = resizePaneActionForEvent(event);
	if (resize) {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "grid", action: resize });
		return;
	}
	const move = contextMoveAction(grid, event);
	if (move) {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "grid", action: move });
		return;
	}
	// FIX D — every claimed gallery chord is reachable in v2 too (the v1
	// shell already did this; the workflow handler did not).
	const shortcutId = studySpaceShortcutForBinding(eventBinding(event));
	if (shortcutId && shouldClaimStudySpaceShortcut(shortcutId, grid)) {
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat && shortcutId === "ws-merge-nearest") return;
		if (shortcutId === "ws-gallery") options?.onGalleryToggle?.();
		else {
			const action = studySpaceShortcutAction(shortcutId, grid);
			if (action) dispatch({ type: "grid", action });
		}
		return;
	}
	if (claimRegistryWorkspaceShortcut(event)) return;
	const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
	const mod = event.ctrlKey || event.metaKey;
	// Hyprland-style: plain arrows move focus between windows, as long as the
	// event did not originate inside a tile that owns arrow keys (PDF/chat).
	if (current.zoom === "grid" && !mod && !event.altKey && !event.shiftKey
		&& !(event.target as Element | null)?.closest("[data-tile-id], [data-tile-scroll]")) {
		const focusKey = gridKeyFor(key, false);
		if (focusKey) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: focusKey.axis === "row"
				? { type: "moveFocusRow", direction: focusKey.direction }
				: { type: "moveFocus", direction: focusKey.direction } });
			return;
		}
	}
	if (current.zoom === "overview" && !mod && !event.altKey && !event.shiftKey) {
		const overviewKey = gridKeyFor(key, false);
		if (overviewKey) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: overviewKey.axis === "row"
				? { type: "moveFocusRow", direction: overviewKey.direction }
				: { type: "moveFocus", direction: overviewKey.direction } });
			return;
		}
		if (key === "enter" && grid.focusedTileId) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: { type: "focus", id: grid.focusedTileId } });
			dispatch({ type: "setZoom", zoom: "grid" });
			return;
		}
		if (key === "delete" && grid.focusedTileId) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: { type: "close", id: grid.focusedTileId } });
			return;
		}
	}
	// FIX D — leave Mod+Shift+↑/↓ to ws-move-up/down (within-column moves);
	// cross-row moves ride ws-row-move-* on Mod+Shift+PgUp/PgDn.
	if (mod && !event.altKey && (!event.shiftKey || key === "arrowleft" || key === "arrowright")) {
		const gridKey = gridKeyFor(key, event.shiftKey);
		if (gridKey) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "grid", action: gridKey.axis === "row"
				? (gridKey.move
					? { type: "moveFocusedTileRow", direction: gridKey.direction }
					: { type: "moveFocusRow", direction: gridKey.direction })
				: (gridKey.move
					? { type: "moveFocusedColumn", direction: gridKey.direction }
					: { type: "moveFocus", direction: gridKey.direction }) });
			return;
		}
	}
	if (mod && !event.shiftKey && !event.altKey && key === "r") {
		event.preventDefault();
		event.stopPropagation();
		const focused = grid.focusedTileId;
		const column = focused ? grid.columns.find((candidate) => columnTileIds(candidate).includes(focused)) : undefined;
		if (column) dispatch({ type: "grid", action: { type: "cycleWidth", columnId: column.id } });
		return;
	}
	if (mod && !event.shiftKey && !event.altKey && key === "o") {
		event.preventDefault();
		event.stopPropagation();
		// Ctrl+O keeps its toggle: a second press from overview opens the
		// workflow switcher; a third returns to the grid.
		dispatch({ type: "setZoom", zoom: NEXT_ZOOM[current.zoom] });
		return;
	}
	if (event.key === "Escape" && current.zoom !== "grid") dispatch({ type: "zoomIn" });
}

type KeyHandlerOptions = {
	galleryOpen?: boolean;
	onGalleryToggle?: () => void;
	recording?: boolean;
};

/** Pure key handling for the owned chords, gallery recording and overview
 *  navigation. A v2 root state is delegated to `handleWorkflowKeyDown`. */
export function handleStudySpaceKeyDown(
	event: KeyboardEvent,
	current: StudySpaceState,
	dispatch: (action: StudySpaceAction) => void,
	options?: KeyHandlerOptions,
): void;
export function handleStudySpaceKeyDown(
	event: KeyboardEvent,
	current: WorkflowState,
	dispatch: (action: WorkflowAction) => void,
	options?: KeyHandlerOptions,
): void;
export function handleStudySpaceKeyDown(
	event: KeyboardEvent,
	current: StudySpaceState | WorkflowState,
	dispatch: (action: any) => void,
	options: KeyHandlerOptions = {},
): void {
	// T181: same ownership bail-out as the workflow path — this is the window
	// capture listener mounted before the Dino widget's own listener.
	if (dinoOwnsKeyEvent(event)) return;
	// Review 2 — while the gallery records a new combo its own window capture
	// listener owns every chord. The shell registered first, so without this
	// flag it would claim the OLD action before the gallery can stopPropagation.
	if (options.recording) return;
	if (isWorkflowState(current)) {
		handleWorkflowKeyDown(event, current, (action) => dispatch(action), options);
		return;
	}
	// Review 5 — fullscreen Esc is handled BEFORE the typing guard: inside a
	// fullscreen note/chat the focus is a textarea/contenteditable, which used
	// to swallow Escape entirely. The gallery still owns Esc while it is open.
	if (event.key === "Escape" && current.fullscreenTileId && !options.galleryOpen) {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "setFullscreen", id: null });
		return;
	}
	if (handlePaneScaleKeyDown(event, dispatch)) return;
	const canonical = resolveCanonicalShortcut(event, current);
	if (canonical && !event.repeat) {
		event.preventDefault();
		event.stopPropagation();
		dispatch(canonical);
		return;
	}
	if (isTypingTarget(event.target)) return;
	const resize = resizePaneActionForEvent(event);
	if (resize) { event.preventDefault(); event.stopPropagation(); dispatch(resize); return; }
	const move = contextMoveAction(current, event);
	if (move) { event.preventDefault(); event.stopPropagation(); dispatch(move); return; }
	const mod = event.ctrlKey || event.metaKey;
	const key = event.key.toLowerCase();
	if (!current.overviewOpen && !mod && !event.altKey && !event.shiftKey
		&& !(event.target as Element | null)?.closest("[data-tile-id], [data-tile-scroll]")) {
		const focusKey = gridKeyFor(key, false);
		if (focusKey) {
			event.preventDefault();
			event.stopPropagation();
			dispatch(focusKey.axis === "row"
				? { type: "moveFocusRow", direction: focusKey.direction }
				: { type: "moveFocus", direction: focusKey.direction });
			return;
		}
	}
	// The study space CLAIMS its own tiling chords in capture phase, so the
	// global registry never sees them. Legacy bindings elsewhere stay intact.
	const shortcutId = studySpaceShortcutForBinding(eventBinding(event));
	if (shortcutId && shouldClaimStudySpaceShortcut(shortcutId, current)) {
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat && shortcutId === "ws-merge-nearest") return;
		if (shortcutId === "ws-gallery") options.onGalleryToggle?.();
		else {
			const action = studySpaceShortcutAction(shortcutId, current);
			if (action) dispatch(action);
		}
		return;
	}
	if (claimRegistryWorkspaceShortcut(event)) return;
	// While the overview is open, plain arrows walk cards, Enter zooms in and
	// Delete closes the focused tile. These stay in this ONE capture listener.
	if (current.overviewOpen && !mod && !event.altKey) {
		if (key === "arrowleft" || key === "arrowright") {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "moveFocus", direction: key === "arrowleft" ? -1 : 1 });
			return;
		}
		if (key === "enter" && current.focusedTileId) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "focus", id: current.focusedTileId });
			dispatch({ type: "setOverview", open: false });
			return;
		}
		if (key === "delete" && current.focusedTileId) {
			event.preventDefault();
			event.stopPropagation();
			dispatch({ type: "close", id: current.focusedTileId });
			return;
		}
	}
	if (mod && !event.altKey && (key === "arrowleft" || key === "arrowright")) {
		event.preventDefault();
		event.stopPropagation();
		const direction = key === "arrowleft" ? -1 : 1;
		dispatch(event.shiftKey ? { type: "moveFocusedColumn", direction } : { type: "moveFocus", direction });
		return;
	}
	if (mod && !event.shiftKey && !event.altKey && key === "r") {
		event.preventDefault();
		event.stopPropagation();
		const focused = current.focusedTileId;
		const column = focused ? current.columns.find((candidate) => columnTileIds(candidate).includes(focused)) : undefined;
		if (column) dispatch({ type: "cycleWidth", columnId: column.id });
		return;
	}
	if (mod && !event.shiftKey && !event.altKey && key === "o") {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "setOverview", open: !current.overviewOpen });
		return;
	}
	// Esc closes the overview but stays a bubble event: only the four chords
	// above are consumed here, so other dialogs/menus can still see Escape.
	if (event.key === "Escape" && current.overviewOpen) {
		dispatch({ type: "setOverview", open: false });
	}
}

/** Options for opening a subject-scoped chat tile. Mirrors file-open options. */
export interface OpenChatOptions {
	newColumn?: boolean;
	focus?: boolean;
	/** Column to insert a new column to the right of (chat action). */
	columnId?: string;
	/** Ignore a pending Files-rail column so an explicit `columnId` always wins. */
	ignorePendingColumn?: boolean;
	/** Move a newly created column to the strip start (nothing focused). */
	atStart?: boolean;
}

export interface StudySpaceViewProps {
	library: Library;
	/** v1 embedders pass a grid; v2 passes the workflow root. */
	state: StudySpaceState | WorkflowState;
	filesPanel: FilesPanelState;
	dragging: DragDescriptor | null;
	pendingColumnId: string | null;
	/** Subject used by the header's "New chat" button (first library subject). */
	defaultSubjectId?: string | null;
	/** Muted, non-blocking status for a failed chat creation. */
	chatError?: string | null;
	onOpenFile: (entry: FileEntry, opts?: { newColumn?: boolean; focus?: boolean }) => void;
	onNewNote: (subjectId: string) => void;
	/** FIX B2 — note search / backlinks data. */
	notes?: NoteDocument[];
	userTemplates?: NoteTemplate[];
	onNoteSearch?: (query: string) => Promise<NoteSearchResult[]>;
	/** Opens a Workspace chat tile; the subject is only a tile hint, never a
	 *  placement — the chat infers its own subject from the open tiles + query. */
	onOpenChat: (subjectId: string | undefined, opts?: OpenChatOptions) => void;
	/** Toolbar "Add chat": a new chat column beside the focused tile. */
	onAddChat?: () => void;
	onFocusColumn: (id: string) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onDispatch: (action: StudySpaceAction) => void;
	/** v2 root dispatcher; optional for v1 embedders. */
	onWorkflowDispatch?: (action: WorkflowAction) => void;
	onDraggingChange: (next: DragDescriptor | null) => void;
	/** Chat tiles call this with the parent tile id and the captured selection. */
	onFollowUp?: (parentTileId: string, selection: string) => void;
	/** T158 — the gallery overlay is view state; the shell owns the toggle. */
	galleryOpen?: boolean;
	onGalleryOpenChange?: (open: boolean) => void;
	/** Clicking a gallery card runs the action on the focused window. */
	onRunShortcut?: (id: ShortcutId) => void;
}

/** Pure shell: no hooks, no router, no browser access beyond the strip itself. */
export function StudySpaceView({
	library,
	state,
	filesPanel,
	dragging,
	pendingColumnId,
	defaultSubjectId,
	chatError,
	onOpenFile,
	onNewNote,
	notes,
	userTemplates,
	onNoteSearch,
	onOpenChat,
	onAddChat,
	onFollowUp,
	onFocusColumn,
	onSetState,
	onOpenTile,
	onDispatch,
	onWorkflowDispatch,
	onDraggingChange,
	galleryOpen = false,
	onGalleryOpenChange,
	onRunShortcut,
}: StudySpaceViewProps) {
	const rootState = isWorkflowState(state) ? state : undefined;
	const active = rootState ? activeWorkflow(rootState) : undefined;
	const grid: StudySpaceState = active ? active.grid : state as StudySpaceState;
	const zoom: WorkflowZoom = rootState?.zoom ?? (grid.overviewOpen ? "overview" : "grid");
	const activeName = active?.name ?? "Workflow 1";
	/** Every v2 gesture ends in a root action; v1 embedders keep their seam. */
	const dispatchRoot = useCallback((action: WorkflowAction) => {
		if (onWorkflowDispatch) onWorkflowDispatch(action);
		else if (action.type === "grid") onDispatch(action.action);
		else if (action.type === "setZoom") onDispatch({ type: "setOverview", open: action.zoom === "overview" });
		else if (action.type === "zoomOut") onDispatch({ type: "setOverview", open: true });
		else if (action.type === "zoomIn") onDispatch({ type: "setOverview", open: false });
	}, [onWorkflowDispatch, onDispatch]);
	const cycleZoom = useCallback(() => dispatchRoot({ type: "setZoom", zoom: NEXT_ZOOM[zoom] }), [dispatchRoot, zoom]);
	/** The shell's close seam owns the guard; this just routes through it. */
	const requestCloseTile = useCallback((id: string) => onDispatch({ type: "close", id }), [onDispatch]);
	// PERF — a stable api object identity: every useStudySpace() consumer used to
	// re-render on ANY shell state change (focus, drag, resize, files query).
	const orderedTiles = useMemo(
		() => readingOrder(grid).map((id) => grid.tiles[id]!).filter((tile): tile is TileRef => Boolean(tile)),
		[grid],
	);
	const focusTile = useCallback((id: string) => onDispatch({ type: "focus", id }), [onDispatch]);
	const contextOf = useCallback(() => visibleContext(grid), [grid]);
	const api = useMemo<StudySpaceApi>(() => ({
		tiles: orderedTiles,
		openTile: onOpenTile,
		closeTile: requestCloseTile,
		focusTile,
		visibleContext: contextOf,
		followUp: onFollowUp,
	}), [orderedTiles, onOpenTile, requestCloseTile, focusTile, contextOf, onFollowUp]);
	const stripPaneRef = useRef<HTMLDivElement | null>(null);
	// 02-T141 — one authoritative visible-strip width, shared by the strip and
	// the overview so their column widths (fillStripWidths) always agree.
	const [stripWidth, setStripWidth] = useState(FALLBACK_STRIP_WIDTH);
	useEffect(() => {
		const measure = () => {
			const strip = stripPaneRef.current?.querySelector<HTMLElement>('[data-testid="study-strip"]');
			if (!strip) return;
			const cs = getComputedStyle(strip);
			const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
			setStripWidth(strip.clientWidth ? strip.clientWidth - pad : FALLBACK_STRIP_WIDTH);
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const pane = stripPaneRef.current;
		if (!pane) return;
		// Watch the strip itself as well as the pane: with workflow rows the strip
		// lays out after the first measure (it was read at ~280px and never again),
		// which squeezed every column to the 240px floor.
		const observer = new ResizeObserver(measure);
		observer.observe(pane);
		let watched: Element | null = null;
		const watchStrip = () => {
			const strip = pane.querySelector('[data-testid="study-strip"]');
			if (strip && strip !== watched) {
				if (watched) observer.unobserve(watched);
				observer.observe(strip);
				watched = strip;
				measure();
			}
		};
		watchStrip();
		const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(watchStrip);
		mutations?.observe(pane, { childList: true, subtree: true });
		return () => { observer.disconnect(); mutations?.disconnect(); };
	}, []);
	// FIX C — the pane overlay is positioned against the live workspace box,
	// using the same plain rect the pure `paneGeometry` rule takes.
	const [paneBox, setPaneBox] = useState<PaneRect>({ left: 0, top: 0, width: 0, height: 0 });
	useEffect(() => {
		const element = stripPaneRef.current;
		if (!element) return;
		const measure = () => {
			const rect = element.getBoundingClientRect();
			setPaneBox({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
		};
		measure();
		if (typeof ResizeObserver !== "undefined") {
			const observer = new ResizeObserver(measure);
			observer.observe(element);
			return () => observer.disconnect();
		}
		if (typeof window !== "undefined") {
			window.addEventListener("resize", measure);
			return () => window.removeEventListener("resize", measure);
		}
	}, []);
	// Trackpad pinch is a ctrl+wheel on the strip pane; one zoom step per 80
	// accumulated pixels. A fired step is consumed so the browser does not zoom.
	const pinchAccumulator = useRef(0);
	useEffect(() => {
		const pane = stripPaneRef.current;
		if (!pane) return;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
			// A pinch over a tile is that tile's own zoom (PDF/page/chat), not a
			// request to change the whole workspace zoom stage.
			const target = event.target as Element | null;
			if (target?.closest("[data-tile-id], [data-tile-scroll], [data-testid='tile-chat'], canvas")) {
				pinchAccumulator.current = 0;
				return;
			}
			const step = zoomStepFromPinch(event.deltaY, event.deltaMode, pinchAccumulator.current);
			pinchAccumulator.current = step.acc;
			if (!step.fired) return;
			event.preventDefault();
			dispatchRoot({ type: step.dir > 0 ? "zoomOut" : "zoomIn" });
		};
		pane.addEventListener("wheel", onWheel, { passive: false });
		return () => pane.removeEventListener("wheel", onWheel);
	}, [dispatchRoot]);
	// T134/T156 — keep the focused tile in view in BOTH axes: its own row strip
	// scrolls horizontally, the grid container scrolls vertically.
	useEffect(() => {
		if (!grid.focusedTileId) return;
		const pane = stripPaneRef.current;
		const tile = pane?.querySelector<HTMLElement>(`[data-tile-id="${grid.focusedTileId}"]`);
		const strip = tile?.closest<HTMLElement>("[data-dnd-strip]");
		const scrollGrid = pane?.querySelector<HTMLElement>('[data-testid="study-grid"]');
		if (!tile || !strip) return;
		const left = tile.offsetLeft - strip.offsetLeft;
		const right = left + tile.offsetWidth;
		if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 16);
		else if (right > strip.scrollLeft + strip.clientWidth) {
			strip.scrollLeft = right - strip.clientWidth + 16;
		}
		if (scrollGrid && tile.offsetTop < scrollGrid.scrollTop) scrollGrid.scrollTop = tile.offsetTop;
		else if (scrollGrid && tile.offsetTop + tile.offsetHeight > scrollGrid.scrollTop + scrollGrid.clientHeight) {
			scrollGrid.scrollTop = tile.offsetTop + tile.offsetHeight - scrollGrid.clientHeight;
		}
	}, [grid.focusedTileId, grid.columns.length, grid.rows?.length]);
	// The toolbar's New note needs a subject: the focused tile's, else the first.
	const focused = grid.focusedTileId ? grid.tiles[grid.focusedTileId] : undefined;
	const noteSubjectId = focused?.subjectId ?? library.subjects[0]?.id;
	// The exported view is also used by embedders that do not pass `onAddChat`;
	// they still get a working button through the existing chat entry point.
	const chatSubjectId = focused?.subjectId ?? defaultSubjectId ?? library.subjects[0]?.id;
	// T158 — fullscreen is a VIEW, not a mutation: render only the focused
	// window's group/column from a copy. Exiting simply drops the copy, so the
	// original layout (widths, heights, tabs, scroll position) is restored.
	const fullscreenId = grid.fullscreenTileId && grid.tiles[grid.fullscreenTileId]
		&& !grid.floating?.[grid.fullscreenTileId] ? grid.fullscreenTileId : null;
	// FIX C — a pane scale is a VIEW of the focused window. The store keeps
	// every tab/column untouched, so cycling back to `tabbed` is a true undo.
	const paneState: PaneState | null = !fullscreenId && grid.pane && grid.tiles[grid.pane.tileId]
		? grid.pane : null;
	const paneRect = paneState
		? paneGeometry(paneState.scale, paneState.anchor, paneBox) : null;
	const visibleState: StudySpaceState = fullscreenId
		? {
			...grid,
			columns: grid.columns
				.filter((column) => columnTileIds(column).includes(fullscreenId))
				.map((column) => ({
					...column,
					// Only the focused WINDOW is visible. Its sibling tabs stay in
					// the untouched `grid`, so no tab bar can switch live state.
					groups: column.groups
						.filter((group) => group.tabIds.includes(fullscreenId))
						.map((group) => ({ ...group, tabIds: [fullscreenId], activeTabId: fullscreenId })),
				})),
			floating: fullscreenId && grid.floating?.[fullscreenId]
				? { [fullscreenId]: grid.floating?.[fullscreenId] } : {},
			focusedTileId: fullscreenId,
			overviewOpen: false,
		}
		: grid;
	return (
		<div className={`flex h-dvh min-w-0 flex-col overflow-x-hidden bg-background text-foreground ${styles.shell}`}>
			{!fullscreenId && (
			<header className={`lh-wco-gutter h-11 shrink-0 ${styles.header}`}>
				<h1 className={styles.headerTitle} data-testid="workflow-name">Workspace · {activeName}</h1>
				{chatError && (
					<span className={styles.chatError} role="status" aria-live="polite" title={chatError}>
						{chatError}
					</span>
				)}
				<div className={styles.toolbar}>
					<button
						type="button"
						className={`${styles.newChatButton} ${styles.addChatButton}`}
						aria-label="Add chat"
						title="Add chat"
						onClick={() => {
							if (onAddChat) onAddChat();
							else if (chatSubjectId) onOpenChat(chatSubjectId);
						}}
					>
						<MessageSquarePlusIcon size={15} aria-hidden="true" />
					</button>
					<button
						type="button"
						className={noteStyles.toolbarNoteButton}
						aria-label="New note"
						title="New note"
						disabled={!noteSubjectId}
						onClick={() => { if (noteSubjectId) onNewNote(noteSubjectId); }}
					>
						<FilePlus2Icon size={15} aria-hidden="true" />
					</button>
					<button
						type="button"
						className={styles.shortcutsButton}
						aria-label="Shortcuts"
						title="Shortcuts (Ctrl/⌘ + /)"
						data-testid="shortcuts-button"
						onClick={() => onGalleryOpenChange?.(true)}
					>
						<KeyboardIcon size={15} aria-hidden="true" />
					</button>
					<button
						type="button"
						className={styles.addRowButton}
						aria-label="Add row"
						title="Add row"
						onClick={() => onDispatch({ type: "addRow" })}
					>
						+
					</button>
					<button
						type="button"
						className={styles.overviewButton}
						aria-label="Overview"
						title={workflowZoomTitle(zoom)}
						onClick={cycleZoom}
					>
						<LayoutGridIcon size={15} aria-hidden="true" />
					</button>
				</div>
			</header>
			)}
			<div className={fullscreenId ? styles.fullscreenBody : `flex min-h-0 flex-1 ${styles.body}`}>
				{!fullscreenId && (
					<FilesPanel library={library} state={filesPanel} onOpenFile={onOpenFile} onOpenChat={onOpenChat}
						notes={notes} userTemplates={userTemplates} onNoteSearch={onNoteSearch} />
				)}
				<div ref={stripPaneRef} className={styles.stripPane}>
					<StudySpaceProvider value={api}>
						<TileStrip
							state={visibleState}
							library={library}
							pendingColumnId={pendingColumnId}
							dragging={dragging}
							stripWidth={stripWidth}
							onDispatch={onDispatch}
							onSetState={onSetState}
							onFocusColumn={onFocusColumn}
							onDraggingChange={onDraggingChange}
							onRunShortcut={onRunShortcut}
							pane={paneState && paneRect ? { ...paneState, rect: paneRect } : null}
						/>
					</StudySpaceProvider>
					{zoom === "overview" && !fullscreenId && (
						<Overview state={grid} onDispatch={onDispatch} stripPaneRef={stripPaneRef} stripWidth={stripWidth} />
					)}
					{zoom === "workflows" && rootState && !fullscreenId && (
						<WorkflowSwitcher state={rootState} onDispatch={dispatchRoot} />
					)}
					{fullscreenId && (
						<button type="button" className={styles.exitFullscreen} data-testid="exit-fullscreen"
							onClick={() => onDispatch({ type: "setFullscreen", id: null })}>
							Exit fullscreen
						</button>
					)}
				</div>
			</div>
			<ShortcutGallery open={galleryOpen} onClose={() => onGalleryOpenChange?.(false)}
				onRun={(id) => onRunShortcut?.(id)} />
		</div>
	);
}

/**
 * The connected shell's ask-about handler, kept as a function of its inputs so
 * the event wiring can be pinned without mounting the whole workspace. It
 * validates the event payload itself; the listener just passes it through.
 */
export function handleAskAboutEvent(
	event: Event,
	current: StudySpaceState,
	dispatch: (action: StudySpaceAction) => void,
	onSetState: (id: string, partial: Record<string, unknown>) => void,
): void {
	const detail = parseAskAboutDetail((event as CustomEvent<unknown>).detail);
	if (!detail) return;
	const candidates = Object.values(current.tiles).filter(
		(tile): tile is TileRef => Boolean(tile)
			&& (tile.kind === "pdf" || tile.kind === "slides")
			&& tile.fileId === detail.fileId,
	);
	const source = candidates.find((tile) => tile.id === current.focusedTileId) ?? candidates[0];
	const draftRef = {
		...(detail.fileId ? { fileId: detail.fileId } : {}),
		...(detail.page !== undefined ? { page: detail.page } : {}),
	};
	const target = nearestChatTile(
		readingOrder(current).map((id) => current.tiles[id]).filter((tile): tile is TileRef => Boolean(tile)),
		current.columns,
		source?.id ?? "",
	);
	if (target) {
		onSetState(target.id, { draft: detail.text, draftRef });
		return;
	}
	dispatch({
		type: "open",
		tile: {
			id: makeTileId(),
			kind: "chat",
			subjectId: detail.subjectId,
			title: "New chat",
			state: { draft: detail.text, draftRef },
		},
		opts: { focus: true },
	});
}

/** The connected container — the only StudySpace code that reads hooks/browser state. */
export function StudySpace() {
	const { library, refresh } = useLibrary();
	useServerEvent("sources-changed", refresh);

	// 02-T148 — the root record owns every workflow; the v1 helpers stay intact
	// inside each `grid`, including the half-width defaults and row layout.
	// FIX HYDRATION — never read localStorage during the first render: the
	// server has no localStorage, so a saved layout made the client HTML differ.
	// Start from the canonical empty state and restore after mount.
	const [state, setState] = useState<WorkflowState>(() => parseWorkflowState(null));
	const [filter, setFilter] = useState("");
	const [dragging, setDragging] = useState<DragDescriptor | null>(null);
	const [pendingColumnId, setPendingColumnId] = useState<string | null>(null);
	const [galleryOpen, setGalleryOpen] = useState(false);
	const galleryOpenRef = useRef(galleryOpen);
	galleryOpenRef.current = galleryOpen;
	const [narrow, setNarrow] = useState(false);
	const stateRef = useRef(state);
	stateRef.current = state;
	// Restore the saved layout only after hydration, never during render.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const saved = readWorkflowState();
		setState((current) => saved.workflows.length ? saved : current);
		setRestored(true);
	}, []);
	const [restored, setRestored] = useState(false);
	/** FIX B2 — load filed `.md` notes once for client-side search/backlinks. */
	const [noteDocs, setNoteDocs] = useState<NoteDocument[]>([]);
	useEffect(() => {
		const materials = (library?.materials ?? []).filter(isMarkdownMaterial);
		let cancelled = false;
		void Promise.all(materials.map(async (material) => {
			try {
				const text = await loadNoteText(material);
				return {
					id: material.id,
					title: material.meta?.title || material.fileName.replace(/\.md$/i, ""),
					subjectId: material.scope.subjectId,
					text,
				} satisfies NoteDocument;
			} catch {
				return null;
			}
		})).then((docs) => {
			if (!cancelled) setNoteDocs(docs.filter((doc): doc is NoteDocument => Boolean(doc)));
		});
		return () => { cancelled = true; };
	}, [library]);
	/** FIX B2 — user templates from the persistent templates folder. */
	const [userTemplates, setUserTemplates] = useState<NoteTemplate[]>([]);
	useEffect(() => {
		let cancelled = false;
		void fetch("/api/note-templates", { cache: "no-store" })
			.then((response) => response.ok ? response.json() : { templates: [] })
			.then((data: { templates?: NoteTemplate[] }) => {
				if (!cancelled) setUserTemplates(Array.isArray(data.templates) ? data.templates : []);
			})
			.catch(() => { /* built-in templates still work offline */ });
		return () => { cancelled = true; };
	}, []);
	const onNoteSearch = useCallback(async (query: string): Promise<NoteSearchResult[]> => {
		try {
			const response = await fetch(`/api/note-search?q=${encodeURIComponent(query)}`, { cache: "no-store" });
			if (!response.ok) return [];
			const data = await response.json() as { results?: NoteSearchResult[] };
			return Array.isArray(data.results) ? data.results : [];
		} catch {
			return [];
		}
	}, []);
	/** The active workflow's grid — every tile/column handler works on this. */
	const gridOf = useCallback(() => activeWorkflow(stateRef.current).grid, []);

	/** Root actions: grid actions are applied to the active workflow only. */
	const dispatch = useCallback((action: WorkflowAction) => {
		setState((current) => workflowReducer(current, action));
	}, []);
	/** FIX B1 — every close path (window ×, Delete, overview) funnels through
	 *  here, so an unsaved note always gets the in-app save dialog first. */
	const closeGuardRef = useRef<Set<string>>(new Set());
	const dispatchGridRef = useRef<(action: StudySpaceAction) => void>(() => {});
	const dispatchGrid = useCallback((action: StudySpaceAction) => {
		if (action.type === "close") {
			const id = action.id;
			if (closeGuardRef.current.has(id)) {
				closeGuardRef.current.delete(id);
				dispatch({ type: "grid", action });
				return;
			}
			const current = activeWorkflow(stateRef.current).grid;
			const tile = current.tiles[id];
			const tileState = tile?.state as Record<string, unknown> | undefined;
			const unsavedNote = tile?.kind === "note" && !tile.fileId && typeof tileState?.fileId !== "string";
			if (unsavedNote) {
				closeGuardRef.current.add(id);
				let settled = false;
				const done = (close: boolean): void => {
					if (settled) return;
					settled = true;
					if (close) dispatchGridRef.current({ type: "close", id });
					else closeGuardRef.current.delete(id);
				};
				window.dispatchEvent(new CustomEvent(NOTE_SAVE_REQUEST_EVENT, { detail: { tileId: id, done } }));
				return;
			}
		}
		dispatch({ type: "grid", action });
	}, [dispatch]);
	dispatchGridRef.current = dispatchGrid;

	/**
	 * 03-T142 — compute an on-screen insertion slot for a new column from the
	 * live strip viewport, then reveal it after the store commits. Returns the
	 * anchor column id (`open` inserts immediately to its right; `undefined`
	 * means insert at the strip start).
	 */
	const measureNewColumn = useCallback((current: StudySpaceState, requestedColumnId?: string) => {
		const strip = typeof document !== "undefined"
			? document.querySelector<HTMLElement>('[data-testid="study-strip"]')
			: null;
		const view = strip
			? { scrollLeft: strip.scrollLeft, width: strip.clientWidth, gap: 12 }
			: { scrollLeft: 0, width: FALLBACK_STRIP_WIDTH, gap: 12 };
		const placement = newColumnPlacement(current, view, requestedColumnId);
		return {
			anchorColumnId: placement.index > 0 ? current.columns[placement.index - 1]?.id : undefined,
			reveal: () => {
				if (strip) requestAnimationFrame(() => { strip.scrollLeft = placement.scrollLeft; });
			},
		};
	}, []);

	// T166: coalesce layout changes into one idle-time write. The writer is
	// created once so a burst of state updates cannot cancel each other's
	// pending snapshot; pagehide/unmount flush the last value.
	const layoutWriterRef = useRef<ReturnType<typeof createIdleWriter<WorkflowState>> | null>(null);
	if (!layoutWriterRef.current) {
		layoutWriterRef.current = createIdleWriter((next) => writeWorkflowState(next));
	}
	useEffect(() => { layoutWriterRef.current!.queue(state); }, [state]);
	useEffect(() => {
		const writer = layoutWriterRef.current!;
		const onHide = () => { if (document.hidden) writer.flush(); };
		window.addEventListener("pagehide", writer.flush);
		document.addEventListener("visibilitychange", onHide);
		return () => {
			window.removeEventListener("pagehide", writer.flush);
			document.removeEventListener("visibilitychange", onHide);
			writer.flush();
		};
	}, []);

	// One capture-phase listener: the global registry in KeyboardShortcuts is a
	// bubble listener, so the chords below never reach it. The `?` cheat sheet
	// and all `ws-*` mod+alt chords stay owned by that global registry.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => handleStudySpaceKeyDown(event, stateRef.current, dispatch, {
			galleryOpen: galleryOpenRef.current,
			onGalleryToggle: () => setGalleryOpen((open) => !open),
			recording: isShortcutRecording(),
		});
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [dispatch]);

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia("(max-width: 719px)");
		const update = () => setNarrow(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);

	const onFocusColumn = useCallback((id: string) => setPendingColumnId(id), []);

	const onOpenFile = useCallback<NonNullable<StudySpaceViewProps["onOpenFile"]>>((entry, opts) => {
		const current = gridOf();
		const existing = Object.values(current.tiles).find((tile) => tile.fileId === entry.id);
		const ref: TileRef = {
			id: existing?.id ?? makeTileId(),
			kind: entry.kind,
			subjectId: entry.subjectId,
			fileId: entry.id,
			title: entry.title,
		};
		// Ctrl/Cmd+click (new column) uses the pure placement rule so the fresh
		// column lands fully on-screen next to the visible centre.
		const options = openFileOptions(Boolean(existing), opts);
		let columnId = pendingColumnId ?? undefined;
		let reveal: (() => void) | null = null;
		if (options.newColumn && !existing) {
			const placement = measureNewColumn(current, columnId);
			columnId = placement.anchorColumnId ?? columnId;
			reveal = placement.reveal;
		}
		dispatchGrid({
			type: "open",
			tile: ref,
			opts: { ...options, columnId },
		});
		reveal?.();
		setPendingColumnId(null);
		if (narrow && !current.filesCollapsed) dispatchGrid({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow, pendingColumnId]);

	// A chat-creation failure is a muted header status, never a crash or a red
	// banner (the tile's own load failures use the same quiet register).
	const [chatError, setChatError] = useState<string | null>(null);
	const onOpenChat = useCallback<NonNullable<StudySpaceViewProps["onOpenChat"]>>(async (subjectId, opts) => {
		const current = gridOf();
		setChatError(null);
		let chatId: string;
		try {
			// Fresh starter PER CLICK: SessionStarter.start caches by body+settings
			// identity, so reusing one starter would hand every "New chat" in a
			// subject the SAME chat id (and the reducer would just refocus it).
			// The placeholder title is stashed as the opening prompt, so clear
			// that stash before the tile mounts — otherwise every new tile would
			// auto-send the literal text "New chat" as the learner's first turn.
			const starter = new SessionStarter();
			// A Workspace chat starts UNPLACED: it picks its subject itself on
			// each text turn (01-T146). `subjectId` is only a tile hint.
			const path = await starter.start(
				{ title: "New chat", workspace: true },
				(...args) => fetch(...args),
			);
			chatId = path.slice("/chat/".length);
			clearOpeningPrompt(chatId);
		} catch {
			setChatError("Couldn’t open a chat here. Try again.");
			return;
		}
		setChatError(null);
		// A chat id is a stable tile id: opening the same chat twice focuses it.
		const ref: TileRef = { kind: "chat", id: `chat_${chatId}`, subjectId: subjectId ?? "", chatId, title: "New chat" };
		const isNew = !current.tiles[ref.id];
		// A NEW chat always gets its own column; use the pure placement rule so
		// it lands fully on-screen next to the visible centre.
		let columnId = opts?.ignorePendingColumn ? opts?.columnId : (pendingColumnId ?? opts?.columnId);
		let placement: ReturnType<typeof measureNewColumn> | null = null;
		if (isNew && opts?.newColumn) {
			placement = measureNewColumn(current, columnId);
			columnId = placement.anchorColumnId ?? columnId;
		}
		dispatchGrid({
			type: "open",
			tile: ref,
			opts: { columnId, newColumn: isNew && Boolean(opts?.newColumn), focus: opts?.focus },
		});
		placement?.reveal();
		// The protected `open` reducer appends a column when no `columnId` is
		// given, so "nothing focused" needs a follow-up move to the strip start.
		if (isNew && opts?.atStart && !columnId) {
			dispatchGrid({ type: "moveColumn", columnId: nextChatColumnId(gridOf().columns), toIndex: 0 });
		}
		setPendingColumnId(null);
		if (narrow && !current.filesCollapsed) dispatchGrid({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow, pendingColumnId]);

	/** Subject/topic pages link here as /workspace?chat=<subjectId>: open one chat, then drop the param. */
	useEffect(() => {
		if (!restored || !library) return;
		const params = new URLSearchParams(window.location.search);
		const subjectId = params.get("chat");
		if (subjectId === null) return;
		params.delete("chat"); params.delete("topic");
		const rest = params.toString();
		try { window.history.replaceState(null, "", window.location.pathname + (rest ? "?" + rest : "") + window.location.hash); } catch { /* best-effort */ }
		void onOpenChat(subjectId || undefined, { newColumn: true, focus: true, atStart: true });
	}, [restored, library, onOpenChat]);

	/**
	 * T134 — the toolbar "Add chat" action. The focused tile supplies the
	 * subject (or the first library subject when nothing is focused), and the
	 * chat opens in a NEW column immediately to the RIGHT of that tile's
	 * column. No router navigation; the reducer owns the column insertion.
	 */
	const onAddChat = useCallback(() => {
		const current = gridOf();
		const focused = current.focusedTileId ? current.tiles[current.focusedTileId] : undefined;
		// Empty library: the button stays enabled and the chat is created unplaced.
		const subjectId = focused?.subjectId ?? library.subjects[0]?.id;
		const column = focused
			? current.columns.find((candidate) => columnTileIds(candidate).includes(focused.id))
			: undefined;
		void onOpenChat(subjectId, {
			newColumn: true,
			focus: true,
			// A Files-rail target must never override the focused tile's column.
			ignorePendingColumn: true,
			atStart: !column,
			...(column ? { columnId: column.id } : {}),
		});
	}, [library, onOpenChat]);

	/** Renderers never mutate a tile: a patch produces a fresh tile object in
	 *  the ACTIVE workflow only, leaving every other workflow untouched. */
	const onSetState = useCallback((id: string, partial: Record<string, unknown>) => {
		setState((root) => {
			const at = root.workflows.findIndex((workflow) => workflow.id === root.activeWorkflowId);
			if (at < 0) return root;
			const grid = activeWorkflow(root).grid;
			const tile = grid.tiles[id];
			if (!tile) return root;
			const workflows = root.workflows.slice();
			workflows[at] = {
				...workflows[at]!,
				grid: {
					...grid,
					tiles: { ...grid.tiles, [id]: { ...tile, state: { ...(tile.state ?? {}), ...partial } } },
				},
			};
			return { ...root, workflows };
		});
	}, []);

	const onOpenTile = useCallback((ref: TileRef, opts?: OpenTileOptions) => {
		const current = gridOf();
		if (opts?.stackOn) {
			// T154 — a stack is a real vertical window below the named tile,
			// never the legacy tab-join alias.
			dispatchGrid({ type: "stackWindow", id: ref.id, ontoId: opts.stackOn, edge: "bottom" });
			return;
		}
		const columnId = typeof opts?.column === "number" ? current.columns[opts.column]?.id : undefined;
		dispatchGrid({ type: "open", tile: ref, opts: { columnId, focus: opts?.focus } });
	}, [dispatch]);

	// One captured event, one source of truth: the pure handler below owns the
	// draft/draftRef decision so it can be pinned without mounting the shell.
	useEffect(() => {
		const onAskAbout = (event: Event) => handleAskAboutEvent(event, gridOf(), dispatchGrid, onSetState);
		window.addEventListener(ASK_ABOUT_EVENT, onAskAbout);
		return () => window.removeEventListener(ASK_ABOUT_EVENT, onAskAbout);
	}, [dispatch, onSetState]);

	/** T129 — open a blank note tile; the renderer creates the .md material on first edit. */
	const onNewNote = useCallback((subjectId: string) => {
		dispatchGrid({
			type: "open",
			tile: {
				id: makeTileId(),
				kind: "note",
				subjectId,
				title: "New note",
				state: { markdown: blocksToMarkdown([{ type: "paragraph", text: "" }]) },
			},
			opts: { focus: true },
		});
		if (narrow && !gridOf().filesCollapsed) dispatchGrid({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow]);

	/** FIX B2 — open a new note tile seeded with template Markdown. */
	const onNewNoteFromTemplate = useCallback((subjectId: string, _template: NoteTemplate, markdown: string) => {
		dispatchGrid({
			type: "open",
			tile: {
				id: makeTileId(),
				kind: "note",
				subjectId,
				title: "New note",
				state: { markdown },
			},
			opts: { focus: true },
		});
		if (narrow && !gridOf().filesCollapsed) dispatchGrid({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow]);

	/**
	 * T139 — open a follow-up chat as its OWN tile in a new column right of the
	 * parent. The parent stays open and focused; the new tile carries the
	 * selection and the parent link in its private state. Depth/cycle checks
	 * live in the pure helper so they can be pinned by tests.
	 */
	const onFollowUp = useCallback(async (parentId: string, selection: string) => {
		const current = gridOf();
		const parent = current.tiles[parentId];
		if (!parent) return;
		const column = current.columns.find((candidate) => columnTileIds(candidate).includes(parentId));
		const depth = followUpDepth(current, parentId);
		if (depth >= FOLLOW_UP_MAX_DEPTH) {
			// Too deep: focus the nearest ancestor instead of opening another.
			let cursor: string | undefined = parentId;
			const seen = new Set<string>();
			while (cursor && !seen.has(cursor)) {
				seen.add(cursor);
				const link: unknown = current.tiles[cursor]?.state?.parentTileId;
				cursor = typeof link === "string" && current.tiles[link] ? link : undefined;
			}
			if (cursor) dispatchGrid({ type: "focus", id: cursor });
			let ancestor: string | undefined = parentId;
			const visited = new Set<string>();
			while (ancestor && !visited.has(ancestor)) {
				visited.add(ancestor);
				const link: unknown = current.tiles[ancestor]?.state?.parentTileId;
				ancestor = typeof link === "string" && current.tiles[link] ? link : undefined;
			}
			if (ancestor) dispatchGrid({ type: "focus", id: ancestor });
			return;
		}
		let chatId: string;
		try {
			const starter = new SessionStarter();
			const path = await starter.start(
				{ title: followUpTitle(selection), placement: { subjectId: parent.subjectId, topicIds: [], startMode: "scratch" } },
				(...args) => fetch(...args),
			);
			chatId = path.slice("/chat/".length);
			clearOpeningPrompt(chatId);
		} catch {
			setChatError("Couldn’t open a follow-up here. Try again.");
			return;
		}
		const ref: TileRef = {
			id: `chat_${chatId}`,
			kind: "chat",
			subjectId: parent.subjectId,
			chatId,
			title: followUpTitle(selection),
			state: {
				parentTileId: parentId,
				parentTitle: parent.title,
				selection,
				depth: depth + 1,
			},
		};
		const action = followUpOpenAction(current, parentId, selection, ref);
		if (action) dispatchGrid(action);
	}, [dispatch]);

	/**
	 * T139 — ONE bubble listener for every `ws-*` action, mirroring
	 * components/workspace.tsx. `kbdEventForAction` honours remapped bindings;
	 * the global dispatcher has already applied the typing guard, and we keep a
	 * defensive `isTypingSurface` check for direct CustomEvent emitters.
	 */
	const workspaceKeyRef = useRef<(action: KeyAction) => void>(() => {});
	workspaceKeyRef.current = (action: KeyAction) => {
		const current = gridOf();
		const focused = current.focusedTileId;
		const column = focused ? current.columns.find((c) => columnTileIds(c).includes(focused)) : undefined;
		// FIX D — in v2 the overview lives on the ROOT state; toggling the grid's
		// v1 flag was a no-op because it never turns true.
		if (action === "ws-overview") {
			const root = stateRef.current as WorkflowState;
			const zoom = Array.isArray(root.workflows) ? root.zoom : (current.overviewOpen ? "overview" : "grid");
			dispatch({ type: "setZoom", zoom: zoom === "grid" ? "overview" : "grid" });
			return;
		}
		if (action === "ws-scroll-prev" || action === "ws-scroll-next") {
			const direction = action === "ws-scroll-next" ? 1 : -1;
			// Page the strip of the focused tile's OWN row. The old base-row-only
			// query paged row 1 while the keyboard focus sat in row 2.
			const rowId = focused ? rowForTile(current, focused) : rowsOf(current)[0]!.id;
			const area = document.querySelector<HTMLElement>(`[data-dnd-strip][data-row-id="${rowId}"]`);
			if (!area) return;
			const index = rowPagingIndex(current, rowId, direction);
			const slot = index >= 0
				? area.querySelectorAll<HTMLElement>("[data-column-id]")[index] ?? null : null;
			const width = slot?.getBoundingClientRect().width ?? area.clientWidth;
			area.scrollLeft = rowPageScroll(area.scrollLeft, area.scrollWidth, area.clientWidth, width, direction);
			return;
		}
		if (action === "ws-new-chat") {
			const subjectId = focused ? current.tiles[focused]?.subjectId : library.subjects[0]?.id;
			void onOpenChat(subjectId, { newColumn: true, focus: true, ignorePendingColumn: true });
			return;
		}
		if (action === "ws-new-note") {
			const subjectId = focused ? current.tiles[focused]?.subjectId : library.subjects[0]?.id;
			if (subjectId) onNewNote(subjectId);
			return;
		}
		const mapped = studySpaceActionForWorkspace(action, current);
		if (!mapped) return;
		dispatchGrid(mapped);
	};
	useEffect(() => {
		const handlers = new Map<KeyAction, (event: Event) => void>();
		const onEvent = (action: KeyAction) => (event: Event) => {
			if (event.defaultPrevented) return;
			workspaceKeyRef.current(action);
		};
		for (const def of KEYBOARD_ACTIONS) {
			if (def.scope !== "workspace" || def.displayOnly) continue;
			const handler = onEvent(def.id);
			handlers.set(def.id, handler);
			window.addEventListener(kbdEventForAction(def.id), handler);
		}
		return () => {
			for (const [action, handler] of handlers) window.removeEventListener(kbdEventForAction(action), handler);
		};
	}, []);

	/** T158 — a gallery card click runs the same pure resolution as a chord.
	 *  Legacy/shell actions still ride the existing window-event seam. */
	const runShortcut = useCallback((id: ShortcutId) => {
		if (id === "ws-gallery") {
			setGalleryOpen(false);
			return;
		}
		const pane = paneKeyActionFor(id);
		if (pane) { dispatchGrid(pane); return; }
		const action = studySpaceShortcutAction(id, gridOf());
		if (action) dispatchGrid(action);
		else if (KEYBOARD_ACTIONS.some((def) => def.id === id && !def.displayOnly)) {
			window.dispatchEvent(new CustomEvent(kbdEventForAction(id as KeyAction)));
		}
	}, [dispatchGrid, gridOf]);

	const grid = gridOf();
	const filesPanel: FilesPanelState = {
		width: grid.filesWidth,
		collapsed: grid.filesCollapsed,
		query: filter,
		narrow,
		onQueryChange: setFilter,
		onToggleCollapsed: () => dispatchGrid({ type: "toggleFilesCollapsed" }),
		onResize: (width) => dispatchGrid({ type: "setFilesWidth", width }),
		onResetWidth: () => dispatchGrid({ type: "setFilesWidth", width: FILES_DEFAULT_WIDTH }),
		onClose: () => {
			if (!gridOf().filesCollapsed) dispatchGrid({ type: "toggleFilesCollapsed" });
		},
		onNewNote,
		currentSubjectId: grid.focusedTileId ? grid.tiles[grid.focusedTileId]?.subjectId : undefined,
		onNewNoteFromTemplate,
	};

	return (
		<StudySpaceView
			library={library}
			state={state}
			filesPanel={filesPanel}
			dragging={dragging}
			pendingColumnId={pendingColumnId}
			defaultSubjectId={library.subjects[0]?.id ?? undefined}
			chatError={chatError}
			onOpenFile={onOpenFile}
			onNewNote={onNewNote}
			notes={noteDocs}
			userTemplates={userTemplates}
			onNoteSearch={onNoteSearch}
			onOpenChat={onOpenChat}
			onAddChat={onAddChat}
			onFollowUp={onFollowUp}
			onFocusColumn={onFocusColumn}
			onSetState={onSetState}
			onOpenTile={onOpenTile}
			onDispatch={dispatchGrid}
			onWorkflowDispatch={dispatch}
			onDraggingChange={setDragging}
			galleryOpen={galleryOpen}
			onGalleryOpenChange={setGalleryOpen}
			onRunShortcut={runShortcut}
		/>
	);
}
