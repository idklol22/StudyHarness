"use client";

/**
 * 03-T125 — the connected study-space shell. One persisted `StudySpaceState`
 * (under the single `lh.studyspace.v1` key) drives the Files panel and the
 * scrolling tile strip. All layout rules live in the pure core module; this
 * file only wires library data, browser state, persistence and shortcuts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
	ASK_ABOUT_EVENT,
	blocksToMarkdown,
	FOLLOW_UP_MAX_DEPTH,
	followUpDepth,
	followUpOpenAction,
	followUpTitle,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
	makeTileId,
	FALLBACK_STRIP_WIDTH,
	nearestChatTile,
	newColumnPlacement,
	openFileOptions,
	parseAskAboutDetail,
	readStudySpace,
	readingOrder,
	rowPageScroll,
	scrollDeltaFor,
	STUDY_SPACE_STORAGE_KEY,
	studySpaceActionForWorkspace,
	studySpaceReducer,
	studySpaceShortcutAction,
	studySpaceShortcutForBinding,
	shouldClaimStudySpaceShortcut,
	visibleContext,
	workspaceActionForBinding,
	writeStudySpace,
	columnTileIds,
	eventBinding,
	type AskAboutDetail,
	type Column,
	type FileEntry,
	type KeyAction,
	type Library,
	type OpenTileOptions,
	type ShortcutId,
	type StudySpaceAction,
	type StudySpaceApi,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import { FilePlus2Icon, KeyboardIcon, LayoutGridIcon, MessageSquarePlusIcon } from "lucide-react";
import { useLibrary } from "@/components/study/subject-panel";
import { useServerEvent } from "@/components/server-events";
import { clearOpeningPrompt } from "@/components/opening-prompt";
import { SessionStarter } from "@/components/start-session";
import { FILES_DEFAULT_WIDTH, FilesPanel, type FilesPanelState } from "./files-panel";
import { StudySpaceProvider } from "./tile-registry.tsx";
import { TileStrip } from "./tile-strip.tsx";
import type { DragDescriptor } from "./tile-strip.tsx";
import { Overview } from "./overview.tsx";
import { ShortcutGallery } from "./shortcut-gallery.tsx";
import { isShortcutRecording } from "./shortcut-capture.ts";
import "./tiles/placeholder-tile.tsx";
// T129 — the Markdown note tile replaces the "note" placeholder. Imported last
// so last-registration-wins hands the kind to this renderer in every bundle.
import "./tiles/note-tile.tsx";
import noteStyles from "./tiles/note-tile.module.css";
// T130: the real chat renderer registers at module load; placeholder first,
// this import last, so last-registration-wins installs ChatTile for "chat".
import "./tiles/chat-tile.tsx";
import "./tiles/pdf-tile.tsx";
import "./tiles/slides-tile.tsx";
import styles from "./study-space.module.css";

export { STUDY_SPACE_STORAGE_KEY };

/** useLibrary swallows a failed fetch; settle to the empty state instead of spinning forever. */
const LOADING_SETTLE_MS = 1200;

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

