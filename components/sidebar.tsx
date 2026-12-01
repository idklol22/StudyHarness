"use client";

import { Activity, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppRail } from "@/components/app-rail";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import type { ChatDeleteMode, ThemeMode } from "@/src/core";
import { DumbbellIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { ActivitySection } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { BrailleSpinner } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { applyTagFilter, fuzzyScore, tagChipValues } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { emitSubscriptionChange } from "@/lib/tauri-bridge";
import { useLibrary } from "@/components/study/subject-tree";
import { SubjectsPanel } from "@/components/study/subject-panel";
import { displayOrder, groupChats } from "@/components/study/group-chats";
import type { ChatListItem } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { PluginWidgets } from "@/components/plugins";
import { PluginSidebarActions } from "@/components/plugin-chrome";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { InteractionLayersProvider, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { VirtualList, type VirtualListApi } from "@/components/virtual-list";
import { CHATS_SNAPSHOT_KEY, readLocalSnapshot, writeLocalSnapshot } from "@/lib/local-snapshot";
import { createIdleWriter } from "@/lib/idle-write";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

const STORAGE_KEY = "lh:sidebar-open";
/** Tag chips filter selection — hydrated after mount like the open pref. */
const TAG_FILTER_KEY = "lh:chat-tag-filter";

export interface TagFilter {
	topics: string[];
	files: string[];
}

const emptyTagFilter = (): TagFilter => ({ topics: [], files: [] });

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge, PowerState } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
const SIDEBAR_AUTOCLOSE = 928;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** Capture the primary display as a PNG data URL (desktop screenshot). */
			captureScreen?: () => Promise<string>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			expandWindow: () => void;
			/** Native chrome follows the active theme (theme wave): main sets
			 *  themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: ThemeMode; background: string }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** T24: power state pushed by main ("battery" | "power"), with a
			 *  snapshot for late subscribers. Absent in browser-only builds. */
			onPowerState?: (cb: (s: PowerState) => void) => () => void;
			getPowerState?: () => Promise<PowerState>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			/** Native OS login item — the single source of truth (no settings.json key). */
			getOpenAtLogin?: () => Promise<boolean>;
			setOpenAtLogin?: (on: boolean) => Promise<boolean>;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
		};
	}
}

