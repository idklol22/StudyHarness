"use client";

/**
 * T27 — one Windows-snap-style workspace beside the transcript.
 *
 * Follow-up threads, reader/file items and other chats are uniform windows.
 * Drag a title bar to snap into a resizable column, drop over a column to
 * reorder, or pull outside the board to float. The layout is view state only:
 * durable threads, drafts and panel items stay where they have always lived;
 * closing a window just drops it from this record. Persistence is per chat in
 * `lh:workspace:<chatId>` (debounced), with a one-time migration of the old
 * `lh:side-windows:<chatId>` follow-up frames into floating windows.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { FolderIcon, GripVertical, LayoutGridIcon, XIcon } from "lucide-react";
import { followupRegistryIds, followupRenderableIds, IDLE_FADE_EVENT, IDLE_FADE_STORAGE_KEY, idleFadeEnabled, isTypingElement, resolveSettings, sanitizeUserSettings, threadPillTitle, followUpOpacity, type ChatPlacement, type ChatSettings, type FollowupWindowRef, type LhMessage } from "@/src/core";
import {
	activeTabForSlot, axisLock, beginDragGesture, bindingForAction, columnAtPoint, createWheelRouterState, DEFAULT_COLUMN_WIDTH, defaultWorkspaceLayout, dragDecisionFor, dragMoveState, emptyWorkspaceLayout, endDragGesture, eventBinding, FILE_COLUMN_MIN_WIDTH, FILES_STRIP_WIDTH, FILES_WINDOW_ID, focusTab, isDoubleTap, isFilesStripColumn, kbdEventForAction, KEYBOARD_ACTIONS, KEYMAP_CHANGED_EVENT, layoutFromSideWindows, MIN_COLUMN_WIDTH, MIN_WINDOW_WIDTH, newWindowAction, nextTabId, normalizeWheelDelta, openNestedFollowup, overviewDropAction, parseWorkspaceLayout, pickHorizontalIndex, previewRect, resetSizes, resizeMainColumn, resizeTargetId, routeHorizontalWheel, rowPageScroll, serializeWorkspaceLayout, setWindowCollapsed, sideWindowsStorageKey, sizeWindow, SNAP_MARGIN, snapEdge, stackTargetForFocus, windowFocusClass, workspaceFocusOrder, workspaceReducer, workspaceStorageKey,
	type DragGesture, type Frame, type KeyAction, type OverviewDropTarget, type PreviewRect, type ScrollableRect, type SnapEdge, type WheelRouterState, type WorkspaceAction,
	type WorkspaceColumn, type WorkspaceLayout, type WorkspaceWindow,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { useSettingsSaved } from "@/components/settings-signal";
import { FloatWindowShell, SideThreadBody, SideThreadPopover, type SideThreadHandlers } from "./side-thread";
import { PanelBody, useSidePanel } from "./panel/side-panel";
import { clampPanelFraction, itemKey, PANEL_WIDTH_KEY, resizePanelByPixels } from "./panel/panel-store";
import { resizeSideThread, type SideThreadResizeEdge, type SideThreadViewport } from "./side-thread-float";
import type { SidePassage, SideThreadAnchor, SideThreadState } from "./use-side-thread";

/** Everything a workspace chat window needs, supplied by the /tiles route. */
export interface TiledChatPayload {
	id: string;
	title: string;
	kind?: "teach" | "practice";
	startMode?: "scratch" | "check";
	filesHref?: string;
	placement?: ChatPlacement;
	initialMessages: LhMessage[];
	initialError?: string;
	initiallyInFlight?: boolean;
	initiallyCompacting?: boolean;
	initialConfigured?: boolean;
}

/** One follow-up window as supplied by Chat's `useSideThread` seam. The public
 *  shape of `SideThreadPopover`/`SideThreadBody` is unchanged; this only carries
 *  the handlers through to whichever shell the layout picks. */
export type WorkspaceFollowup = SideThreadHandlers & {
	state: SideThreadState;
	depth: number;
	/** T50: collapsed follow-ups stay in the registry but are never drawn here;
	 *  Chat renders their bottom-left pill instead. */
	collapsed?: boolean;
	/** T51: reply arrived while this follow-up was collapsed and unfocused. */
	unread?: boolean;
	parentThreadId?: string;
	frame?: Frame | null;
	focused?: boolean;
	arranged?: boolean;
	onModelChange?: (model?: ChatSettings["model"]) => void;
	openNested?: (parentThreadId: string, passage: SidePassage, anchor: SideThreadAnchor) => void;
	onCollapse?: () => void;
	onArrange?: () => void;
	onFocus?: () => void;
	onFrame?: (frame: Frame) => void;
	composer?: () => HTMLElement | null;
};

type Drop =
	| { kind: "dock"; edge: "left" | "right" | "top" | "bottom"; columnId?: string; width: number }
	| { kind: "move"; columnId: string; index: number }
	| { kind: "undock"; frame: Frame }
	| { kind: "stack"; ontoId: string }
	| { kind: "reorderTab"; toColumnId: string; toSlot: number; toIndex: number }
	| { kind: "split"; mode: "tile" | "float"; columnId?: string; index?: number; frame?: Frame };

interface DragState {
	id: string;
	edge: "left" | "right" | "top" | "bottom" | null;
	preview: { left: number; top: number; width: number; height: number } | null;
	insert: { columnId: string; index: number } | null;
	floatFrame: Frame | null;
	/** T35: a 2 px accent line over the stack being dropped onto. */
	stackLine: { left: number; top: number; width: number } | null;
	/** T35: a 2 px insertion line between tabs of one strip. */
	tabInsert: { left: number; top: number; height: number } | null;
}

/** T36 overview card drag. `action` is resolved on every move by the pure
 *  helper; `moved` separates a click (focus + exit) from a drop (stay open). */
interface OverviewDragState {
	id: string;
	moved: boolean;
	target: OverviewDropTarget | null;
	action: WorkspaceAction | null;
	preview: PreviewRect | null;
}

/** T36 — double-↑ and the 24 px overview snap band. */
const MAXIMIZE_DOUBLE_TAP_MS = 400;
const OVERVIEW_SNAP_MARGIN = 24;

/** Which slot (if any) holds `id`, with its stable column/slot indices. */
function slotOf(layout: WorkspaceLayout, id: string): {
	column: WorkspaceColumn; slots: string[][]; slotIndex: number; slot: string[];
} | null {
	for (const column of layout.columns) {
		const slots = column.slots ?? column.windows.map((window) => [window]);
		for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
			const slot = slots[slotIndex]!;
			if (slot.includes(id)) return { column, slots, slotIndex, slot };
		}
	}
	return null;
}

const NARROW = 900;

/**
 * T59: a resize chord may only retarget a window that is actually drawn. A
 * collapsed follow-up keeps both its registry entry and its docked slot but
 * renders no tile, so `resizeTargetId` alone would resize an invisible one.
 * When the focused target is hidden, fall back to the first rendered docked
 * id; with none rendered (including a float-only layout) return null so the
 * chord nudges the chat↔workspace split instead.
 */
function visibleResizeTargetId(layout: WorkspaceLayout, renderable: Record<string, WorkspaceWindow>): string | null {
	const target = resizeTargetId(layout);
	if (target && Object.hasOwn(renderable, target)) return target;
	for (const column of layout.columns) {
		for (const slot of column.slots ?? column.windows.map((id) => [id])) {
			for (const id of slot) if (Object.hasOwn(renderable, id)) return id;
		}
	}
	return null;
}

/** Floating frames are clamped against the browser viewport. The macOS native
 *  corner is already handled by the follow-up popover's own placement. */
function floatViewport(): SideThreadViewport {
	return { width: window.innerWidth, height: window.innerHeight };
}

