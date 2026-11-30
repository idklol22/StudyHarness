"use client";

/**
 * 01-T130 — the Workspace study-space chat renderer. It is a normal tile body:
 * the slot owns the surface, border and focus ring, while this component owns
 * loading the saved chat and handing it to the unchanged `<Chat>` engine.
 *
 * The per-turn visible-context header is computed from the workspace snapshot
 * published by `useStudySpace()`; it travels only as the POST body's
 * `viewContext` field and is never added to the transcript.
 *
 * 01-T146 — the same snapshot supplies `viewSubjects`: the ordered, unique
 * subject ids of the OPEN NON-CHAT tiles. The subject chip reads the chat's
 * placement and lets the learner change it through the existing placement
 * route; server-side inference does the rest.
 *
 * T134 — a live context chip (summary + click-through list) sits in the chat's
 * top bar. It is derived from `useStudySpace()` on every render, so it shows
 * the current set of open tiles even while the chat record is still loading.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType } from "react";
import { ChevronDownIcon, FilesIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { Chat as ChatEngine } from "@/components/chat";
import { useServerEvent } from "@/components/server-events";
import { subjectColorCss } from "@/components/study/subject-color";
import { useLibrary } from "@/components/study/subject-panel";
import { buildContextHeader, contextListOf, contextSetOf, subjectColor, type ChatPlacement, type TileComponentProps, type TileRef } from "@/src/core";
import { keyedSnapshot, writeSnapshot, type KeyedValue } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
import { useStudySpace } from "../tile-registry.tsx";
import { registerTileKind } from "../tile-registry.tsx";
import styles from "../study-space.module.css";

export type ChatEngineProps = ComponentProps<typeof ChatEngine>;

/** Test seam: the spec allows a mocked `<Chat>` that records props. */
export let ChatView: ComponentType<ChatEngineProps> = ChatEngine;
/** Replace the engine for tests only; production never calls this. */
export function setChatTileEngineForTests(engine: ComponentType<ChatEngineProps> | undefined): void {
	ChatView = engine ?? ChatEngine;
}

interface LoadedChat {
	id: string;
	title: string;
	messages: ChatEngineProps["initialMessages"];
	placement?: ChatPlacement;
	startMode?: ChatPlacement["startMode"];
}

function isLoadedChat(value: unknown): value is LoadedChat {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<LoadedChat>;
	return typeof record.id === "string" && typeof record.title === "string" && Array.isArray(record.messages);
}

interface PopoverRect {
	left: number;
	top: number;
	width: number;
}

const sameRect = (a: PopoverRect | null, b: PopoverRect | null): boolean => {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.left === b.left && a.top === b.top && a.width === b.width;
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max));

/** The entry key `visibleContextOf` builds, mirrored so a chip entry can find
 *  its source tile (and therefore its subject id) without changing that contract. */
function entryKey(kind: string, fileId: string | undefined, title: string, page: number | undefined): string {
	const tilePage = typeof page === "number" && Number.isFinite(page) ? Math.max(1, Math.floor(page)) : "";
	return `${kind}\u0000${fileId ?? ""}\u0000${title}\u0000${tilePage}`;
}

/** 01-T146 — ordered unique subject ids of the open NON-CHAT tiles, taken from
 *  the same context set the file chip displays. Chat tiles are excluded so a
 *  chat's own hint can never vote for its subject. */
export function viewSubjectsOf(tiles: readonly TileRef[]): string[] {
	const set = contextSetOf(tiles, tiles.map((tile) => tile.id));
	const byEntry = new Map<string, string>();
	for (const tile of tiles) {
		if (!tile || typeof tile !== "object" || typeof tile.id !== "string") continue;
		const state: unknown = tile.state;
		const page = state && typeof state === "object" && !Array.isArray(state)
			? (state as Record<string, unknown>).page
			: undefined;
		const key = entryKey(tile.kind, tile.fileId, tile.title, typeof page === "number" ? page : undefined);
		if (!byEntry.has(key)) byEntry.set(key, tile.subjectId);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const entry of set.tiles) {
		if (entry.kind === "chat") continue;
		const id = byEntry.get(entryKey(entry.kind, entry.fileId, entry.title, entry.page));
		if (typeof id === "string" && id && !seen.has(id)) {
			seen.add(id);
			out.push(id);
		}
	}
	return out;
}