const SidebarContext = createContext<{ open: boolean; toggle: () => void }>({
	open: false,
	toggle: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	// The Tauri web transports live in the pre-React bootstrap and listen to
	// the module-level change hub, not this React hub. Forward change frames
	// and reconnect resyncs into it so their onChange (and this badge) updates.
	useServerEvent("subscriptions-changed", () => emitSubscriptionChange());
	useServerResync(() => emitSubscriptionChange());
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange(() => notifySettingsSaved("keys"));
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// T76: the rail is primary navigation, so a missing key means the
		// drawer is CLOSED. An explicit "1" (old bookmarks/preferences) still
		// opens it; every other value stays closed.
		setOpen(stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Narrow-window auto-close/auto-restore (see SIDEBAR_AUTOCLOSE note):
	// fires only on actual resizes — a boolean compare, no layout work.
	// Both this and the mount effect land before the first paint, so a
	// narrow window never flashes the open sidebar on load.
	useEffect(() => {
		if (!IS_ELECTRON) return; // plain-browser tabs open freely
		const onResize = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	const toggle = useCallback(() => {
		// At a narrow width the drawer is auto-closed (rendered = pref &&
		// !narrow) NO MATTER what the stored preference says. A click means
		// "show the chats": preserve/restore the open preference and ask the
		// shell to widen — the resize listener then flips `narrow` and the
		// drawer appears. Using the raw preference here inverted the first
		// click when it was already "1" and destroyed the preference, so a
		// later widen never restored the sidebar.
		if (narrow) {
			localStorage.setItem(STORAGE_KEY, "1");
			setOpen(true);
			window.lh?.expandWindow();
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: open && !narrow, toggle }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("flex h-dvh", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity]")}>{children}</div>
		</SidebarContext.Provider>
	);
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, toggle } = useSidebar();
	return (
		<span
			// A collapsed slot is 0px wide, but its button is still in the DOM.
			// `inert` removes that focusable-but-unseeable control from the
			// accessibility tree and keyboard/programmatic focus alike; an
			// aria-hidden button left focusable is an ARIA violation (and the
			// browser keeps it in the tab sequence in browsers without the
			// app's global Tab handler).
			inert={open}
			className={cn(
				"sidebar-motion lh-no-drag relative flex h-9 shrink-0 overflow-hidden duration-200",
				open ? "w-0 -mr-3" : "w-9 mr-0 lh-closed-toggle",
			)}
		>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				tabIndex={open ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion duration-200", open ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
function sessionMeta(chat: ChatListItem): string {
	if (chat.compacting) return `Compacting context · ${timeAgo(chat.updatedAt)}`;
	if (chat.pendingQuestion) return `Waiting for input · ${timeAgo(chat.updatedAt)}`;
	if ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) {
		return `Problem waiting · ${timeAgo(chat.updatedAt)}`;
	}
	if (chat.busy) return "Working…";
	return timeAgo(chat.updatedAt);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
}: {
	chat: ChatListItem;
	active: boolean;
	onOpen: () => void;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
	return (
		<button
			type="button"
			onClick={onOpen}
			onContextMenu={onContextMenu}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			className={cn(
				"relative mb-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
				active && "bg-accent",
				kbdSelected && !active && "bg-accent/60 ring-1 ring-border",
			)}
		>
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1">
				{/* Titles are the learner's/teacher's WORDS — Source Sans 3, the
				    same voice the words were typed in (every input is lh-prose);
				    the meta line below stays JetBrains Mono (machine data). One
				    rule, finally applied to the picker too (owner, typography
				    round): mono = chrome, Source Sans = human words. */}
				<span className="block truncate font-prose text-(length:--lh-prose-size)">{chat.title}</span>
				<span className="block text-xs text-muted-foreground">{sessionMeta(chat)}</span>
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice session" />
			)}
		</button>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The meta line stays so the row never changes height mid-edit. */
export function RenameRow({ chat, onCommit, onCancel }: { chat: ChatListItem; onCommit: (next: string) => void; onCancel: () => void }) {
	const [draft, setDraft] = useState(chat.title);
	const interactions = useOptionalInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className="relative mb-0.5 flex w-full items-center rounded-lg bg-accent px-3 py-2"
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => onCommit(draft)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							if (interactions && !interactions.isElementEligible(e.currentTarget)) return;
							interactions?.claimEscape(e);
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename session"
					data-testid="session-rename-input"
					className="lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none"
				/>
				<span className="block truncate text-xs text-muted-foreground">{sessionMeta(chat)}</span>
			</span>
		</div>
	);
}

const TAG_CHIP_CLASS = "h-6 rounded-md border border-border/60 bg-background px-2 text-[11px] leading-none text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground";
const TAG_CHIP_SELECTED = "bg-accent text-accent-foreground ring-1 ring-border-strong";
const TAG_CLEAR_CLASS = "h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground";

export interface TagFilterBarProps {
	chats: readonly ChatListItem[];
	filter: TagFilter;
	onToggle: (kind: "topic" | "file", value: string) => void;
	onClear: () => void;
}

/** The FILES chip bar. Topic tags file chats in the Study tree now; the filter
 * shape keeps `topics` for persistence compat but no topic chips are rendered.
 * Pure: filter state lives in SessionsSidebar. Hidden until chats load, so file
 * chips stay hidden until a loaded chat has a file tag; an ACTIVE filter keeps
 * the bar mounted so its Clear button can undo a persisted pick. */
export function TagFilterBar({ chats, filter, onToggle, onClear }: TagFilterBarProps) {
	const active = filter.topics.length > 0 || filter.files.length > 0;
	const files = tagChipValues(chats.flatMap((c) => c.tags?.files ?? []));
	if (!active && !files.length) return null;

	const selectedFiles = new Set(filter.files.map((f) => f.toLowerCase()));
	const chip = (value: string) => {
		const selected = selectedFiles.has(value.toLowerCase());
		return (
			<button
				key={`file:${value.toLowerCase()}`}
				type="button"
				data-testid="tag-chip"
				data-kind="file"
				aria-pressed={selected}
				title={`file: ${value}`}
				onClick={() => onToggle("file", value)}
				className={cn(TAG_CHIP_CLASS, selected && TAG_CHIP_SELECTED)}
			>
				{value.split(/[\\/]/).filter(Boolean).at(-1) ?? value}
			</button>
		);
	};

	return (
		<div className="flex flex-wrap items-center gap-1 px-2 pb-2 pt-1 max-h-[72px] overflow-y-auto">
			{files.length > 0 && (
				<span className="flex flex-wrap items-center gap-1">
					<span className="text-[10px] uppercase text-faint">FILES</span>
					{files.map((f) => chip(f.value))}
				</span>
			)}
			{active && (
				<>
					{!files.length && (
						<span className="text-[10px] uppercase text-faint">tag filter active</span>
					)}
					<button type="button" data-testid="tag-filter-clear" onClick={onClear} className={TAG_CLEAR_CLASS}>
						Clear
					</button>
				</>
			)}
		</div>
	);
}

function SessionsSidebar() {
	const interactions = useInteractionLayers();
	const { open, toggle } = useSidebar();
	const [chats, setChats] = useState<ChatListItem[]>([]);
	// Hydration must match the exported HTML (React #418), so the device
	// snapshot is applied after mount but before the first paint.
	useLayoutEffect(() => {
		const cached = readLocalSnapshot<ChatListItem[]>(CHATS_SNAPSHOT_KEY);
		if (cached) setChats((prev) => (prev.length ? prev : cached));
	}, []);
	const chatsLoaded = useRef(false);
	const snapshotWriter = useRef(createIdleWriter<ChatListItem[]>((value) => writeLocalSnapshot(CHATS_SNAPSHOT_KEY, value)));
	const [query, setQuery] = useState("");
	const [tagFilter, setTagFilter] = useState<TagFilter>(emptyTagFilter);
	const tagFilterActive = tagFilter.topics.length > 0 || tagFilter.files.length > 0;
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	/* FUZZY (owner round 8, 2026-10-05): subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. Empty query
	 * keeps the natural list order (scores are all 0, sort is stable). */
	const { library, refresh: refreshLibrary } = useLibrary();
	useServerEvent("sources-changed", refreshLibrary);
	// The flat Sessions list follows displayOrder — the keyboard walk follows what is on screen.
	const grouped = useMemo(() => groupChats(library, chats), [library, chats]);
	const shown = useMemo(() => {
		const q = query.trim();
		const list = chats;
		// The tag filter runs AFTER the existing query filter: title-only fuzzy
		// ranking (no tags in the score), then the same AND/OR tag predicate.
		const ranked = q
			? list
				.map((c) => ({ c, score: fuzzyScore(q, c.title) }))
				.filter((r): r is { c: (typeof list)[number]; score: number } => r.score !== null)
				.sort((a, b) => b.score - a.score)
				.map((r) => r.c)
			: grouped ? displayOrder(grouped) : list;
		return applyTagFilter(ranked, tagFilter);
	}, [chats, query, grouped, tagFilter]);

	/* Tag filter persistence: read once after mount (server/client first
	   render agree on the empty filter, like lh:sidebar-open), then write on
	   every explicit toggle/clear. Topic picks saved before T55 are discarded:
	   topics now file chats in the Study tree and must not silently hide them. */
	useEffect(() => {
		try {
			const raw = localStorage.getItem(TAG_FILTER_KEY);
			if (!raw) return;
			const parsed = JSON.parse(raw) as Partial<TagFilter>;
			setTagFilter({
				topics: [],
				files: Array.isArray(parsed.files) ? parsed.files.filter((f): f is string => typeof f === "string") : [],
			});
		} catch { /* a corrupt selection falls back to empty */ }
	}, []);

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async () => {
		// In-flight coalesce (S6): event bursts may land several refresh
		// calls at once — one fetch serves them all; anything newer arrives
		// with the next event's fetch.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		try {
			const res = await fetch("/api/chats", { cache: "no-store" });
			if (!res.ok) return;
			const d = (await res.json()) as { chats?: unknown };
			// A JSON error envelope would otherwise land as `undefined` and
			// crash the shell on the next render's `chats.flatMap(...)`. Keep
			// the last good device snapshot on any malformed payload.
			if (!Array.isArray(d.chats)) return;
			const chats = d.chats.filter((c): c is ChatListItem =>
				!!c && typeof c === "object" && typeof (c as ChatListItem).id === "string" && typeof (c as ChatListItem).title === "string"
				&& typeof (c as ChatListItem).updatedAt === "string" && Number.isFinite(Date.parse((c as ChatListItem).updatedAt)));
			chatsLoaded.current = true;
			setChats(chats);
		} catch {
			// a transient failure keeps the device snapshot on screen
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	// One idle write per burst of optimistic list changes; pagehide/unmount
	// flushes so the next cold start still paints from the latest snapshot.
	useEffect(() => {
		if (chatsLoaded.current) snapshotWriter.current.queue(chats);
	}, [chats]);
	useEffect(() => {
		const flush = () => snapshotWriter.current.flush();
		window.addEventListener("pagehide", flush);
		return () => { window.removeEventListener("pagehide", flush); snapshotWriter.current.flush(); };
	}, []);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	/* INSTANT TURN-STATE (owner, sidebar round 2026-10-02): the open
	   session broadcasts lh:turn-state the instant its turn starts
	   (submitted — the optimistic machine's own flip) and at settle —
	   busy mirrors the server's own definition (isTurnRunning), so the
	   patch is exact: spinner up the moment the action happens, cleared
	   and refetched once at settle (title/order move with turns). The
	   events channel is the backstop for everything only the server
	   knows: other windows, wake turns in unopened sessions. A start on
	   a chat not yet in the snapshot (a brand-new session) = one
	   immediate refresh instead of a patch. */
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh(); // the brand-new session: it isn't in the snapshot yet
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			void refresh(); // settle: the server snapshot is now truthful — land it now
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	/* PUSH (architecture S6, 2026-10-02): the 2.5s poll is RETIRED — the
	   last standing network poll in the app. List truth arrives as
	   events: chats-changed (create/rename/delete — the list-SHAPE
	   writes), and turn-started/turn-settled for EVERY chat (unfiltered:
	   any chat's turn flips busy/order/phase in this list). Announced
	   fetches ride the 250ms trailing debounce (the S4/S5 law); resync
	   (reconnect / dev-restart) is immediate. lh:turn-state +
	   lh:chat-renamed stay for same-tab INSTANTS — local beats any
	   round-trip. */
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current());
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. The selection is a row index into `shown`, so the walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const listApi = useRef<VirtualListApi | null>(null);

	const applyFilter = useCallback((next: TagFilter) => {
		const clean: TagFilter = { topics: [], files: next.files };
		setTagFilter(clean);
		setKbdIndex(null); // indices point into `shown`, which just changed
		try { localStorage.setItem(TAG_FILTER_KEY, JSON.stringify(clean)); } catch { /* private mode */ }
	}, []);
	const toggleTag = useCallback((kind: "topic" | "file", value: string) => {
		if (kind !== "file") return; // topic chips retired; signature kept for persistence compat
		const key = value.toLowerCase();
		setTagFilter((prev) => {
			const current = prev.files;
			const next = current.some((v) => v.toLowerCase() === key)
				? current.filter((v) => v.toLowerCase() !== key)
				: [...current, value];
			const result: TagFilter = { topics: [], files: next };
			try { localStorage.setItem(TAG_FILTER_KEY, JSON.stringify(result)); } catch { /* private mode */ }
			return result;
		});
		setKbdIndex(null);
	}, []);
	const clearTags = useCallback(() => applyFilter(emptyTagFilter()), [applyFilter]);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		setCtxChatId(chat.id);
	};

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxChatId, interactions]);

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) throw new Error(`rename failed: ${res.status}`);
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err); // keep the old title
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		const onFocusSearch = () => {
			if (interactions.getActiveModal() || interactions.getTopLayer()?.kind === "popup") return;
			if (!open) toggle();
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			requestAnimationFrame(() => { if (isInteractionScopeEligible(searchRef.current, interactions)) searchRef.current?.focus(); });
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, toggle, interactions]);

	// The virtual list mounts only its visible slice, so the Nth DOM button is
	// NOT the Nth session. Ask the window for an index-aware scroll instead.
	useEffect(() => {
		if (kbdIndex === null) return;
		listApi.current?.scrollToIndex(kbdIndex);
	}, [kbdIndex]);

	// One quiet refresh at startup. The device snapshot is already on screen;
	// opening the drawer or switching routes must never refetch or unmount it
	// — the push channel (and resync) owns freshness after this.
	useEffect(() => { void refresh(); }, [refresh]);

	return (
		<aside
			className={cn("sidebar-motion shrink-0 overflow-hidden duration-200", open ? "w-72" : "w-0")}
			// Closed = clipped to zero width. `inert` makes that promise real:
			// the session rows, menus and settings button stop being reachable
			// by focus/AT while the drawer is shut (aria-hidden alone leaves
			// them focusable), and focus is dropped when it closes on the
			// button the user just clicked.
			inert={!open}
			aria-hidden={!open}
		>
			<div data-lh-glass className="flex h-full w-72 flex-col border-r bg-background">
				{/* LH wordmark — the owner's header; close toggle sits at the edge.
				    Merged chrome (2026-09-17): in Electron this band is the
				    window's drag surface; in the browser the class is inert.
				    T76 moved the macOS traffic-light clearance to the app
				    rail (which is now first in DOM), so this header no
				    longer carries .lh-lights-gutter. */}
				<div className="lh-drag flex items-center justify-between px-4 py-3">
					{/* The owner's mark (2026-09-17) replaces the "LH" text — still the
					    home link, still vertically centered by the band's items-center.
					    The rail's drag strip keeps it clear of the traffic lights
					    with the lights' own edge-inset as the gap. */}
					{/* Hover mirrors the ghost toggle buttons (owner ask, 2026-09-17):
					    same size-9 chip geometry, same hover:bg-accent treatment.
					    T77: the logo still links to Today; its ⌘G hint is gone now
					    that the chord opens the subjects overview. */}
					<Link
						href="/"
						aria-label="Home"
						className="lh-no-drag flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
					>
						<LhMark className="size-6" />
					</Link>
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							onClick={toggle}
							className="lh-no-drag"
						>
							<PanelLeftCloseIcon className="size-4" />
						</Button>
					</Hint>
				</div>

				{/* Study redesign (owner, 2026-11-18): no core Teaching / Practice
				    doors — a chat starts from Home (Teach | Practice switch there),
				    and the Study plugin places its Subjects door here. */}
				<PluginSidebarActions />

				{/* Dedicated Subjects panel (Round 5): roomy rows above the Sessions section. */}
				<SubjectsPanel
					library={library}
					grouped={grouped}
					pathname={pathname}
					onChanged={refreshLibrary}
				/>

				<div className="flex min-h-0 flex-1 flex-col">
				<div className="mx-3 mb-2 flex items-center gap-2">
					<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Sessions</span>
					<Hint label="Search sessions" action="sessions-search" side="bottom">
					<span className="relative flex-1">
						<Input
							ref={searchRef}
							data-testid="session-search"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								// The list reorders under the query every keystroke —
								// a stale walk index would point at the wrong row.
								setKbdIndex(null);
							}}
							// THE SEARCH OWNS THE WALK (owner, 2026-10-10 — the
							// retired Alt+↑/↓/↵ cycle's successor): ↑/↓ cycle the
							// filtered rows (wrap), Enter opens the walked row —
							// or the FIRST match when nothing is walked (the
							// quick-open pattern) — then blurs (focus returns to
							// the app per the Enter law; the query stays for
							// re-searching). Esc leaves the search (owner,
							// keyboard wave): blur back to normal, and claim the
							// key so the window Esc chain (dictation / abort)
							// doesn't also fire.
							onKeyDown={(e) => {
								// A confirming Enter (or an arrow) belongs to the
								// IME, not to the session walk.
								if (e.nativeEvent?.isComposing) return;
								if (e.key === "Escape") {
									if (!interactions.isElementEligible(e.currentTarget)) return;
									interactions.claimEscape(e);
									e.stopPropagation();
									e.currentTarget.blur();
									return;
								}
								// Modified keys belong to the surface (⇧↵ etc.).
								if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
								const n = shown?.length ?? 0;
								if (n === 0) return;
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									// The rows move, not the caret.
									e.preventDefault();
									const dir = e.key === "ArrowDown" ? 1 : -1;
									setKbdIndex((i) =>
										i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n,
										);
									return;
								}
								if (e.key === "Enter") {
									const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
									if (!target) return;
									e.preventDefault();
									router.push(`/chat/${target.id}`);
									setKbdIndex(null);
									e.currentTarget.blur();
								}
							}}
							placeholder="Search…"
							aria-label="Search sessions"
							className="h-6 rounded-sm border-border bg-background pl-6 text-xs placeholder:text-muted-foreground/60"
						/>
						<SearchIcon className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
					</span>
					</Hint>
				</div>

				{/* File chips sit between the Sessions header and the rows. The
				    bar hides itself when untagged — no "wait for chats" gate. */}
				<TagFilterBar chats={chats} filter={tagFilter} onToggle={toggleTag} onClear={clearTags} />

				{(() => {
					// Subjects/topics live in the panel above; Sessions is always a flat,
					// ranked list (displayOrder keeps the keyboard walk in screen order,
					// including the "Not filed" chats appended at the end). Long
					// histories are windowed; short ones mount every row as before.
					const row = (c: NonNullable<typeof shown>[number], i: number) =>
						renamingId === c.id ? (
							<RenameRow
								key={c.id}
								chat={c}
								onCommit={(next) => void commitRename(c.id, next)}
								onCancel={() => setRenamingId(null)}
							/>
						) : (
							<SessionRow
								key={c.id}
								chat={c}
								active={pathname === `/chat/${c.id}`}
								kbdSelected={i === kbdIndex}
								onOpen={() => {
									setKbdIndex(null);
									router.push(`/chat/${c.id}`);
								}}
								onContextMenu={(e) => openContext(e, c)}
							/>
						);
					if (shown.length === 0) {
						return (
							<div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-2">
								<div className="px-2 py-4 text-xs text-muted-foreground">
									{query.trim()
										? "No sessions match."
										: tagFilterActive
											? "No sessions match these tags."
											: "No sessions yet."}
								</div>
							</div>
						);
					}
					return (
						<VirtualList
							hostRef={listRef}
							apiRef={listApi}
							items={shown}
							rowHeight={68}
							rowHeightAt={(c) => (renamingId === c.id ? 76 : 68)}
							getKey={(c) => c.id}
							className="min-h-0 flex-1 overflow-y-auto p-2"
							renderRow={row}
						/>
					);
				})()}
				</div>

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<ActivitySection />

					{/* Settings entry (settings-app wave): same row language as
					    New session — quiet, bottom-pinned, opens the centered
					    dialog (also mod+, in the keyboard registry). */}
					<div className="px-3 pb-3 pt-1">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => openSettings()}
								data-testid="settings-entry"
								className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<SettingsIcon className="size-3" />
								Settings
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + extraction UX + T17): the coverage
				    block above, then four management actions in order — Rename,
				    Export as Markdown, Open in tile, Delete… (owner ruling).
				    MenuShell owns placement/focus/arrow cycling; the dismissal
				    effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell onClose={() => { setCtxChatId(null); return "closed"; }}
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						{/* The management actions first, then the extraction block
						    (owner refinement round, 2026-09-24; T17 adds Open in tile):
						    Rename/Export/Open in tile/Delete stay at the top, the coverage
						    numbers + Extract affordance sit below the hairline — the block
						    is info + a stateful affordance, the actions above it. Fetched on
						    menu open (the block mounts WITH the menu); 409 = benign. Renders
						    nothing on a failed read. */}
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenamingId(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Export as Markdown…
						</button>
						{/* Tiled chats (T17): open this session beside the others.
						    On /tiles the live board owns its ids, so it takes the add
						    through an event (a push would only re-render the server
						    payload); everywhere else navigate to a fresh one-tile board. */}
						<button
							type="button"
							data-testid="ctx-open-tile"
							onClick={() => {
								const id = ctxChatId;
								setCtxChatId(null);
								if (pathname === "/tiles") window.dispatchEvent(new CustomEvent("lh:tiles-add", { detail: { id } }));
								else router.push(`/tiles?ids=${encodeURIComponent(id)}`);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Open in tile
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete…
						</button>
						<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
						<CoverageMenuBlock chatId={ctxChatId} />
					</MenuShell>
				)}

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={onDeleted}
				/>
			</aside>
	);
}