export function Workspace({ chatId, workspaceChats, followups, renderChat }: {
	chatId: string;
	workspaceChats?: Record<string, TiledChatPayload>;
	followups?: readonly WorkspaceFollowup[];
	/** Chat supplies its own `<Chat tiled …>` body for chat windows, keeping the
	 *  heavy session module out of this component's import graph. */
	renderChat?: (payload: TiledChatPayload, index: number, focused: boolean) => ReactNode;
}) {
	const router = useRouter();
	const panel = useSidePanel();
	const rootRef = useRef<HTMLElement>(null);
	const areaRef = useRef<HTMLDivElement>(null);
	const floatNodes = useRef(new Map<string, HTMLDivElement>());
	const layoutRef = useRef<WorkspaceLayout>(emptyWorkspaceLayout());
	const [layout, setLayout] = useState<WorkspaceLayout>(emptyWorkspaceLayout());
	layoutRef.current = layout;
	// T47: the files strip only exists on subject chats, and only until the
	// panel provider registers the real `files:files` item. These refs let the
	// hydration/reconcile effects see both without re-subscribing.
	const panelSubjectRef = useRef(panel?.subjectId);
	panelSubjectRef.current = panel?.subjectId;
	const freshStripRef = useRef(false);
	// Pre-maximize layout, held only for the matching ws-restore. A restore
	// with no snapshot floats the focused window centred instead.
	const maximizeSnapshotRef = useRef<WorkspaceLayout | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [narrowOpen, setNarrowOpen] = useState(true);
	const [total, setTotal] = useState(1400);
	const [fraction, setFraction] = useState(0.5);
	const [drag, setDrag] = useState<DragState | null>(null);
	// T46: which resize handle is being dragged. A theme-token background is
	// held for the whole gesture (no opacity/brightness dimming, T44).
	const [resizingHandle, setResizingHandle] = useState<string | null>(null);

	// T52 — idle fade state for floating follow-ups. Hover and keyboard focus
	// are tracked per window id; `activeFloatId` covers an in-flight drag or
	// resize (including all eight resize handles). None of these ever call
	// DOM .focus(): they only feed the pure followUpOpacity decision.
	const [hoveredFloatId, setHoveredFloatId] = useState<string | null>(null);
	const [keyboardFloatId, setKeyboardFloatId] = useState<string | null>(null);
	const [activeFloatId, setActiveFloatId] = useState<string | null>(null);
	const [idleFadeOn, setIdleFadeOn] = useState(true);

	// T36 — one boolean for the shortcut, the double-↑ gesture and the button.
	// The ref mirrors it so the document Esc listener always sees the current
	// value (including a second Esc in the same tick as a drag cancel).
	const [overview, setOverview] = useState(false);
	const overviewRef = useRef(false);
	const [overviewDrag, setOverviewDrag] = useState<OverviewDragState | null>(null);
	const overviewDragRef = useRef<OverviewDragState | null>(null);
	const overviewDragCancelRef = useRef<(() => void) | null>(null);
	const overviewNodeRef = useRef<HTMLDivElement>(null);
	const maximizeTapRef = useRef<number | null>(null);
	const maximizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	// T33 — the one horizontal wheel router. Every piece of mutable gesture
	// state is a ref so the single host listener never re-subscribes.
	const wheelStateRef = useRef<WheelRouterState>(createWheelRouterState());
	// Element identity, not `data-swipe-x` id: compact readers share
	// "reader-pages", so an id lookup can scroll the wrong (bottom-most) one.
	// `null` means the tiling row.
	const wheelTargetRef = useRef<HTMLElement | null>(null);
	const wheelPendingRef = useRef<{ element: HTMLElement | null; dx: number } | null>(null);
	const wheelRafRef = useRef<number | null>(null);
	const wheelIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const followupByThread = useMemo(() => {
		const map: Record<string, WorkspaceFollowup> = {};
		for (const followup of followups ?? []) map[followup.state.threadId] = followup;
		return map;
	}, [followups]);
	const followupByThreadRef = useRef(followupByThread); followupByThreadRef.current = followupByThread;

	// T50: the registry keeps EVERY managed follow-up, collapsed ones included.
	// That is what preserves a pill's stored slot/frame through reconcile and
	// lets a nested child resolve a collapsed parent. Only the renderable subset
	// is drawn; Chat owns the bottom-left pills for the rest.
	const followupRefs = useMemo<FollowupWindowRef[]>(() => (followups ?? []).map((followup) => ({
		threadId: followup.state.threadId,
		collapsed: followup.collapsed,
		parentThreadId: followup.parentThreadId ?? followup.state.parentThreadId,
	})), [followups]);
	const followupIds = useMemo(() => followupRegistryIds(followupRefs), [followupRefs]);
	const renderableIds = useMemo(() => new Set(followupRenderableIds(followupRefs)), [followupRefs]);

	// The registry is derived from the durable sources; it is never itself
	// persisted. A stale stored id is simply pruned on the next reconcile.
	const registry = useMemo(() => {
		const map: Record<string, WorkspaceWindow> = {};
		for (const id of followupIds) {
			const followup = followupByThread[id.slice("followup:".length)]!;
			map[id] = { id, kind: "followup", refId: followup.state.threadId,
				title: threadPillTitle(followup.state.messages.find((message) => message.role === "user")?.text ?? "Follow-up") };
		}
		for (const item of panel?.items ?? []) {
			const refId = itemKey(item);
			// T41: subject files share one tabs stack. Citation instances
			// (`pdf:m1#1`) are panel items too, so they join it as well; figures
			// and the `files:files` picker stay unstacked.
			const stackKey = item.kind === "pdf" || item.kind === "note" ? "files" : undefined;
			map[`reader:${refId}`] = { id: `reader:${refId}`, kind: "reader", refId, title: item.title || "Reader",
				...(stackKey ? { stackKey } : {}) };
		}
		if (workspaceChats) {
			for (const [id, payload] of Object.entries(workspaceChats)) {
				if (id === chatId) continue; // the host is the transcript, not a window
				map[`chat:${id}`] = { id: `chat:${id}`, kind: "chat", refId: id, title: payload.title || id };
			}
		}
		return map;
	}, [followupIds, followupByThread, panel?.items, workspaceChats, chatId]);
	const registryRef = useRef(registry); registryRef.current = registry;
	const signature = Object.keys(registry).sort().join("|");

	// Render-only projection. Collapsed follow-ups have no tile, tab, float,
	// popover or overview card — but their registry entry (and layout record)
	// above is deliberately left untouched.
	const renderRegistry = useMemo(() => {
		const map: Record<string, WorkspaceWindow> = {};
		for (const [id, window] of Object.entries(registry)) {
			if (window.kind === "followup" && !renderableIds.has(id)) continue;
			map[id] = window;
		}
		return map;
	}, [registry, renderableIds]);
	// T59: the keyboard listener is registered once, so it reads what is drawn
	// through a ref rather than capturing this render's projection.
	const renderRegistryRef = useRef(renderRegistry); renderRegistryRef.current = renderRegistry;

	const chatIndexById = useMemo(() => {
		const map: Record<string, number> = {};
		Object.keys(registry).filter((id) => registry[id]!.kind === "chat").forEach((id, index) => { map[id] = index; });
		return map;
	}, [registry]);

	const narrow = total < NARROW;
	// Only the left/right snap zones survive on phone-sized boards.
	const shortRef = useRef(false);
	shortRef.current = total < 640;

	// Hydration-safe storage read. A saved `lh:workspace:<chatId>` record is
	// never overwritten; the old follow-up record is only consulted when the
	// new key is absent (and is never written back). A missing/cleared — or
	// corrupt — key on a subject chat starts from the default files strip.
	useEffect(() => {
		let parsed: WorkspaceLayout | null = null;
		let raw: string | null = null;
		try {
			raw = window.localStorage.getItem(workspaceStorageKey(chatId));
			if (raw) parsed = parseWorkspaceLayout(raw);
			if (!parsed && raw === null) {
				const old = window.localStorage.getItem(sideWindowsStorageKey(chatId));
				parsed = layoutFromSideWindows(old);
			}
			if (!parsed && panelSubjectRef.current) {
				parsed = defaultWorkspaceLayout();
				freshStripRef.current = true;
			}
			const stored = Number(window.localStorage.getItem(PANEL_WIDTH_KEY));
			if (stored > 0 && stored < 1) setFraction(stored);
		} catch { /* private mode / corrupt record: start empty */ }
		if (parsed) setLayout(parsed);
		setLoaded(true);
	}, [chatId]);

	// Reconcile durable sources with the view layout: add new windows, prune
	// closed ones. A nested follow-up opens in a fresh column right of its
	// parent (parent untouched); other follow-ups keep their old floating
	// placement; reader/chat windows arrive docked in a fresh column on the right.
	useEffect(() => {
		if (!loaded) return;
		setLayout((previous) => {
			const registryNow = registryRef.current;
			const valid = new Set(Object.keys(registryNow));
			// On a fresh subject chat the provider may not have registered the
			// `files:files` item yet. Keep the default strip's id valid until it
			// does, then drop the guard so a later close is never undone.
			if (freshStripRef.current && !Object.hasOwn(registryNow, FILES_WINDOW_ID)) {
				valid.add(FILES_WINDOW_ID);
			} else {
				freshStripRef.current = false;
			}
			let next = parseWorkspaceLayout(serializeWorkspaceLayout(previous), [...valid]) ?? emptyWorkspaceLayout();
			const present = new Set<string>([
				...next.columns.flatMap((column) => (column.slots ?? column.windows.map((window) => [window])).flat()),
				...Object.keys(next.floating),
			]);
			for (const id of valid) {
				if (present.has(id)) continue;
				const window = registryNow[id]!;
				if (window.kind === "followup") {
					const parentThreadId = followupByThreadRef.current[window.refId]?.state.parentThreadId;
					if (parentThreadId) {
						// Nested follow-ups open beside their parent (parent stays
						// open), through the invariant-preserving core helper.
						next = openNestedFollowup(next, id, "followup:" + parentThreadId);
					} else {
						const source = followupByThreadRef.current[window.refId]?.frame;
						const frame: Frame = source ? { ...source } : { x: 80, y: 80, width: 416, height: 400 };
						next = workspaceReducer(next, { type: "undock", id, frame });
						if (next.focusedId === null) next = workspaceReducer(next, { type: "focus", id });
					}
				} else {
					const action = newWindowAction(next, window);
					// T47: a plain right dock would land AFTER the strip. Route
					// new readers/citations/figures/chats to a fresh column just
					// to its left so the strip stays pinned to the right edge.
					if (action.type === "dock" && action.edge === "right" && id !== FILES_WINDOW_ID
						&& next.columns.some((column) => isFilesStripColumn(column))) {
						next = workspaceReducer(next, { type: "dockBeforeFilesStrip", id, width: action.width });
					} else next = workspaceReducer(next, action);
				}
			}
			return next;
		});
	}, [chatId, signature, loaded]);

	// T51: the manager owns the collapse flag; mirror it into the persisted
	// layout. The placement-free action leaves a docked slot (and its width) or
	// an exact float frame untouched, so uncollapse restores it verbatim.
	useEffect(() => {
		if (!loaded) return;
		setLayout((previous) => {
			let next = previous;
			for (const followup of followups ?? []) {
				const id = `followup:${followup.state.threadId}`;
				const collapsed = followup.collapsed === true;
				if ((next.collapsed[id] ?? false) === collapsed) continue;
				next = setWindowCollapsed(next, id, collapsed);
			}
			return next;
		});
	}, [followups, loaded]);

	useEffect(() => {
		if (!loaded) return;
		const timer = setTimeout(() => {
			try { window.localStorage.setItem(workspaceStorageKey(chatId), serializeWorkspaceLayout(layout)); } catch { /* best effort */ }
		}, 150);
		return () => clearTimeout(timer);
	}, [layout, chatId, loaded]);

	// Measure the host (transcript + workspace) for the width fraction and the
	// narrow full-screen overlay. Both stay live across window/sidebar resizes.
	useEffect(() => {
		const parent = rootRef.current?.parentElement;
		if (!parent) return;
		const measure = () => setTotal(Math.max(1, parent.clientWidth));
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(parent);
		return () => observer?.disconnect();
	}, []);

	const focusWindow = useCallback((id: string) => {
		// focusTab also marks the tab active in its stack (a no-entry change for
		// floating windows and single-member slots).
		setLayout((previous) => focusTab(previous, id));
		followupByThreadRef.current[windowIdToThread(id)]?.onFocus?.();
	}, []);

	// A click anywhere on a floating window (the shell's pointerdown, including
	// a follow-up popover's drag header) raises it above the others. The reducer
	// reorders zOrder/floating once, so no duplicate insertion can occur.
	const bringToFrontWindow = useCallback((id: string) => {
		setLayout((previous) => workspaceReducer(previous, { type: "bringToFront", id }));
		followupByThreadRef.current[windowIdToThread(id)]?.onFocus?.();
	}, []);

	function windowIdToThread(id: string): string {
		return id.startsWith("followup:") ? id.slice("followup:".length) : "";
	}

	// T42 — opt-in focus-follows-mouse. A ref (not state) keeps the hover
	// handlers stable and always sees the latest saved General section.
	const focusFollowsMouseRef = useRef(false);
	const readFocusFollowsMouse = useCallback(async () => {
		let enabled = false;
		try {
			const response = await fetch("/api/settings");
			if (response.ok) {
				const body = await response.json() as { settings?: unknown } | null;
				enabled = resolveSettings(sanitizeUserSettings(body?.settings ?? null)).general.focusFollowsMouse;
			}
		} catch {
			// Missing/malformed settings resolve to the factory default (OFF).
		}
		focusFollowsMouseRef.current = enabled;
	}, []);
	useEffect(() => { void readFocusFollowsMouse(); }, [readFocusFollowsMouse]);
	useSettingsSaved((section) => { if (section === "general") void readFocusFollowsMouse(); });

	// T52 — device-local opt-out. Absent/junk storage and a failing
	// localStorage both mean enabled; an event from Settings updates open
	// windows without a reload. No /api/settings round trip or schema change.
	const readIdleFade = useCallback(() => {
		let raw: string | null = null;
		try { raw = window.localStorage.getItem(IDLE_FADE_STORAGE_KEY); } catch { /* private mode: default on */ }
		setIdleFadeOn(idleFadeEnabled(raw));
	}, []);
	useEffect(() => {
		readIdleFade();
		window.addEventListener(IDLE_FADE_EVENT, readIdleFade);
		return () => window.removeEventListener(IDLE_FADE_EVENT, readIdleFade);
	}, [readIdleFade]);

	// T52 — clear per-window interaction ids when their window leaves the
	// floating registry (close, dock-on-drop or reconcile prune). React does
	// not reliably fire pointerleave/blur on unmount, and a reopened follow-up
	// reuses its `followup:<threadId>` id, so a stale id would wrongly keep the
	// fresh window opaque until the next real pointer/focus event.
	const floatingIds = useMemo(() => new Set(Object.keys(layout.floating)), [layout.floating]);
	useEffect(() => {
		if (hoveredFloatId !== null && !floatingIds.has(hoveredFloatId)) setHoveredFloatId(null);
		if (keyboardFloatId !== null && !floatingIds.has(keyboardFloatId)) setKeyboardFloatId(null);
		if (activeFloatId !== null && !floatingIds.has(activeFloatId)) setActiveFloatId(null);
	}, [floatingIds, hoveredFloatId, keyboardFloatId, activeFloatId]);

	const hoverFocus = useCallback((id: string) => {
		if (!focusFollowsMouseRef.current) return;
		if (isTypingElement(document.activeElement)) return;
		// Only layout actions change focus/z-order — never DOM .focus(), so
		// hovering cannot steal the caret from a text field.
		if (Object.hasOwn(layoutRef.current.floating, id)) bringToFrontWindow(id);
		else focusWindow(id);
	}, [bringToFrontWindow, focusWindow]);

	const removeFromLayout = useCallback((id: string) => {
		setLayout((previous) => workspaceReducer(previous, { type: "close", id }));
	}, []);

	const closeWindow = useCallback((id: string) => {
		const window = registryRef.current[id];
		if (!window) return;
		removeFromLayout(id);
		if (window.kind === "followup") followupByThreadRef.current[window.refId]?.onClose?.();
		else if (window.kind === "reader") panel?.close(window.refId);
		else {
			const remaining = Object.keys(registryRef.current)
				.filter((candidate) => candidate !== id && candidate.startsWith("chat:"))
				.map((candidate) => candidate.slice("chat:".length));
			router.replace(`/tiles?ids=${remaining.join(",")}`);
		}
	}, [panel, removeFromLayout, router]);

	const setFrame = useCallback((id: string, next: Frame) => {
		setLayout((previous) => workspaceReducer(previous, { type: "setFrame", id, frame: next }));
		const followup = followupByThreadRef.current[windowIdToThread(id)];
		followup?.onFrame?.(next);
	}, []);

	// /tiles deep links and the sidebar "Open in tile" event keep working:
	// a known id is focused, an unknown id asks the force-dynamic route for a
	// fresh payload (which then appears through `workspaceChats`).
	useEffect(() => {
		if (!workspaceChats) return;
		const onAdd = (event: Event) => {
			const id = (event as CustomEvent<{ id: string }>).detail?.id;
			if (!id) return;
			if (Object.hasOwn(workspaceChats, id)) {
				if (id !== chatId) focusWindow(`chat:${id}`);
				return;
			}
			router.replace(`/tiles?ids=${[...Object.keys(workspaceChats), id].join(",")}`);
		};
		window.addEventListener("lh:tiles-add", onAdd);
		return () => window.removeEventListener("lh:tiles-add", onAdd);
	}, [workspaceChats, chatId, focusWindow, router]);

	const startHostResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
		event.preventDefault();
		const parent = rootRef.current?.parentElement;
		if (!parent) return;
		const rect = parent.getBoundingClientRect();
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		let last = fraction;
		let lastX = event.clientX;
		const move = (e: PointerEvent) => {
			const dx = e.clientX - lastX;
			lastX = e.clientX;
			last = clampPanelFraction((rect.right - e.clientX) / rect.width, rect.width);
			setFraction(last);
			// Dragging the chat↔workspace splitter left (dx < 0) grows the
			// right-side main column; the stored fraction is persisted on up.
			setLayout((previous) => resizeMainColumn(previous, -dx));
		};
		const up = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", up);
			try { window.localStorage.setItem(PANEL_WIDTH_KEY, String(last)); } catch { /* best effort */ }
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", up);
	}, [fraction]);

	/** T59: nudge the chat↔workspace split by ±40 px. Seed from the CLAMPED
	 *  fraction the host actually renders: after a viewport shrink the raw
	 *  state can be stale (e.g. 0.85 from a wide host, now clamped to 0.7),
	 *  and adding to it would first re-clamp with no visible movement. */
	const nudgeSplit = useCallback((dx: number) => {
		const base = clampPanelFraction(fraction, total);
		const next = resizePanelByPixels(base, dx, total);
		setFraction(next);
		try { window.localStorage.setItem(PANEL_WIDTH_KEY, String(next)); } catch { /* best effort */ }
	}, [fraction, total]);

	const lastColumn = layout.columns[layout.columns.length - 1];
	const lastAnchor = lastColumn?.windows[0] ?? lastColumn?.slots?.[0]?.[0] ?? "";
	const lastStrip = lastColumn ? isFilesStripColumn(lastColumn) : false;
	const lastWidth = lastColumn
		? layout.sizes?.[lastAnchor]?.width ?? (lastStrip ? FILES_STRIP_WIDTH : lastColumn.width)
		: 0;
	const lastMinWidth = lastStrip ? FILE_COLUMN_MIN_WIDTH : MIN_COLUMN_WIDTH;

	/** Keyboard equivalent of the column pointer drag: ±40px through the same
	 *  reducer, so clamps and width overrides stay identical for both inputs. */
	const onColumnDividerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>, index: number) => {
		const dx = event.key === "ArrowLeft" ? -40 : event.key === "ArrowRight" ? 40 : 0;
		if (!dx) return;
		event.preventDefault();
		event.stopPropagation();
		setLayout((previous) => workspaceReducer(previous, { type: "resizeColumn", index, dx }));
	}, []);

	const startColumnResize = useCallback((index: number, trailing = false) => (event: ReactPointerEvent<HTMLDivElement>) => {
		event.preventDefault();
		event.stopPropagation();
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		const key = trailing ? "trailing" : `column-${index}`;
		setResizingHandle(key);
		// The reducer adds dx to the CURRENT column width, so feed it the
		// per-move delta. Passing cumulative travel would add the whole drag
		// distance on every pointermove and slam the column into its minimum.
		let lastX = event.clientX;
		const move = (e: PointerEvent) => {
			const dx = e.clientX - lastX;
			lastX = e.clientX;
			setLayout((previous) => workspaceReducer(previous, { type: "resizeColumn", index, dx }));
		};
		const up = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", up);
			setResizingHandle(null);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", up);
	}, []);

	const relativeColumnRect = useCallback((columnId: string | null | undefined) => {
		if (!columnId || !areaRef.current) return null;
		const element = areaRef.current.querySelector<HTMLElement>(`[data-testid="workspace-column-${columnId}"]`);
		const area = areaRef.current.getBoundingClientRect();
		const rect = element?.getBoundingClientRect();
		if (!rect) return null;
		return { left: rect.left - area.left, top: rect.top - area.top, width: rect.width, height: rect.height };
	}, []);

	const insertionIndex = useCallback((columnId: string, y: number) => {
		const column = areaRef.current?.querySelector<HTMLElement>(`[data-testid="workspace-column-${columnId}"]`);
		const children = Array.from(column?.querySelectorAll<HTMLElement>('[data-testid="workspace-window"]') ?? []);
		for (let i = 0; i < children.length; i++) {
			const rect = children[i]!.getBoundingClientRect();
			if (y < rect.top + rect.height / 2) return i;
		}
		return children.length;
	}, []);

	/** Where a tab would land inside one strip (left half of a tab = before it). */
	const tabInsertionIndex = useCallback((strip: HTMLElement, x: number): number => {
		const tabs = Array.from(strip.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]'));
		for (let i = 0; i < tabs.length; i++) {
			const rect = tabs[i]!.getBoundingClientRect();
			if (x < rect.left + rect.width / 2) return i;
		}
		return tabs.length;
	}, []);

	const widthOf = useCallback((id: string, previous: WorkspaceLayout) => {
		const column = previous.columns.find((candidate) =>
			(candidate.slots ?? candidate.windows.map((window) => [window])).some((slot) => slot.includes(id)));
		return column?.width ?? previous.floating[id]?.width ?? DEFAULT_COLUMN_WIDTH;
	}, []);

	// A docked slot's height lives only in the DOM, not in the pure layout.
	// Measure the rendered tile (the slot anchor, so tabbed slots report one
	// height) and hand it to sizeWindow for the first keyboard height nudge —
	// otherwise that nudge would seed from the 120px floor and collapse a
	// normal, hundreds-of-pixels-tall tile on the first press.
	const measuredSlotHeight = useCallback((id: string, previous: WorkspaceLayout): number | undefined => {
		let anchor: string | null = null;
		for (const column of previous.columns) {
			for (const slot of column.slots ?? column.windows.map((window) => [window])) {
				if (slot.includes(id)) { anchor = slot[0]!; break; }
			}
			if (anchor) break;
		}
		const tile = areaRef.current?.querySelector<HTMLElement>(`[data-window-id="${anchor ?? id}"]`);
		const height = tile?.getBoundingClientRect().height;
		return height !== undefined && Number.isFinite(height) && height > 0 ? height : undefined;
	}, []);

	// ── T36 overview control. One boolean shared by the chord, the double-↑
	// gesture and the toolbar button. The ref mirrors state so the document
	// Esc listener sees the current value even within one tick.
	const setOverviewOpen = useCallback((open: boolean) => {
		overviewRef.current = open;
		setOverview(open);
	}, []);
	const toggleOverview = useCallback(() => setOverviewOpen(!overviewRef.current), [setOverviewOpen]);

	const resetMaximizeTap = useCallback(() => {
		if (maximizeTimerRef.current !== null) {
			clearTimeout(maximizeTimerRef.current);
			maximizeTimerRef.current = null;
		}
		maximizeTapRef.current = null;
	}, []);

	const noteMaximizePress = useCallback(() => {
		const now = Date.now();
		if (isDoubleTap(maximizeTapRef.current, now, MAXIMIZE_DOUBLE_TAP_MS)) {
			resetMaximizeTap(); // the state resets after firing
			toggleOverview();
			return;
		}
		maximizeTapRef.current = now;
		if (maximizeTimerRef.current !== null) clearTimeout(maximizeTimerRef.current);
		maximizeTimerRef.current = setTimeout(() => {
			maximizeTimerRef.current = null;
			maximizeTapRef.current = null;
		}, MAXIMIZE_DOUBLE_TAP_MS);
	}, [resetMaximizeTap, toggleOverview]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			// Any other key restores the no-pending-press state. Comparing
			// against the LIVE binding means a rebind resets it as well.
			if (eventBinding(event) !== bindingForAction("ws-maximize")) resetMaximizeTap();
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("blur", resetMaximizeTap);
		window.addEventListener(KEYMAP_CHANGED_EVENT, resetMaximizeTap);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("blur", resetMaximizeTap);
			window.removeEventListener(KEYMAP_CHANGED_EVENT, resetMaximizeTap);
			if (maximizeTimerRef.current !== null) clearTimeout(maximizeTimerRef.current);
		};
	}, [resetMaximizeTap]);

	useEffect(() => {
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			// Claim Esc only while the overview is actually open. Otherwise this
			// document listener would swallow the global abort chain (and other
			// document-level Esc owners) for every mounted workspace. A layer
			// stacked above the overview may also have claimed the key already.
			if (!overviewRef.current || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			// One Esc, one layer: cancel a card drag first, then exit.
			if (overviewDragRef.current || overviewDragCancelRef.current) {
				overviewDragCancelRef.current?.();
				overviewDragRef.current = null;
				setOverviewDrag(null);
				return;
			}
			setOverviewOpen(false);
		};
		document.addEventListener("keydown", onEscape);
		return () => document.removeEventListener("keydown", onEscape);
	}, [setOverviewOpen]);

	useEffect(() => {
		const onOverview = () => toggleOverview();
		window.addEventListener(kbdEventForAction("ws-overview"), onOverview);
		return () => window.removeEventListener(kbdEventForAction("ws-overview"), onOverview);
	}, [toggleOverview]);

	// ── T32 keyboard control. One window listener per workspace chord; the
	// listener map is built once and delegates to a ref so every press sees
	// the current layout/registry/callbacks without re-subscribing.
	function centeredFrame(id: string): Frame {
		const existing = layoutRef.current.floating[id];
		const view = floatViewport();
		const width = existing?.width ?? Math.min(DEFAULT_COLUMN_WIDTH, Math.max(200, Math.round(view.width * 0.6)));
		const height = existing?.height ?? 320;
		return {
			x: Math.max(0, Math.round((view.width - width) / 2)),
			y: Math.max(0, Math.round((view.height - height) / 2)),
			width,
			height,
		};
	}

	const handleWorkspaceKey = (action: KeyAction) => {
		// T36: the first ↑ maximizes (02 behavior, unchanged); a matching second
		// press inside the window toggles the overview behind that maximized
		// layout. A non-matching key resets the pending press via keydown.
		if (action === "ws-maximize") noteMaximizePress();
		// Row paging needs no focused tile: measure the first slot's width and
		// move one window along the horizontal tiling row, clamped to its bounds.
		if (action === "ws-scroll-prev" || action === "ws-scroll-next") {
			const area = areaRef.current;
			if (!area) return;
			const slot = area.querySelector<HTMLElement>('[data-testid^="workspace-column-"]');
			const windowWidth = slot?.getBoundingClientRect().width ?? area.clientWidth;
			area.scrollLeft = rowPageScroll(area.scrollLeft, area.scrollWidth, area.clientWidth,
				windowWidth, action === "ws-scroll-next" ? 1 : -1);
			return;
		}
		const current = layoutRef.current;
		// T46: the resize chords work before the user clicks a lone window —
		// they target the focused DOCKED window, else the first docked one.
		// Every other shortcut still requires an explicit focus.
		if (action === "ws-reset-size") {
			setLayout((previous) => resetSizes(previous, areaRef.current?.clientWidth ?? total));
			return;
		}
		const isWidthResize = action === "ws-grow-width" || action === "ws-shrink-width";
		const isResizeAction = isWidthResize || action === "ws-grow-height" || action === "ws-shrink-height";
		// T59: only a window that is actually drawn may be resized. A collapsed
		// follow-up keeps its slot but has no tile; a float-only layout has no
		// docked tile at all. Both leave no resize target, so the width chord
		// falls through to the chat↔workspace split.
		const id = isResizeAction ? visibleResizeTargetId(current, renderRegistryRef.current) : current.focusedId;
		if (!id) {
			// Height has no meaning for an empty area, so it stays a no-op.
			if (isWidthResize) nudgeSplit(action === "ws-grow-width" ? 40 : -40);
			return;
		}
		switch (action) {
			case "ws-prev-tab":
			case "ws-next-tab": {
				const target = nextTabId(current, id, action === "ws-next-tab" ? 1 : -1);
				if (!target) return; // no-op for a floating window or single tab
				setLayout((previous) => focusTab(previous, target));
				break;
			}
			case "ws-snap-left":
			case "ws-snap-right": {
				const edge = action === "ws-snap-left" ? "left" : "right";
				setLayout((previous) => workspaceReducer(previous, { type: "dock", id, edge, width: widthOf(id, previous) }));
				break;
			}
			case "ws-maximize": {
				// The first press snapshots the live layout; a second press is a
				// visual no-op and must NOT replace that snapshot with the already
				// maximized record (otherwise restore appears to do nothing).
				if (!maximizeSnapshotRef.current
					&& !(current.columns.length === 1 && Object.keys(current.floating).length === 0))
					maximizeSnapshotRef.current = current;
				const hostWidth = Math.max(MIN_COLUMN_WIDTH, Math.round(areaRef.current?.clientWidth ?? total));
				// Empty the auxiliary records too: the ids they name just lost
				// their slot/float placements and would otherwise survive until
				// the next parse prunes them.
				const empty = {
					...current, columns: [], floating: {}, focusedId: null,
					collapsed: {}, sizes: {}, zOrder: [],
				} satisfies WorkspaceLayout;
				setLayout(workspaceReducer(empty, { type: "dock", id, edge: "left", width: hostWidth }));
				break;
			}
			case "ws-restore": {
				const snapshot = maximizeSnapshotRef.current;
				maximizeSnapshotRef.current = null;
				if (snapshot) setLayout(snapshot);
				else setLayout((previous) => workspaceReducer(previous, { type: "undock", id, frame: centeredFrame(id) }));
				break;
			}
			case "ws-col-prev":
			case "ws-col-next": {
				const at = current.columns.findIndex((column) =>
					(column.slots ?? column.windows.map((window) => [window])).some((slot) => slot.includes(id)));
				if (at < 0) return;
				const target = at + (action === "ws-col-prev" ? -1 : 1);
				const column = current.columns[target];
				if (target < 0 || target >= current.columns.length || !column) return;
				setLayout((previous) => workspaceReducer(previous, { type: "move", id, columnId: column.id, index: 0 }));
				break;
			}
			case "ws-close":
				closeWindow(id);
				break;
			case "ws-toggle-float":
				if (id in current.floating)
					setLayout((previous) => workspaceReducer(previous, { type: "dock", id, edge: "right", width: widthOf(id, previous) }));
				else
					setLayout((previous) => workspaceReducer(previous, { type: "undock", id, frame: centeredFrame(id) }));
				break;
			// T34 — ±40 px on the focused window. Docked windows store a
			// slot-anchored override (the column renders its width, the flex
			// item its height); floating windows have their frame updated in
			// place. `id` is guaranteed non-null above, so no-focus is a no-op.
			case "ws-grow-width":
				setLayout((previous) => sizeWindow(previous, id, 40, 0));
				break;
			case "ws-shrink-width":
				setLayout((previous) => sizeWindow(previous, id, -40, 0));
				break;
			case "ws-grow-height":
				setLayout((previous) => sizeWindow(previous, id, 0, 40, measuredSlotHeight(id, previous)));
				break;
			case "ws-shrink-height":
				setLayout((previous) => sizeWindow(previous, id, 0, -40, measuredSlotHeight(id, previous)));
				break;
			// T40 — stack the focused window as a tab onto its nearest distinct
			// predecessor in focus order; split pulls the active tab back out
			// into a fresh neighbour slot. Both reuse the existing reducer actions.
			case "ws-stack": {
				const onto = stackTargetForFocus(current, id);
				if (onto) setLayout((previous) => workspaceReducer(previous, { type: "stack", id, ontoId: onto }));
				break;
			}
			case "ws-split-tab":
				setLayout((previous) => workspaceReducer(previous, { type: "split", id, mode: "tile" }));
				break;
			default: {
				const focus = /^ws-focus-(\d)$/.exec(action);
				if (!focus) return;
				const target = workspaceFocusOrder(current)[Number(focus[1]) - 1];
				if (!target) return;
				// T35: a stack renders its ACTIVE tab, and workspaceFocusOrder puts
				// that tab first, so focusing it leaves the accent on the tile the
				// user actually sees.
				focusWindow(target);
				break;
			}
		}
	};
	const workspaceKeyRef = useRef(handleWorkspaceKey);
	workspaceKeyRef.current = handleWorkspaceKey;

	useEffect(() => {
		const handlers = new Map<KeyAction, (event: Event) => void>();
		for (const def of KEYBOARD_ACTIONS) {
			if (def.scope !== "workspace" || def.displayOnly) continue;
			const handler = (event: Event) => {
				if (event.defaultPrevented) return;
				// T59: gate on what is drawn, not the registry — a collapsed
				// follow-up keeps its entry but has no tile. Width chords stay
				// live so the handler's fallback can nudge the host split.
				if (!Object.keys(renderRegistryRef.current).length
					&& def.id !== "ws-grow-width" && def.id !== "ws-shrink-width") return;
				workspaceKeyRef.current(def.id);
			};
			handlers.set(def.id, handler);
			window.addEventListener(kbdEventForAction(def.id), handler);
		}
		return () => {
			for (const [action, handler] of handlers) window.removeEventListener(kbdEventForAction(action), handler);
		};
	}, []);

	// ── T33 wheel router. ONE non-passive listener on the workspace host (not
	// window): dialogs and the composer keep their own wheel handling, and the
	// reader's ctrl/meta zoom listener runs first and leaves these events alone.
	useEffect(() => {
		const host = rootRef.current;
		if (!host) return;
		const onWheel = (event: WheelEvent) => {
			if (event.ctrlKey || event.metaKey) return; // reader zoom / pinch
			const area = areaRef.current;
			if (!area) return;
			const width = area.clientWidth;
			const dx = normalizeWheelDelta(event.deltaX, event.deltaMode, width);
			const dy = normalizeWheelDelta(event.deltaY, event.deltaMode, width);
			if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
			if (dx === 0 && dy === 0) return;

			// A modal/listbox stacked over the workspace owns the wheel.
			const topmost = document.elementFromPoint(event.clientX, event.clientY);
			if (topmost?.closest('[role="dialog"],[role="listbox"],[aria-modal="true"]')) return;

			// Commit the axis first; a y-locked gesture is left to native scroll.
			const axis = axisLock(dx, dy, wheelStateRef.current);
			let state: WheelRouterState = { ...wheelStateRef.current, axis };
			if (axis === "y") { wheelStateRef.current = state; return; }

			// Gather [data-swipe-x] boxes under the pointer, topmost first. Keep a
			// parallel element list so the chosen candidate is scrolled by
			// identity, even when several readers share the same data attribute.
			const pointer = { x: event.clientX, y: event.clientY };
			const nodes: HTMLElement[] = [];
			const candidates: ScrollableRect[] = [];
			for (const node of document.elementsFromPoint(pointer.x, pointer.y)) {
				if (!(node instanceof HTMLElement)) continue;
				const id = node.getAttribute("data-swipe-x");
				if (!id) continue;
				const rect = node.getBoundingClientRect();
				nodes.push(node);
				candidates.push({
					id,
					rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
					scrollLeft: node.scrollLeft,
					scrollWidth: node.scrollWidth,
					clientWidth: node.clientWidth,
				});
			}

			// Carry belongs to one target: a different target starts fresh, and a
			// title bar/gap (no candidate) routes to the row the same way.
			const chosen = pickHorizontalIndex(candidates, pointer, dx);
			const targetEl = chosen < 0 ? null : nodes[chosen] ?? null;
			if (targetEl !== wheelTargetRef.current) {
				state = { ...state, carryX: 0 };
				wheelTargetRef.current = targetEl;
			}
			const routed = routeHorizontalWheel(candidates, pointer, dx, state);
			if (!routed) return;

			event.preventDefault();
			wheelStateRef.current = routed.state;
			// One rAF applies the whole accumulated gesture; a later wheel event
			// replaces the pending amount (carry already includes it).
			wheelPendingRef.current = { element: targetEl, dx: routed.dx };
			if (wheelRafRef.current === null) {
				wheelRafRef.current = requestAnimationFrame(() => {
					wheelRafRef.current = null;
					const pending = wheelPendingRef.current;
					wheelPendingRef.current = null;
					if (pending) {
						const el = pending.element ?? areaRef.current;
						if (el) el.scrollLeft += pending.dx;
					}
					wheelStateRef.current = { ...wheelStateRef.current, carryX: 0, carryY: 0 };
				});
			}
			if (wheelIdleRef.current !== null) clearTimeout(wheelIdleRef.current);
			wheelIdleRef.current = setTimeout(() => {
				wheelIdleRef.current = null;
				// The 180 ms idle IS the gesture boundary: release the axis too,
				// or a stale x/y latch hijacks every later scroll.
				wheelStateRef.current = { axis: "none", carryX: 0, carryY: 0 };
			}, 180);
		};
		host.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			host.removeEventListener("wheel", onWheel);
			if (wheelRafRef.current !== null) cancelAnimationFrame(wheelRafRef.current);
			if (wheelIdleRef.current !== null) clearTimeout(wheelIdleRef.current);
		};
		// The host is conditionally mounted on narrow screens ("Done"/reopen),
		// so follow it; there is still only ever one listener attached.
	}, [narrow, narrowOpen]);

	const startDrag = useCallback((id: string, options?: {
		tab?: boolean; slot?: string[]; columnId?: string; slotIndex?: number;
	}) => (event: ReactPointerEvent<HTMLElement>) => {
		if (event.button !== 0 || (event.target as Element).closest("button")) return;
		event.preventDefault();
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		const area = areaRef.current;
		const previous = layoutRef.current;
		const floating = previous.floating[id];
		const element = floatNodes.current.get(id)
			?? area?.querySelector<HTMLElement>(`[data-window-id="${id}"]`);
		const slotElement = options?.tab ? handle.closest<HTMLElement>('[data-slot-index]') : null;
		const stripElement = options?.tab ? handle.closest<HTMLElement>('[data-testid="workspace-tab-strip"]') : null;
		const slotRect = slotElement?.getBoundingClientRect() ?? element?.getBoundingClientRect();
		const stripRect = stripElement?.getBoundingClientRect();
		const measured = slotRect ?? element?.getBoundingClientRect();
		const start: Frame = floating ?? { x: measured?.left ?? 0, y: measured?.top ?? 0,
			width: measured?.width ?? DEFAULT_COLUMN_WIDTH, height: measured?.height ?? 320 };
		const offsetX = event.clientX - start.x;
		const offsetY = event.clientY - start.y;
		// T43 — a plain click has no placement to commit. T45 — the gesture is
		// armed by pointerdown and only accepted once the pointer travels past
		// the threshold WITH the primary button held. `gesture.started` gates
		// the DOM stack/reorder/split branches and every preview update.
		let gesture: DragGesture | null = beginDragGesture({ x: event.clientX, y: event.clientY });
		let drop: Drop | null = null;
		const clearDrag = (extra: Partial<DragState> = {}): DragState => ({
			id, edge: null, preview: null, insert: null, floatFrame: null,
			stackLine: null, tabInsert: null, ...extra,
		});
		setActiveFloatId(id);
		setDrag(clearDrag());

		const move = (e: PointerEvent) => {
			const next = dragMoveState(gesture, { x: e.clientX, y: e.clientY, buttons: e.buttons });
			gesture = next.gesture;
			if (!next.accepted) {
				// A buttonless move cancels an armed-but-abandoned session (a
				// missed pointerup followed by a hover): detach every listener,
				// drop the stale decision and clear the overlay so no later
				// "up" can commit a snap the user never performed.
				if (gesture === null) {
					handle.removeEventListener("pointermove", move);
					handle.removeEventListener("pointerup", up);
					handle.removeEventListener("pointercancel", cancel);
					drop = null;
					setDrag(null);
					setActiveFloatId(null);
				}
				return;
			}
			const bounds = area?.getBoundingClientRect();
			if (!bounds) return;

			// T35 — a title bar or tab strip under the pointer is a stack
			// target. It wins over snapping/moving (a stack is an explicit drop).
			const under = typeof document !== "undefined" && document.elementFromPoint
				? document.elementFromPoint(e.clientX, e.clientY) : null;

			// A tab over ITS OWN strip always reorders — including the active
			// tab, whose id is also the strip's `data-sw-stack-target`. The
			// strip's stable slot key identifies the source slot regardless of
			// which member is currently active.
			const ownStrip = options?.tab
				? under?.closest<HTMLElement>('[data-sw-stack-slot]') ?? null : null;
			const ownSlotKey = options?.tab ? `${options.columnId}:${options.slotIndex}` : null;
			if (ownStrip && ownSlotKey && ownStrip.getAttribute("data-sw-stack-slot") === ownSlotKey) {
				const index = tabInsertionIndex(ownStrip, e.clientX);
				drop = { kind: "reorderTab", toColumnId: options?.columnId ?? "",
					toSlot: options?.slotIndex ?? 0, toIndex: index };
				const tabs = Array.from(ownStrip.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]'));
				const strip = ownStrip.getBoundingClientRect();
				const marker = tabs[Math.min(index, tabs.length - 1)]?.getBoundingClientRect();
				setDrag(clearDrag({ tabInsert: {
					left: index >= tabs.length ? strip.right - 1 : marker?.left ?? strip.left,
					top: strip.top, height: strip.height,
				} }));
				return;
			}

			const target = under?.closest<HTMLElement>('[data-sw-stack-target]');
			const ontoId = target?.getAttribute("data-sw-stack-target");
			if (target && ontoId && ontoId !== id) {
				const info = slotOf(previous, ontoId);
				if (options?.tab && options.slot?.includes(ontoId) && info) {
					// Same slot via its title bar: show the 2 px insertion line.
					const index = tabInsertionIndex(target, e.clientX);
					drop = { kind: "reorderTab", toColumnId: info.column.id, toSlot: info.slotIndex, toIndex: index };
					const tabs = Array.from(target.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]'));
					const strip = target.getBoundingClientRect();
					const marker = tabs[Math.min(index, tabs.length - 1)]?.getBoundingClientRect();
					setDrag(clearDrag({ tabInsert: {
						left: index >= tabs.length ? strip.right - 1 : marker?.left ?? strip.left,
						top: strip.top, height: strip.height,
					} }));
				} else {
					drop = { kind: "stack", ontoId };
					const line = target.getBoundingClientRect();
					setDrag(clearDrag({ stackLine: { left: line.left, top: line.top, width: line.width } }));
				}
				return;
			}

			// T35 — pulling a tab below its strip (>16 px) or outside its slot
			// (including above it) splits it into a neighbour slot; Alt floats
			// it instead. The neighbour follows the drag direction.
			if (options?.tab && options.slot && options.slot.length > 1) {
				const above = !!slotRect && e.clientY < slotRect.top;
				const outside = !slotRect || above || e.clientX < slotRect.left
					|| e.clientX > slotRect.right || e.clientY > slotRect.bottom;
				const below = stripRect ? e.clientY - stripRect.bottom > 16 : false;
				if (outside || below) {
					drop = { kind: "split", mode: e.altKey ? "float" : "tile",
						columnId: options.columnId,
						index: above ? Math.max(0, (options.slotIndex ?? 0) - 1) : (options.slotIndex ?? 0) + 1,
						frame: start };
					setDrag(clearDrag());
					return;
				}
			}

			// Shift is re-read on every move: pressed or released mid-drag, the
			// last evaluation wins and forces an exact free placement. The pure
			// seam resolves snap/move/free from measured geometry; everything
			// above (stack/reorder/tab-split) needs the live DOM and stays here.
			const inside = e.clientX >= bounds.left && e.clientX <= bounds.right
				&& e.clientY >= bounds.top && e.clientY <= bounds.bottom;
			const columnId = columnAtPoint(previous.columns, e.clientX, bounds.left);
			const decision = dragDecisionFor({
				pointer: { x: e.clientX, y: e.clientY, shiftKey: e.shiftKey },
				bounds,
				start,
				offset: { x: offsetX, y: offsetY },
				inside,
				columnId: columnId ?? undefined,
				index: columnId ? insertionIndex(columnId, e.clientY) : undefined,
				width: widthOf(id, previous),
				shortAxis: shortRef.current,
				floating: !!floating,
				moved: gesture?.started ?? false,
			});
			if (!decision) return;
			if (decision.kind === "dock") {
				drop = decision;
				const local = previewRect(decision.edge, { left: 0, top: 0, width: bounds.width, height: bounds.height }, relativeColumnRect(decision.columnId));
				setDrag(clearDrag({ edge: decision.edge, preview: local }));
			} else if (decision.kind === "move") {
				drop = decision;
				setDrag(clearDrag({ insert: { columnId: decision.columnId, index: decision.index } }));
			} else {
				drop = decision;
				setDrag(clearDrag({ floatFrame: decision.frame }));
			}
		};
		const up = () => {
			gesture = endDragGesture();
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", cancel);
			setDrag(null);
			setActiveFloatId(null);
			const finalDrop: Drop | null = drop;
			if (!finalDrop) return; // click / cancel: no committed placement
			if (finalDrop.kind === "dock") setLayout((previous) => workspaceReducer(previous, { type: "dock", id, edge: finalDrop.edge, width: finalDrop.width, columnId: finalDrop.columnId }));
			else if (finalDrop.kind === "move") setLayout((previous) => workspaceReducer(previous, { type: "move", id, columnId: finalDrop.columnId, index: finalDrop.index }));
			else if (finalDrop.kind === "stack") setLayout((previous) => workspaceReducer(previous, { type: "stack", id, ontoId: finalDrop.ontoId }));
			else if (finalDrop.kind === "reorderTab") setLayout((previous) => workspaceReducer(previous, {
				type: "reorderTab", id, toColumnId: finalDrop.toColumnId, toSlot: finalDrop.toSlot, toIndex: finalDrop.toIndex,
			}));
			else if (finalDrop.kind === "split") setLayout((previous) => workspaceReducer(previous, {
				type: "split", id, mode: finalDrop.mode, columnId: finalDrop.columnId, index: finalDrop.index,
				frame: finalDrop.frame,
			}));
			else setLayout((previous) => workspaceReducer(previous, { type: "undock", id, frame: finalDrop.frame }));
		};
		const cancel = () => {
			gesture = endDragGesture();
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", cancel);
			setDrag(null);
			setActiveFloatId(null);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", cancel);
	}, [insertionIndex, relativeColumnRect, tabInsertionIndex, widthOf]);

	/** T36 — an overview card is a lightweight proxy for a real window, so its
	 *  drag resolves straight to an 01/06 action instead of touching a DOM
	 *  clone. A click (no movement) focuses and exits; a drop stays in the
	 *  overview so the arrangement can be checked at a glance. */
	const startOverviewDrag = useCallback((id: string) => (event: ReactPointerEvent<HTMLElement>) => {
		if (event.button !== 0 || (event.target as Element).closest("button")) return;
		event.preventDefault();
		const handle = event.currentTarget;
		handle.setPointerCapture?.(event.pointerId);
		const cardRect = handle.getBoundingClientRect();
		let gesture: DragGesture | null = beginDragGesture({ x: event.clientX, y: event.clientY });
		let state: OverviewDragState = { id, moved: false, target: null, action: null, preview: null };
		overviewDragRef.current = state;
		setOverviewDrag(state);

		const move = (e: PointerEvent) => {
			const next = dragMoveState(gesture, { x: e.clientX, y: e.clientY, buttons: e.buttons });
			gesture = next.gesture;
			if (!next.accepted) {
				// A buttonless move after a missed pointerup abandons the card
				// gesture immediately instead of leaving a stale drop armed.
				if (gesture === null) clear();
				return;
			}
			const under = document.elementFromPoint?.(e.clientX, e.clientY) ?? null;
			const card = under?.closest<HTMLElement>("[data-overview-card]") ?? null;
			const overId = card?.getAttribute("data-window-id") ?? null;
			let target: OverviewDropTarget | null = null;
			let preview: PreviewRect | null = null;
			if (overId) {
				if (overId === id) {
					target = { kind: "card", id }; // self-drop resolves to null
				} else {
					const source = slotOf(layoutRef.current, id);
					const dest = slotOf(layoutRef.current, overId);
					target = source && dest && source.column.id === dest.column.id
						? { kind: "card", id: overId, move: { columnId: source.column.id, index: dest.slotIndex } }
						: { kind: "card", id: overId };
				}
			} else {
				const area = overviewNodeRef.current?.getBoundingClientRect();
				const edge: SnapEdge | null = area ? snapEdge(e, area, OVERVIEW_SNAP_MARGIN) : null;
				if (edge && area) {
					target = { kind: "edge", edge };
					preview = previewRect(edge, { left: 0, top: 0, width: area.width, height: area.height });
				}
			}
			state = { id, moved: true, target, action: overviewDropAction(id, e, cardRect, target), preview };
			overviewDragRef.current = state;
			setOverviewDrag(state);
		};
		const clear = () => {
			gesture = endDragGesture();
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", cancel);
			overviewDragCancelRef.current = null;
			overviewDragRef.current = null;
			setOverviewDrag(null);
		};
		const up = () => {
			const final = overviewDragRef.current;
			clear();
			if (!final) return; // Esc/pointercancel already claimed the gesture
			if (!final.moved) {
				focusWindow(id);
				setOverviewOpen(false);
				return;
			}
			if (final.action) setLayout((previous) => workspaceReducer(previous, final.action!));
		};
		overviewDragCancelRef.current = clear;
		const cancel = () => { clear(); };
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", cancel);
	}, [focusWindow, setOverviewOpen]);

	const startResize = useCallback((id: string) => (event: ReactPointerEvent<HTMLElement>, edge: SideThreadResizeEdge) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		setActiveFloatId(id);
		const start = layoutRef.current.floating[id] ?? { x: 0, y: 0, width: DEFAULT_COLUMN_WIDTH, height: 320 };
		const origin = { x: event.clientX, y: event.clientY };
		const move = (e: PointerEvent) => setLayout((previous) => workspaceReducer(previous, {
			type: "setFrame", id,
			frame: resizeSideThread(start, edge, { x: e.clientX - origin.x, y: e.clientY - origin.y }, floatViewport()),
		}));
		const up = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", up);
			setActiveFloatId(null);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", up);
	}, []);

	const renderBody = (window: WorkspaceWindow, chatIndex: number, focused: boolean): ReactNode => {
		if (window.kind === "followup") {
			const followup = followupByThread[window.refId];
			if (!followup) return <Muted>Follow-up could not be opened.</Muted>;
			return <SideThreadBody key={followup.state.threadId} state={followup.state} chatId={chatId}
				draft={followup.draft} readDraft={followup.readDraft} dictation={followup.dictation}
				onDraftChange={followup.onDraftChange} onAsk={followup.onAsk} onStop={followup.onStop}
				onExpand={followup.onExpand} onFloat={followup.onFloat} onClose={followup.onClose}
				onCurrentStep={followup.onCurrentStep} onModelChange={followup.onModelChange}
				onCollapse={followup.onCollapse}
				depth={followup.depth} openNested={followup.openNested} />;
		}
		if (window.kind === "reader") {
			const item = panel?.items.find((candidate) => itemKey(candidate) === window.refId);
			return item ? <PanelBody item={item} /> : <Muted>This reader could not be opened.</Muted>;
		}
		const payload = workspaceChats?.[window.refId];
		if (!payload || !renderChat) return <Muted>This chat could not be opened.</Muted>;
		return <>{renderChat(payload, chatIndex, focused)}</>;
	};

	/** T35: a 28 px browser-style strip for a multi-tab slot. Tabs scroll
	 *  horizontally (96 px minimum) on narrow screens. */
	const tabStrip = (slot: string[], columnId: string, slotIndex: number): ReactNode => {
		// A collapsed follow-up keeps its slot record but gets no tab.
		const tabs = slot.filter((id) => renderRegistry[id]);
		const activeId = activeTabForSlot(layout, tabs);
		return <div data-testid="workspace-tab-strip" data-sw-stack-target={activeId}
			data-sw-stack-slot={`${columnId}:${slotIndex}`}
			role="tablist" aria-label="Window tabs"
			className="flex h-7 min-w-0 shrink-0 items-stretch overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
			{tabs.map((tabId) => {
				const item = renderRegistry[tabId];
				if (!item) return null;
				const active = tabId === activeId;
				return <div key={tabId} data-testid="workspace-tab" data-window-id={tabId}
					role="tab" aria-selected={active} tabIndex={0}
					onPointerDown={startDrag(tabId, { tab: true, slot, columnId, slotIndex })}
					onPointerEnter={() => hoverFocus(tabId)}
					onClick={() => focusWindow(tabId)}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " ") { event.preventDefault(); focusWindow(tabId); }
					}}
					onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closeWindow(tabId); } }}
					className={cn("flex min-w-24 max-w-44 shrink-0 cursor-grab touch-pan-x select-none items-center gap-1 border-b-2 px-2 font-ui text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--lh-focus)]",
						active ? "border-[var(--lh-accent)] text-foreground" : "border-transparent text-muted-foreground hover:bg-accent")}>
					<span className="min-w-0 flex-1 truncate">{item.title}</span>
					<button type="button" data-testid="workspace-tab-close" aria-label={`Close ${item.title}`}
						onPointerDown={(event) => { event.stopPropagation(); if (event.button === 1) closeWindow(tabId); }}
						onClick={(event) => { event.stopPropagation(); closeWindow(tabId); }}
						className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
						<XIcon aria-hidden="true" className="size-4" />
					</button>
				</div>;
			})}
		</div>;
	};

	const chrome = (id: string, window: WorkspaceWindow, focused: boolean, chatIndex: number,
		strip?: { slot: string[]; columnId: string; slotIndex: number }, stackTarget = false): ReactNode => <>
		{strip && strip.slot.length > 1 && tabStrip(strip.slot, strip.columnId, strip.slotIndex)}
		<div data-testid="workspace-window-title" data-sw-stack-target={stackTarget ? id : undefined} onPointerDown={startDrag(id)}
			className="flex h-8 shrink-0 cursor-grab touch-none select-none items-center gap-2 px-3 active:cursor-grabbing">
			<GripVertical aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="min-w-0 flex-1 truncate font-ui text-[11px] text-muted-foreground">{window.title}</span>
			<button type="button" data-testid="workspace-window-close" aria-label={`Close ${window.title}`} title="Close"
				onPointerDown={(event) => event.stopPropagation()}
				onClick={(event) => { event.stopPropagation(); closeWindow(id); }}
				className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
				<XIcon aria-hidden="true" className="size-3.5" />
			</button>
		</div>
		<div className="min-h-0 flex-1 overflow-hidden">{renderBody(window, chatIndex, focused)}</div>
	</>;

	/** One tile per slot, showing the stack's active tab. Single-tab slots are
	 *  byte-for-byte the old chrome: a 32 px title bar and no strip. */
	const dockedSlot = (slot: string[], column: WorkspaceColumn, at: number): ReactNode => {
		const anchor = slot[0]!;
		// T50: hide only collapsed follow-ups at render time. The slot, its
		// height override and its place in the column stay exactly as stored.
		const tabs = slot.filter((id) => renderRegistry[id]);
		if (!tabs.length) return null;
		const id = activeTabForSlot(layout, tabs);
		const window = renderRegistry[id];
		if (!window) return null;
		const focused = layout.focusedId === id;
		const insertion = drag?.insert;
		// T34: the override is keyed by the slot anchor, so a slot shared with
		// tabs gets one height for the whole slot, not one per active tab.
		const height = layout.sizes?.[anchor]?.height;
		return <Fragment key={anchor}>
			{insertion?.columnId === column.id && insertion.index === at && <InsertionLine />}
			<div data-testid="workspace-window" data-window-id={id} data-slot-index={at}
				onPointerDown={() => focusWindow(id)} onFocus={() => focusWindow(id)}
				onPointerEnter={() => hoverFocus(id)}
				style={height !== undefined ? { height } : undefined}
				className={cn("flex min-h-[120px] min-w-[200px] flex-col rounded-lg border border-border bg-card",
					height === undefined ? "flex-1" : "shrink-0",
					windowFocusClass(focused))}>
				{chrome(id, window, focused, chatIndexById[id] ?? 0, { slot: tabs, columnId: column.id, slotIndex: at }, true)}
			</div>
		</Fragment>;
	};

	/** T52 — the idle fade is scoped to floating follow-ups. Hover, DOM focus
	 *  inside the shell, or a drag/resize gesture keeps a window opaque; the
	 *  layout's `focusedId` alone is NOT a dim signal (T44). A docked or other
	 *  kind of window always computes to 1. */
	const floatOpacity = useCallback((id: string, window: WorkspaceWindow): number => followUpOpacity({
		kind: window.kind,
		floating: Object.hasOwn(layout.floating, id),
		enabled: idleFadeOn,
		hovering: hoveredFloatId === id,
		// DOM keyboard focus inside the shell: focus (both flags) keeps it opaque.
		focused: keyboardFloatId === id,
		keyboardInside: keyboardFloatId === id,
		dragging: drag?.id === id || activeFloatId === id,
	}), [idleFadeOn, hoveredFloatId, keyboardFloatId, drag?.id, activeFloatId, layout.floating]);

	const floatingWindow = (id: string): ReactNode => {
		const window = renderRegistry[id];
		const frame = layout.floating[id];
		// T50: a collapsed follow-up keeps its frame in the layout but draws no
		// float. The pill stack in Chat is its only visible surface.
		if (!window || !frame) return null;
		const focused = layout.focusedId === id;
		const opacity = floatOpacity(id, window);
		const onPointerEnter = () => {
			setHoveredFloatId(id);
			hoverFocus(id);
		};
		const onPointerLeave = () => setHoveredFloatId((current) => current === id ? null : current);
		const onFocusCapture = () => {
			setKeyboardFloatId(id);
			// Preserve the prior focus-raises-the-window behaviour (z-order is
			// out of scope for T52): DOM focus used to flow to `onFocus` here.
			bringToFrontWindow(id);
		};
		const onBlurCapture = () => setKeyboardFloatId((current) => current === id ? null : current);
		if (window.kind === "followup") {
			const followup = followupByThread[window.refId];
			if (!followup) return null;
			return <div key={id} data-testid="workspace-float" className="contents">
				<SideThreadPopover state={followup.state} chatId={chatId} composer={followup.composer ?? (() => null)}
					frame={frame} onFrame={(next) => setFrame(id, next)} focused={focused}
					opacity={opacity} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
					onFocusCapture={onFocusCapture} onBlurCapture={onBlurCapture}
					onActiveChange={(active) => setActiveFloatId(active ? id : null)}
					arranged={followup.arranged} depth={followup.depth} openNested={followup.openNested}
					draft={followup.draft} readDraft={followup.readDraft} dictation={followup.dictation}
					onDraftChange={followup.onDraftChange} onAsk={followup.onAsk} onStop={followup.onStop}
					onExpand={followup.onExpand} onFloat={followup.onFloat} onClose={() => closeWindow(id)}
					onCurrentStep={followup.onCurrentStep} onModelChange={followup.onModelChange}
					onCollapse={followup.onCollapse} onArrange={followup.onArrange} onFocus={() => bringToFrontWindow(id)}
					onDragStart={startDrag(id)} />
			</div>;
		}
		return <FloatWindowShell key={id} boxRef={(node) => {
				if (node) floatNodes.current.set(id, node); else floatNodes.current.delete(id);
			}} frame={frame} focused={focused} testId="workspace-float" ariaLabel={window.title} opacity={floatOpacity(id, window)}
			onFocus={() => bringToFrontWindow(id)}
			onPointerEnter={() => { setHoveredFloatId(id); hoverFocus(id); }}
			onPointerLeave={() => setHoveredFloatId((current) => current === id ? null : current)}
			onBlurCapture={() => setKeyboardFloatId((current) => current === id ? null : current)}
			onResize={startResize(id)} className="p-0">
			{chrome(id, window, focused, chatIndexById[id] ?? 0)}
		</FloatWindowShell>;
	};

	const windowIds = Object.keys(renderRegistry);
	const hasWindows = windowIds.length > 0;
	// T36: card order is exactly the focus order (stacks show every tab, floats
	// follow z-order). Derived, never stored, so reconcile adds/removes cards.
	// T50: collapsed follow-ups have a layout record but no overview card.
	const overviewIds = useMemo(() => workspaceFocusOrder(layout).filter((id) => renderRegistry[id]), [layout, renderRegistry]);
	const overviewButton = <button type="button" data-testid="workspace-overview-button" aria-label="Overview"
		onClick={toggleOverview}
		className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground">
		<LayoutGridIcon aria-hidden="true" className="size-4" />
	</button>;

	// The narrow Done control dismisses the full-screen overlay; a small rail
	// button brings it back so no window (or draft) is lost by dismissing.
	if (narrow && !narrowOpen) return <button type="button" data-testid="workspace-reopen"
		aria-label="Open workspace" onClick={() => setNarrowOpen(true)}
		className="fixed right-4 bottom-4 z-40 rounded-full border border-border bg-card px-3 py-1.5 font-ui text-xs text-muted-foreground shadow-lg hover:text-foreground">
		Workspace
	</button>;

	return <>
		<aside ref={rootRef} aria-label="Workspace" data-testid="workspace-host"
			style={narrow ? { zIndex: overview ? 70 : undefined }
				: { width: `${clampPanelFraction(fraction, total) * 100}%`, zIndex: overview ? 70 : undefined }}
			className={narrow
				? "fixed inset-y-0 right-0 z-40 flex min-h-0 w-full min-w-0 flex-col border-l border-border bg-background shadow-lg"
				: "relative flex h-full min-w-0 shrink-0 flex-col border-l border-border bg-background"}>
			{/* The exit affordance must survive for as long as the overlay is
			    visible — including after the last window was closed from a
			    card, when hasWindows flips to false beneath the grid. */}
			{!narrow && (
				<>
					{/* T59: keep the chat↔workspace handle draggable even with
					    zero right-side windows — an empty area still resizes. */}
					<div role="separator" aria-orientation="vertical" aria-label="Resize workspace"
						aria-valuemin={0} aria-valuemax={100}
						aria-valuenow={Math.round(clampPanelFraction(fraction, total) * 100)}
						tabIndex={0} data-testid="workspace-divider" onPointerDown={startHostResize}
						onKeyDown={(event) => {
							// ArrowLeft moves the handle left → the workspace grows;
							// ArrowRight moves it right → the workspace shrinks.
							if (event.key === "ArrowLeft") { event.preventDefault(); nudgeSplit(40); }
							else if (event.key === "ArrowRight") { event.preventDefault(); nudgeSplit(-40); }
						}}
						className={cn("absolute inset-y-0 -left-1.5 z-10 w-1.5 cursor-col-resize bg-border transition-colors hover:bg-[var(--lh-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lh-focus)]")} />
					{(hasWindows || overview) && (
						/* T36: wide mode had no header — one 28 px row, button right. */
						<div className={cn("flex h-7 shrink-0 items-center justify-end border-b border-border px-1.5", overview && "relative z-[71]")}>
							{overviewButton}
						</div>
					)}
				</>
			)}
			{narrow && (
				<div className={cn("flex h-11 shrink-0 items-center justify-between border-b border-border px-3", overview && "relative z-[71]")}>
					<span className="font-ui text-xs text-muted-foreground">Workspace</span>
					<span className="flex items-center gap-2">
						{overviewButton}
						<button type="button" data-testid="workspace-done" aria-label="Done" onClick={() => setNarrowOpen(false)}
							className="rounded-md border border-border px-3 py-1 font-ui text-xs hover:bg-accent">Done</button>
					</span>
				</div>
			)}
			{hasWindows ? (
				<div ref={areaRef} data-testid="workspace"
					className="relative flex h-full min-w-0 flex-1 gap-1.5 touch-pan-y overflow-x-auto overscroll-x-contain p-1.5 [scrollbar-width:thin] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-track]:bg-background [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
					{layout.columns.map((column, index) => {
						// T34: a width override (stored against the first slot's
						// anchor) wins over the divider-dragged column width and
						// may be as small as 200 px; the row scrolls when the
						// columns together are wider than the host.
						// T47: the files strip is an ordinary column, only 220 px
						// wide by default with a 200 px floor.
						const strip = isFilesStripColumn(column);
						const anchor = column.windows[0] ?? column.slots?.[0]?.[0] ?? "";
						const width = layout.sizes?.[anchor]?.width ?? (strip ? FILES_STRIP_WIDTH : column.width);
						const slots = column.slots ?? column.windows.map((id) => [id]);
						return <Fragment key={column.id}>
							<div data-testid={`workspace-column-${column.id}`}
								data-files-strip={strip ? "true" : undefined}
								style={{ width, minWidth: strip ? FILE_COLUMN_MIN_WIDTH : MIN_WINDOW_WIDTH, flex: "0 0 auto", ...(strip && index === layout.columns.length - 1 ? { position: "sticky", right: 12 } : null) }}
								className={cn("flex flex-col gap-1.5 overflow-y-auto",
									// The files strip is last in a sideways-scrolling row, so wide
									// columns used to push it off-screen. Pinned to the right edge
									// (left of the trailing handle), opaque over columns beneath it.
									strip && index === layout.columns.length - 1 && "z-20 bg-background shadow-[-8px_0_12px_-8px_rgba(0,0,0,0.5)]")}>
								{slots.map((slot, at) => dockedSlot(slot, column, at))}
								{drag?.insert?.columnId === column.id && drag.insert.index === slots.length && <InsertionLine />}
							</div>
							{index < layout.columns.length - 1 && (
								<div role="separator" aria-orientation="vertical" aria-label="Resize workspace column"
									aria-valuemin={MIN_COLUMN_WIDTH} aria-valuenow={width}
									tabIndex={0} data-testid={`workspace-divider-${index}`}
									onPointerDown={startColumnResize(index)}
									onKeyDown={(event) => onColumnDividerKeyDown(event, index)}
									className={cn("relative z-10 w-1.5 shrink-0 cursor-col-resize bg-border hover:bg-[var(--lh-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lh-focus)]",
										resizingHandle === `column-${index}` && "bg-[var(--lh-border-strong)]")} />
							)}
						</Fragment>;
					})}
					{/* T46: the trailing handle resizes the last column itself,
					    including a lone one. No columns means no handle. */}
					{layout.columns.length > 0 && (
						<div role="separator" aria-orientation="vertical" aria-label="Resize right column"
							aria-valuemin={lastMinWidth} aria-valuenow={lastWidth}
							tabIndex={0} data-testid="workspace-trailing-divider"
							onPointerDown={startColumnResize(layout.columns.length - 1, true)}
							onKeyDown={(event) => onColumnDividerKeyDown(event, layout.columns.length - 1)}
							className={cn("sticky right-0 z-20 w-1.5 shrink-0 cursor-col-resize bg-border hover:bg-[var(--lh-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lh-focus)]",
								resizingHandle === "trailing" && "bg-[var(--lh-border-strong)]")} />
					)}
					{drag?.preview && (
						<div data-testid="workspace-snap-preview" aria-hidden="true"
							style={{ left: drag.preview.left, top: drag.preview.top, width: drag.preview.width, height: drag.preview.height }}
							className="pointer-events-none absolute z-50 border border-[var(--lh-focus)] bg-[var(--selection)]" />
					)}
					{drag?.floatFrame && (
						<div aria-hidden="true"
							style={{ left: drag.floatFrame.x, top: drag.floatFrame.y, width: drag.floatFrame.width, height: drag.floatFrame.height }}
							className="pointer-events-none fixed z-50 rounded-lg border border-dashed border-[var(--lh-focus)]" />
					)}
					{drag?.stackLine && (
						<div aria-hidden="true" data-testid="workspace-stack-line"
							style={{ left: drag.stackLine.left, top: drag.stackLine.top, width: drag.stackLine.width, height: 2 }}
							className="pointer-events-none fixed z-50 bg-[var(--lh-accent)] opacity-70" />
					)}
					{drag?.tabInsert && (
						<div aria-hidden="true" data-testid="workspace-tab-insertion"
							style={{ left: drag.tabInsert.left, top: drag.tabInsert.top, height: drag.tabInsert.height, width: 2 }}
							className="pointer-events-none fixed z-50 bg-[var(--lh-focus)]" />
					)}
				</div>
			) : (
				<div className="flex h-full w-10 flex-col items-center gap-2 py-2">
					<button type="button" data-testid="workspace-files" aria-label="Open subject files" title="Files"
						onClick={() => panel?.openFiles()}
						className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
						<FolderIcon aria-hidden="true" className="size-4" />
					</button>
				</div>
			)}
			{overview && (
				<div ref={overviewNodeRef} data-testid="workspace-overview" aria-label="Window overview"
					className="absolute inset-0 z-[70] flex flex-col overflow-hidden bg-background p-3">
					{overviewIds.length === 0 ? (
						<div className="flex h-full items-center justify-center font-ui text-[11px] text-muted-foreground">No windows open</div>
					) : (
						<div data-testid="workspace-overview-grid"
							className={cn("grid gap-2 overflow-y-auto",
								narrow ? "grid-cols-2" : "grid-cols-[repeat(auto-fill,minmax(180px,1fr))]")}>
							{overviewIds.map((id, index) => {
								const item = renderRegistry[id];
								if (!item) return null;
								const focused = layout.focusedId === id;
								return <div key={id} data-testid="workspace-overview-card" data-overview-card
									data-window-id={id} data-overview-index={index}
									onPointerDown={startOverviewDrag(id)}
									className={cn("relative flex h-[104px] cursor-grab select-none flex-col gap-1 rounded-md border border-border bg-card p-2",
										focused && "outline outline-1 outline-[var(--lh-accent)]")}>
									<button type="button" data-testid="workspace-overview-close" aria-label={`Close ${item.title}`}
										onPointerDown={(event) => event.stopPropagation()}
										onClick={(event) => { event.stopPropagation(); closeWindow(id); }}
										className="absolute right-1 top-1 flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
										<XIcon aria-hidden="true" className="size-4" />
									</button>
									<span className="font-ui text-[11px] text-muted-foreground">{item.kind}</span>
									<span className="line-clamp-2 pr-4 font-ui text-[11px]">{item.title}</span>
									<div className="mt-auto rounded border border-border bg-background p-1">
										<div className="truncate font-ui text-[11px]">{item.title}</div>
										<div className="truncate font-ui text-[10px] text-muted-foreground">{item.refId}</div>
									</div>
								</div>;
							})}
						</div>
					)}
					{overviewDrag?.preview && (
						<div data-testid="workspace-snap-preview" aria-hidden="true"
							style={{ left: overviewDrag.preview.left, top: overviewDrag.preview.top,
								width: overviewDrag.preview.width, height: overviewDrag.preview.height }}
							className="pointer-events-none absolute z-50 border border-[var(--lh-focus)] bg-[var(--selection)]" />
					)}
				</div>
			)}
		</aside>
		{/* zOrder is oldest→newest; paint the raised window last. Any floating
		 * id missing from zOrder keeps its insertion position after them. */}
		{[...new Set([...(layout.zOrder ?? []).filter((id) => id in layout.floating), ...Object.keys(layout.floating)])].map(floatingWindow)}
	</>;
}

function Muted({ children }: { children: ReactNode }) {
	return <div className="flex h-full items-center justify-center p-3 font-ui text-[11px] text-muted-foreground">{children}</div>;
}

function InsertionLine() {
	return <div aria-hidden="true" className="pointer-events-none h-0.5 shrink-0 rounded bg-[var(--lh-focus)]" />;
}