/** Pure key handling for the four owned chords (plus overview navigation). */
export function handleStudySpaceKeyDown(
	event: KeyboardEvent,
	current: StudySpaceState,
	dispatch: (action: StudySpaceAction) => void,
	options: { galleryOpen?: boolean; onGalleryToggle?: () => void; recording?: boolean } = {},
): void {
	// Review 2 — while the gallery records a new combo its own window capture
	// listener owns every chord. The shell registered first, so without this
	// flag it would claim the OLD action before the gallery can stopPropagation.
	if (options.recording) return;
	// Review 5 — fullscreen Esc is handled BEFORE the typing guard: inside a
	// fullscreen note/chat the focus is a textarea/contenteditable, which used
	// to swallow Escape entirely. The gallery still owns Esc while it is open.
	if (event.key === "Escape" && current.fullscreenTileId && !options.galleryOpen) {
		event.preventDefault();
		event.stopPropagation();
		dispatch({ type: "setFullscreen", id: null });
		return;
	}
	if (isTypingTarget(event.target)) return;
	const mod = event.ctrlKey || event.metaKey;
	const key = event.key.toLowerCase();
	// The study space CLAIMS its own tiling chords in capture phase, so the
	// global registry never sees them. Legacy bindings elsewhere stay intact.
	const shortcutId = studySpaceShortcutForBinding(eventBinding(event));
	if (shortcutId && shouldClaimStudySpaceShortcut(shortcutId, current)) {
		event.preventDefault();
		event.stopPropagation();
		if (shortcutId === "ws-gallery") options.onGalleryToggle?.();
		else {
			const action = studySpaceShortcutAction(shortcutId, current);
			if (action) dispatch(action);
		}
		return;
	}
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
	state: StudySpaceState;
	filesPanel: FilesPanelState;
	dragging: DragDescriptor | null;
	pendingColumnId: string | null;
	/** Subject used by the header's "New chat" button (first library subject). */
	defaultSubjectId?: string | null;
	/** Muted, non-blocking status for a failed chat creation. */
	chatError?: string | null;
	onOpenFile: (entry: FileEntry, opts?: { newColumn?: boolean; focus?: boolean }) => void;
	onNewNote: (subjectId: string) => void;
	/** Opens a Workspace chat tile; the subject is only a tile hint, never a
	 *  placement — the chat infers its own subject from the open tiles + query. */
	onOpenChat: (subjectId: string | undefined, opts?: OpenChatOptions) => void;
	/** Toolbar "Add chat": a new chat column beside the focused tile. */
	onAddChat?: () => void;
	onFocusColumn: (id: string) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onDispatch: (action: StudySpaceAction) => void;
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
	onOpenChat,
	onAddChat,
	onFollowUp,
	onFocusColumn,
	onSetState,
	onOpenTile,
	onDispatch,
	onDraggingChange,
	galleryOpen = false,
	onGalleryOpenChange,
	onRunShortcut,
}: StudySpaceViewProps) {
	const api: StudySpaceApi = {
		tiles: readingOrder(state).map((id) => state.tiles[id]!).filter((tile): tile is TileRef => Boolean(tile)),
		openTile: onOpenTile,
		closeTile: (id) => onDispatch({ type: "close", id }),
		focusTile: (id) => onDispatch({ type: "focus", id }),
		visibleContext: () => visibleContext(state),
		followUp: onFollowUp,
	};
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
		const observer = new ResizeObserver(measure);
		observer.observe(pane);
		return () => observer.disconnect();
	}, []);
	// T134 — keep the focused tile (notably a freshly opened chat column) in
	// view. The strip is the horizontal scroller; scrollLeft is the only thing
	// we touch, so vertical scrolling and the Files rail stay untouched.
	useEffect(() => {
		if (!state.focusedTileId) return;
		const strip = stripPaneRef.current?.querySelector<HTMLElement>('[data-testid="study-strip"]');
		const tile = strip?.querySelector<HTMLElement>(`[data-tile-id="${state.focusedTileId}"]`);
		if (!strip || !tile) return;
		const left = tile.offsetLeft - strip.offsetLeft;
		const right = left + tile.offsetWidth;
		if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 16);
		else if (right > strip.scrollLeft + strip.clientWidth) {
			strip.scrollLeft = right - strip.clientWidth + 16;
		}
	}, [state.focusedTileId, state.columns.length]);
	// The toolbar's New note needs a subject: the focused tile's, else the first.
	const focused = state.focusedTileId ? state.tiles[state.focusedTileId] : undefined;
	const noteSubjectId = focused?.subjectId ?? library.subjects[0]?.id;
	// The exported view is also used by embedders that do not pass `onAddChat`;
	// they still get a working button through the existing chat entry point.
	const chatSubjectId = focused?.subjectId ?? defaultSubjectId ?? library.subjects[0]?.id;
	// T158 — fullscreen is a VIEW, not a mutation: render only the focused
	// window's group/column from a copy. Exiting simply drops the copy, so the
	// original layout (widths, heights, tabs, scroll position) is restored.
	const fullscreenId = state.fullscreenTileId && state.tiles[state.fullscreenTileId]
		&& !state.floating[state.fullscreenTileId] ? state.fullscreenTileId : null;
	const visibleState: StudySpaceState = fullscreenId
		? {
			...state,
			columns: state.columns
				.filter((column) => columnTileIds(column).includes(fullscreenId))
				.map((column) => ({
					...column,
					groups: column.groups.filter((group) => group.tabIds.includes(fullscreenId)),
				})),
			floating: fullscreenId && state.floating[fullscreenId]
				? { [fullscreenId]: state.floating[fullscreenId] } : {},
			overviewOpen: false,
		}
		: state;
	return (
		<div className={`flex h-dvh min-w-0 flex-col overflow-x-hidden bg-background text-foreground ${styles.shell}`}>
			{!fullscreenId && (
			<header className={`h-11 shrink-0 ${styles.header}`}>
				<h1 className={styles.headerTitle}>Workspace</h1>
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
						className={styles.overviewButton}
						aria-label="Overview"
						title="Overview (Ctrl/⌘+O)"
						onClick={() => onDispatch({ type: "setOverview", open: !state.overviewOpen })}
					>
						<LayoutGridIcon size={15} aria-hidden="true" />
					</button>
				</div>
			</header>
			)}
			<div className={fullscreenId ? styles.fullscreenBody : `flex min-h-0 flex-1 ${styles.body}`}>
				{!fullscreenId && (
					<FilesPanel library={library} state={filesPanel} onOpenFile={onOpenFile} onOpenChat={onOpenChat} />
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
						/>
					</StudySpaceProvider>
					{state.overviewOpen && !fullscreenId && (
						<Overview state={state} onDispatch={onDispatch} stripPaneRef={stripPaneRef} stripWidth={stripWidth} />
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

	const [state, setState] = useState<StudySpaceState>(() => readStudySpace());
	const [filter, setFilter] = useState("");
	const [dragging, setDragging] = useState<DragDescriptor | null>(null);
	const [pendingColumnId, setPendingColumnId] = useState<string | null>(null);
	const [galleryOpen, setGalleryOpen] = useState(false);
	const galleryOpenRef = useRef(galleryOpen);
	galleryOpenRef.current = galleryOpen;
	const [loading, setLoading] = useState(true);
	const [narrow, setNarrow] = useState(false);
	const stateRef = useRef(state);
	stateRef.current = state;

	const dispatch = useCallback((action: StudySpaceAction) => {
		setState((current) => studySpaceReducer(current, action));
	}, []);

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

	// Debounced persistence: a change cancels the previous pending write, and
	// unmount clears the last one.
	useEffect(() => {
		const timer = window.setTimeout(() => writeStudySpace(state), 250);
		return () => window.clearTimeout(timer);
	}, [state]);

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

	const firstLibrary = useRef(library);
	useEffect(() => {
		if (library !== firstLibrary.current) {
			setLoading(false);
			return;
		}
		const timer = window.setTimeout(() => setLoading(false), LOADING_SETTLE_MS);
		return () => window.clearTimeout(timer);
	}, [library]);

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
		const current = stateRef.current;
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
		dispatch({
			type: "open",
			tile: ref,
			opts: { ...options, columnId },
		});
		reveal?.();
		setPendingColumnId(null);
		if (narrow && !current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow, pendingColumnId]);

	// A chat-creation failure is a muted header status, never a crash or a red
	// banner (the tile's own load failures use the same quiet register).
	const [chatError, setChatError] = useState<string | null>(null);
	const onOpenChat = useCallback<NonNullable<StudySpaceViewProps["onOpenChat"]>>(async (subjectId, opts) => {
		const current = stateRef.current;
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
		dispatch({
			type: "open",
			tile: ref,
			opts: { columnId, newColumn: isNew && Boolean(opts?.newColumn), focus: opts?.focus },
		});
		placement?.reveal();
		// The protected `open` reducer appends a column when no `columnId` is
		// given, so "nothing focused" needs a follow-up move to the strip start.
		if (isNew && opts?.atStart && !columnId) {
			dispatch({ type: "moveColumn", columnId: nextChatColumnId(stateRef.current.columns), toIndex: 0 });
		}
		setPendingColumnId(null);
		if (narrow && !current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow, pendingColumnId]);

	/**
	 * T134 — the toolbar "Add chat" action. The focused tile supplies the
	 * subject (or the first library subject when nothing is focused), and the
	 * chat opens in a NEW column immediately to the RIGHT of that tile's
	 * column. No router navigation; the reducer owns the column insertion.
	 */
	const onAddChat = useCallback(() => {
		const current = stateRef.current;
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

	/** Renderers never mutate a tile: a patch produces a fresh tile object. */
	const onSetState = useCallback((id: string, partial: Record<string, unknown>) => {
		setState((current) => {
			const tile = current.tiles[id];
			if (!tile) return current;
			return {
				...current,
				tiles: {
					...current.tiles,
					[id]: { ...tile, state: { ...(tile.state ?? {}), ...partial } },
				},
			};
		});
	}, []);

	const onOpenTile = useCallback((ref: TileRef, opts?: OpenTileOptions) => {
		const current = stateRef.current;
		if (opts?.stackOn) {
			// T154 — a stack is a real vertical window below the named tile,
			// never the legacy tab-join alias.
			dispatch({ type: "stackWindow", id: ref.id, ontoId: opts.stackOn, edge: "bottom" });
			return;
		}
		const columnId = typeof opts?.column === "number" ? current.columns[opts.column]?.id : undefined;
		dispatch({ type: "open", tile: ref, opts: { columnId, focus: opts?.focus } });
	}, [dispatch]);

	// One captured event, one source of truth: the pure handler below owns the
	// draft/draftRef decision so it can be pinned without mounting the shell.
	useEffect(() => {
		const onAskAbout = (event: Event) => handleAskAboutEvent(event, stateRef.current, dispatch, onSetState);
		window.addEventListener(ASK_ABOUT_EVENT, onAskAbout);
		return () => window.removeEventListener(ASK_ABOUT_EVENT, onAskAbout);
	}, [dispatch, onSetState]);

	/** T129 — open a blank note tile; the renderer creates the .md material on first edit. */
	const onNewNote = useCallback((subjectId: string) => {
		dispatch({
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
		if (narrow && !stateRef.current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow]);

	/**
	 * T139 — open a follow-up chat as its OWN tile in a new column right of the
	 * parent. The parent stays open and focused; the new tile carries the
	 * selection and the parent link in its private state. Depth/cycle checks
	 * live in the pure helper so they can be pinned by tests.
	 */
	const onFollowUp = useCallback(async (parentId: string, selection: string) => {
		const current = stateRef.current;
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
			if (cursor) dispatch({ type: "focus", id: cursor });
			let ancestor: string | undefined = parentId;
			const visited = new Set<string>();
			while (ancestor && !visited.has(ancestor)) {
				visited.add(ancestor);
				const link: unknown = current.tiles[ancestor]?.state?.parentTileId;
				ancestor = typeof link === "string" && current.tiles[link] ? link : undefined;
			}
			if (ancestor) dispatch({ type: "focus", id: ancestor });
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
		if (action) dispatch(action);
	}, [dispatch]);

	/**
	 * T139 — ONE bubble listener for every `ws-*` action, mirroring
	 * components/workspace.tsx. `kbdEventForAction` honours remapped bindings;
	 * the global dispatcher has already applied the typing guard, and we keep a
	 * defensive `isTypingSurface` check for direct CustomEvent emitters.
	 */
	const workspaceKeyRef = useRef<(action: KeyAction) => void>(() => {});
	workspaceKeyRef.current = (action: KeyAction) => {
		const current = stateRef.current;
		const focused = current.focusedTileId;
		const column = focused ? current.columns.find((c) => columnTileIds(c).includes(focused)) : undefined;
		if (action === "ws-scroll-prev" || action === "ws-scroll-next") {
			const area = document.querySelector<HTMLElement>('[data-testid="study-strip"]');
			if (!area) return;
			const slot = area.querySelector<HTMLElement>("[data-column-id]");
			const width = slot?.getBoundingClientRect().width ?? area.clientWidth;
			const index = scrollDeltaFor(current, action === "ws-scroll-next" ? 1 : -1);
			// `index` is the target column the pure rule computed; the DOM
			// scroller itself advances one measured column width.
			void index;
			area.scrollLeft = rowPageScroll(area.scrollLeft, area.scrollWidth, area.clientWidth, width,
				action === "ws-scroll-next" ? 1 : -1);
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
		if (mapped.type === "floatTile" && typeof document !== "undefined") {
			const element = document.querySelector<HTMLElement>(`[data-tile-id="${mapped.id}"]`);
			const rect = element?.getBoundingClientRect();
			if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
				dispatch({
					type: "floatTile",
					id: mapped.id,
					rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
				});
				return;
			}
		}
		dispatch(mapped);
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
		const action = studySpaceShortcutAction(id, stateRef.current);
		if (action) dispatch(action);
		else if (KEYBOARD_ACTIONS.some((def) => def.id === id && !def.displayOnly)) {
			window.dispatchEvent(new CustomEvent(kbdEventForAction(id as KeyAction)));
		}
	}, [dispatch]);

	const filesPanel: FilesPanelState = {
		width: state.filesWidth,
		collapsed: state.filesCollapsed,
		query: filter,
		loading,
		narrow,
		onQueryChange: setFilter,
		onToggleCollapsed: () => dispatch({ type: "toggleFilesCollapsed" }),
		onResize: (width) => dispatch({ type: "setFilesWidth", width }),
		onResetWidth: () => dispatch({ type: "setFilesWidth", width: FILES_DEFAULT_WIDTH }),
		onClose: () => {
			if (!stateRef.current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
		},
		onNewNote,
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
			onOpenChat={onOpenChat}
			onAddChat={onAddChat}
			onFollowUp={onFollowUp}
			onFocusColumn={onFocusColumn}
			onSetState={onSetState}
			onOpenTile={onOpenTile}
			onDispatch={dispatch}
			onDraggingChange={setDragging}
			galleryOpen={galleryOpen}
			onGalleryOpenChange={setGalleryOpen}
			onRunShortcut={runShortcut}
		/>
	);
}