/** The route surfaces that stay mounted across navigation. Settings is the
 *  shell-level dialog (SettingsDialogProvider), not a page — it is already
 *  permanently mounted. */
const MAIN_SURFACES: readonly string[] = ["/", "/subjects", "/workspace"];

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children }: { children: ReactNode }) {
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	/* Owner rule: visited main routes stay mounted, hidden with Activity's
	 * `mode="hidden"` (display:none). React runs effect cleanups on hide, so
	 * their animations/rAF loops pause; state, DOM and scroll stay put and a
	 * switch back needs no refetch or re-render from scratch. Keys and their
	 * order are stable, so the visible route reuses its hidden instance. */
	const surfaces = useRef(new Map<string, ReactNode>());
	if (MAIN_SURFACES.includes(pathname)) surfaces.current.set(pathname, children);
	const keys = MAIN_SURFACES.filter((key) => surfaces.current.has(key));
	if (!MAIN_SURFACES.includes(pathname)) keys.push(pathname);
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				<AppRail />
				<SessionsSidebar />
				<FilePathDropZone className="relative isolate min-w-0 flex-1" onContentRoot={setContentRoot}>
					{keys.map((key) => (
						<Activity key={key} mode={key === pathname ? "visible" : "hidden"} name={`route:${key}`}>
							{key === pathname ? children : surfaces.current.get(key)}
						</Activity>
					))}
				</FilePathDropZone>
				{/* The single document-level keydown listener (keyboard wave A) —
				    after the content in the tree, but it's window-level so order only
				    matters for the events it dispatches, never for DOM priority. */}
				<KeyboardShortcuts />
				<PluginWidgets />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}