/**
 * The live context chip. `api.tiles` is already in reading order (the shell
 * builds it with `readingOrder`), so the same ids feed `contextSetOf`. The
 * library supplies subject names for the popover rows; unknown ids fall back
 * to the id itself.
 *
 * The popover is portaled to `document.body` and fixed-positioned from the
 * chip's viewport rect: the tile surface clips (`overflow: hidden`) and its
 * `backdrop-filter` traps stacking contexts, so an in-flow child would lose
 * rows that extend past the tile. Mirrors the note tile's slash-menu portal.
 */
function ContextChip({ api, subjectNames }: {
	api: ReturnType<typeof useStudySpace>;
	subjectNames: Readonly<Record<string, string>>;
}) {
	const [open, setOpen] = useState(false);
	const [rect, setRect] = useState<PopoverRect | null>(null);
	const rootRef = useRef<HTMLSpanElement | null>(null);
	const popoverRef = useRef<HTMLSpanElement | null>(null);
	const set = useMemo(
		() => contextSetOf(api.tiles, api.tiles.map((tile) => tile.id)),
		[api.tiles],
	);
	const rows = useMemo(() => contextListOf(set, api.tiles, subjectNames), [set, api.tiles, subjectNames]);

	/** Measure in viewport coordinates so no clipping ancestor can trap it. */
	const measure = useCallback(() => {
		const anchor = rootRef.current;
		if (!anchor || typeof window === "undefined" || typeof anchor.getBoundingClientRect !== "function") {
			setRect((old) => (old === null ? old : null));
			return;
		}
		try {
			const bounds = anchor.getBoundingClientRect();
			if (!bounds || !Number.isFinite(bounds.left) || !Number.isFinite(bounds.right)
				|| !Number.isFinite(bounds.top) || !Number.isFinite(bounds.bottom)) {
				setRect((old) => (old === null ? old : null));
				return;
			}
			const narrow = typeof window.matchMedia === "function"
				? window.matchMedia("(max-width: 719px)").matches
				: false;
			// Spec: min(320px, viewport - 32px). Inline width lets the portal
			// size itself without inheriting any tile-relative percentage.
			const width = Math.min(320, Math.max(120, window.innerWidth - 32));
			// Desktop: right-aligned to the chip. Narrow: open leftward from
			// the tile's left edge (the chip itself sits at the far right).
			const tile = anchor.closest?.("[data-tile-id]") as HTMLElement | null;
			const tileLeft = typeof tile?.getBoundingClientRect === "function"
				? tile.getBoundingClientRect().left
				: bounds.left;
			const rawLeft = narrow
				? (Number.isFinite(tileLeft) ? tileLeft + 8 : bounds.left)
				: bounds.right - 8 - width;
			const left = clamp(rawLeft, 8, Math.max(8, window.innerWidth - width - 8));
			// ~28px below the chip's top, flipping above when there is no room.
			const height = 32 + rows.length * 18;
			const below = bounds.top + 28;
			const top = below + height > window.innerHeight - 8
				? clamp(bounds.top - height - 4, 8, Math.max(8, window.innerHeight - height - 8))
				: clamp(below, 8, Math.max(8, window.innerHeight - height - 8));
			const next: PopoverRect = { left, top, width };
			setRect((old) => (sameRect(old, next) ? old : next));
		} catch {
			// A hostile DOM shim must never break the chat tile.
			setRect((old) => (old === null ? old : null));
		}
	}, [rows.length]);

	// Esc closes the popover; the event stays a bubble so other dialogs still
	// see it. Focus/pointer loss outside the chip AND its portal closes it.
	useEffect(() => {
		if (!open) {
			setRect((old) => (old === null ? old : null));
			return;
		}
		measure();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
			setOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("resize", measure);
		window.addEventListener("scroll", measure, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("resize", measure);
			window.removeEventListener("scroll", measure, true);
		};
	}, [open, measure]);

	const popover = open && rect && typeof document !== "undefined"
		? createPortal(
			<span
				ref={popoverRef}
				className={styles.contextPopover}
				role="dialog"
				aria-label="Context"
				style={{ left: rect.left, top: rect.top, width: rect.width }}
			>
				<span className={styles.contextPopoverHeader}>Context</span>
				{rows.length === 0 ? (
					<span className={styles.contextEmpty}>No files open in the Workspace.</span>
				) : (
					rows.map((row, index) => (
						<span key={`${row.subject}-${row.title}-${row.page ?? ""}-${index}`} className={styles.contextRow}>
							<span className={styles.contextDot} aria-hidden="true" />
							<span className={styles.contextRowText}>
								{row.subject} — {row.title}{row.page !== undefined ? ` (p. ${row.page})` : ""}
							</span>
						</span>
					))
				)}
			</span>,
			document.body,
		)
		: null;

	return (
		<span ref={rootRef} className={styles.contextChipRoot}>
			<button
				type="button"
				className={styles.contextChip}
				aria-label={set.summary}
				aria-expanded={open ? "true" : "false"}
				title={set.summary}
				onClick={() => setOpen((value) => !value)}
			>
				<FilesIcon size={13} aria-hidden="true" className={styles.contextChipIcon} />
				<span className={styles.contextChipLabel}>{set.summary}</span>
			</button>
			{popover}
		</span>
	);
}

interface SubjectLike { id: string; name: string; color?: number }

interface ScopeRow { id: string | undefined; name: string }

/**
 * 01-T146 — the subject chip. ALL transient state lives here (never in
 * ChatTile), so a switch announcement or a placement PUT re-renders only this
 * chip: the engine's props are captured once per mount, never by a refetch.
 * `chats-changed` re-reads ONLY `placement` from GET /api/chats/:id; it must
 * not run the tile's `loaded` effect (that would remount a live stream).
 */
function SubjectScopeChip({ chatId, subjects, subjectId }: {
	chatId: string;
	subjects: readonly SubjectLike[];
	subjectId?: string;
}) {
	const names = useMemo(() => Object.fromEntries(subjects.map((subject) => [subject.id, subject.name])), [subjects]);
	const [currentId, setCurrentId] = useState<string | undefined>(subjectId);
	const currentRef = useRef(currentId);
	currentRef.current = currentId;
	const previousProp = useRef(subjectId);
	useEffect(() => {
		if (subjectId !== previousProp.current) {
			previousProp.current = subjectId;
			currentRef.current = subjectId;
			setCurrentId(subjectId);
		}
	}, [subjectId]);

	const [open, setOpen] = useState(false);
	const [rect, setRect] = useState<PopoverRect | null>(null);
	const [cursor, setCursor] = useState(0);
	const [switchName, setSwitchName] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
	useEffect(() => () => { for (const timer of timers.current) clearTimeout(timer); }, []);
	const localCommit = useRef<{ id: string | null } | null>(null);

	const rootRef = useRef<HTMLSpanElement | null>(null);
	const popoverRef = useRef<HTMLSpanElement | null>(null);
	const rows = useMemo<ScopeRow[]>(
		() => [{ id: undefined, name: "All subjects (clear)" }, ...subjects.map((subject) => ({ id: subject.id, name: subject.name }))],
		[subjects],
	);

	const known = typeof currentId === "string" && typeof names[currentId] === "string";
	const label = known ? names[currentId!]! : "All subjects";
	const dotColor = known ? subjectColorCss(subjectColor(subjects, currentId!)) : undefined;

	const commit = useCallback(async (nextId: string | undefined) => {
		const previous = currentRef.current;
		localCommit.current = { id: nextId ?? null };
		currentRef.current = nextId;
		setCurrentId(nextId);
		setOpen(false);
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/placement`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					placement: nextId ? { subjectId: nextId, topicIds: [], startMode: "scratch" } : null,
				}),
			});
			if (!response.ok) throw new Error("Placement change failed.");
		} catch {
			currentRef.current = previous;
			setCurrentId(previous);
			localCommit.current = null;
			setFailed(true);
			timers.current.push(setTimeout(() => setFailed(false), 3000));
		}
	}, [chatId]);

	// The chip's ONLY server read: placement, on the existing list-shape event.
	useServerEvent("chats-changed", () => {
		void fetch(`/api/chats/${encodeURIComponent(chatId)}`)
			.then((response) => response.ok ? response.json() : null)
			.then((raw) => {
				const placement = (raw as { placement?: { subjectId?: unknown } } | null)?.placement;
				const nextId = typeof placement?.subjectId === "string" ? placement.subjectId : undefined;
				const previous = currentRef.current;
				if (nextId === previous) return;
				const pending = localCommit.current;
				const isLocal = pending !== null && pending.id === nextId;
				if (isLocal) localCommit.current = null;
				currentRef.current = nextId;
				setCurrentId(nextId);
				if (!isLocal && nextId) {
					setSwitchName(names[nextId] ?? nextId);
					timers.current.push(setTimeout(() => setSwitchName(null), 4000));
				}
			})
			.catch(() => { /* an event is a hint, never a reason to break the tile */ });
	});

	const measure = useCallback(() => {
		const anchor = rootRef.current;
		if (!anchor || typeof window === "undefined" || typeof anchor.getBoundingClientRect !== "function") {
			setRect((old) => (old === null ? old : null));
			return;
		}
		try {
			const bounds = anchor.getBoundingClientRect();
			if (!bounds || !Number.isFinite(bounds.left) || !Number.isFinite(bounds.right)
				|| !Number.isFinite(bounds.top) || !Number.isFinite(bounds.bottom)) {
				setRect((old) => (old === null ? old : null));
				return;
			}
			const narrow = typeof window.matchMedia === "function"
				? window.matchMedia("(max-width: 719px)").matches
				: false;
			const viewportWidth = Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
			const width = Math.min(320, Math.max(120, viewportWidth - 32));
			const tile = anchor.closest?.("[data-tile-id]") as HTMLElement | null;
			const tileLeft = typeof tile?.getBoundingClientRect === "function"
				? tile.getBoundingClientRect().left
				: bounds.left;
			const rawLeft = narrow
				? (Number.isFinite(tileLeft) ? tileLeft + 8 : bounds.left)
				: bounds.right - 10 - width;
			const left = clamp(rawLeft, 8, Math.max(8, window.innerWidth - width - 8));
			const viewportHeight = Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
			const height = 32 + rows.length * 24;
			const below = bounds.top + 26;
			const top = below + height > viewportHeight - 8
				? clamp(bounds.top - height - 4, 8, Math.max(8, viewportHeight - height - 8))
				: clamp(below, 8, Math.max(8, viewportHeight - height - 8));
			const next: PopoverRect = { left, top, width };
			setRect((old) => (sameRect(old, next) ? old : next));
		} catch {
			setRect((old) => (old === null ? old : null));
		}
	}, [rows.length]);

	useEffect(() => {
		if (!open) {
			setRect((old) => (old === null ? old : null));
			return;
		}
		measure();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") { setOpen(false); return; }
			if (event.key === "ArrowDown") { event.preventDefault(); setCursor((value) => (value + 1) % rows.length); return; }
			if (event.key === "ArrowUp") { event.preventDefault(); setCursor((value) => (value - 1 + rows.length) % rows.length); return; }
			if (event.key === "Enter") {
				event.preventDefault();
				const row = rows[cursor];
				if (row) void commit(row.id);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
			setOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("resize", measure);
		window.addEventListener("scroll", measure, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("resize", measure);
			window.removeEventListener("scroll", measure, true);
		};
	}, [open, measure, rows, cursor, commit]);

	const popover = open && rect && typeof document !== "undefined"
		? createPortal(
			<span
				ref={popoverRef}
				className={styles.contextPopover}
				role="dialog"
				aria-label="Study subject"
				style={{ left: rect.left, top: rect.top, width: rect.width }}
			>
				<span className={styles.contextPopoverHeader}>Study subject</span>
				{rows.map((row, index) => (
					<button
						key={row.id ?? "clear"}
						type="button"
						className={styles.subjectScopeRow}
						aria-selected={index === cursor ? "true" : "false"}
						onClick={() => void commit(row.id)}
					>
						<span
							className={styles.subjectScopeDot}
							aria-hidden="true"
							style={{ background: row.id ? subjectColorCss(subjectColor(subjects, row.id)) : "var(--color-muted-foreground)" }}
						/>
						<span className={styles.contextRowText}>{row.name}</span>
					</button>
				))}
			</span>,
			document.body,
		)
		: null;

	if (subjects.length === 0) return null; // empty library: no subject to show or change

	return (
		<span ref={rootRef} className={styles.subjectScopeRoot}>
			<button
				type="button"
				className={styles.subjectScopeChip}
				aria-label={`Study subject: ${label}. Click to change.`}
				aria-expanded={open ? "true" : "false"}
				title={switchName ? `Switched to ${switchName} from your question` : `Study subject: ${label}. Click to change.`}
				onClick={() => setOpen((value) => !value)}
			>
				<span className={styles.subjectScopeDot} aria-hidden="true" style={dotColor ? { background: dotColor } : undefined} data-muted={known ? undefined : "true"} />
				<span className={styles.subjectScopeLabel}>{label}</span>
				{switchName && <span className={styles.subjectScopeSwitch}>→ {switchName}</span>}
				<ChevronDownIcon size={10} aria-hidden="true" />
			</button>
			{failed && <span className={styles.subjectScopeError} role="status">Couldn&apos;t change subject</span>}
			{popover}
		</span>
	);
}

export function ChatTile({ tile, focused, subject }: TileComponentProps) {
	const studySpace = useStudySpace();
	const { library } = useLibrary();
	const subjectNames = useMemo(() => Object.fromEntries(library.subjects.map((entry) => [entry.id, entry.name])), [library.subjects]);
	const viewContext = buildContextHeader(studySpace.visibleContext());
	const viewSubjects = useMemo(() => viewSubjectsOf(studySpace.tiles), [studySpace.tiles]);
	const chatId = tile.chatId ?? "";
	// T176: the static route screens already cache `chat:<id>`; mount the real
	// engine from that snapshot instead of showing a loading line.
	const chatKey = `chat:${chatId}`;
	const cachedChat = useSnapshot<LoadedChat>(chatKey);
	// 01-T176 review: keep the key beside the fetch so a chat switch cannot
	// paint the previous chat's messages under the new chat's id.
	const [fetchedChat, setFetchedChat] = useState<KeyedValue<LoadedChat> | null>(null);
	const loaded = keyedSnapshot(fetchedChat, chatKey, cachedChat && isLoadedChat(cachedChat) ? cachedChat : null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let current = true;
		setFailed(false);
		setFetchedChat(null);
		if (!chatId) {
			setFailed(true);
			return () => { current = false; };
		}
		void fetch(`/api/chats/${encodeURIComponent(chatId)}`)
			.then((response) => {
				if (!response.ok) throw new Error(`Chat load failed: ${response.status}`);
				return response.json();
			})
			.then((raw: unknown) => {
				if (!current) return;
				if (!isLoadedChat(raw)) throw new Error("Chat record is invalid");
				setFetchedChat({ key: chatKey, value: raw });
				writeSnapshot(chatKey, raw);
			})
			.catch(() => { if (current) setFailed(true); });
		return () => { current = false; };
	}, [chatId, attempt, chatKey]);

	const retry = useCallback(() => setAttempt((n) => n + 1), []);
	const Engine = ChatView;
	const chip = <ContextChip api={studySpace} subjectNames={subjectNames} />;
	const scopeChip = <SubjectScopeChip chatId={chatId} subjects={library.subjects} subjectId={loaded?.placement?.subjectId} />;
	const parentTitle = typeof tile.state?.parentTitle === "string" ? tile.state.parentTitle : null;
	// FIX ASK-ABOUT — the shell stores the selected passage on the tile; hand it
	// to Chat as the opening prompt instead of dropping it on the floor.
	const initialPrompt = typeof tile.state?.draft === "string" && tile.state.draft.trim()
		? tile.state.draft : undefined;
	const header = (
		<>
			{parentTitle && <span className={styles.followUpChip} title={`Follow-up of ${parentTitle}`}>of {parentTitle}</span>}
			<button
				type="button"
				className={styles.followUpButton}
				data-testid="chat-tile-follow-up"
				aria-label="Follow up"
				title="Follow up"
				onClick={() => {
					const selected = typeof window === "undefined" ? "" : (window.getSelection?.()?.toString() ?? "").trim();
					studySpace.followUp?.(tile.id, selected);
				}}
			>
				Follow up
			</button>
			<span className={styles.scopeChipRow}>
				{scopeChip}
				{chip}
			</span>
		</>
	);

	return (
		<div data-testid="tile-chat" className="relative flex h-full min-h-0 flex-col">
			{!loaded && (
				<>
					<div className={styles.contextChipBar}>{header}</div>
					<div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
						{failed ? (
							<>
								<p className="text-[12px] text-muted-foreground">Couldn&apos;t load chat</p>
								<button
									type="button"
									className="rounded border border-border px-2 py-1 text-[12px] text-muted-foreground"
									onClick={retry}
								>
									Retry
								</button>
							</>
						) : (
							// T176: a cold chat paints an honest empty transcript.
							<p className="text-[12px] text-muted-foreground">This chat has no messages yet.</p>
						)}
					</div>
				</>
			)}
			{loaded && (
				<Engine
					chatId={loaded.id}
					title={loaded.title || tile.title}
					initialMessages={loaded.messages}
					initialPrompt={initialPrompt}
					kind="teach"
					startMode={loaded.startMode ?? loaded.placement?.startMode}
					placement={loaded.placement}
					tiled={{ index: 0, focused }}
					idPrefix={`tile-${tile.id}-`}
					viewContext={viewContext}
					viewSubjects={viewSubjects}
					topBarExtra={header}
				/>
			)}
		</div>
	);
}

// Module-load registration (README: never during render, last registration wins).
registerTileKind("chat", ChatTile);
