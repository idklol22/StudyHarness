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
 * T134 — a live context chip (summary + click-through list) sits in the chat's
 * top bar. It is derived from `useStudySpace()` on every render, so it shows
 * the current set of open tiles even while the chat record is still loading.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType } from "react";
import { FilesIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { Chat as ChatEngine } from "@/components/chat";
import { useLibrary } from "@/components/study/subject-panel";
import { buildContextHeader, contextListOf, contextSetOf, type ChatPlacement, type TileComponentProps, type TileRef } from "@/src/core";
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

/** The follow-up chip shown in a child tile's header: "of <parent title>". */
function FollowUpChip({ tile }: { tile: TileRef }) {
	const state = tile.state;
	const parentTitle = typeof state?.parentTitle === "string" ? state.parentTitle : "";
	return (
		<span className={styles.followUpChip} title={`Follow-up of ${parentTitle}`}>
			of {parentTitle}
		</span>
	);
}

/** The "Follow up" action in a chat tile's header. It captures the current
 *  text selection (the same contract as the subject-chat selection toolbar)
 *  and asks the shell to open a fresh tile beside this one. No chat engine is
 *  forked: the new tile renders the same `<Chat>` through this component. */
function FollowUpButton({ tile }: { tile: TileRef }) {
	const studySpace = useStudySpace();
	const [busy, setBusy] = useState(false);
	const onClick = useCallback(() => {
		if (busy || !studySpace.followUp) return;
		const selection = typeof window === "undefined" ? "" : (window.getSelection()?.toString() ?? "").trim();
		setBusy(true);
		try {
			studySpace.followUp(tile.id, selection);
		} finally {
			setBusy(false);
		}
	}, [busy, studySpace, tile.id]);
	return (
		<button
			type="button"
			className={styles.followUpButton}
			aria-label="Follow up"
			title="Follow up"
			disabled={busy || !studySpace.followUp}
			onClick={onClick}
		>
			Follow up
		</button>
	);
}

export function ChatTile({ tile, focused, subject }: TileComponentProps) {
	const studySpace = useStudySpace();
	const { library } = useLibrary();
	const subjectNames = useMemo(() => Object.fromEntries(library.subjects.map((entry) => [entry.id, entry.name])), [library.subjects]);
	const viewContext = buildContextHeader(studySpace.visibleContext());
	const chatId = tile.chatId ?? "";
	const [loaded, setLoaded] = useState<LoadedChat | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let current = true;
		setFailed(false);
		setLoaded(null);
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
				setLoaded(raw);
			})
			.catch(() => { if (current) setFailed(true); });
		return () => { current = false; };
	}, [chatId, attempt]);

	const retry = useCallback(() => setAttempt((n) => n + 1), []);
	const Engine = ChatView;
	const chip = <ContextChip api={studySpace} subjectNames={subjectNames} />;
	const parentTitle = typeof tile.state?.parentTitle === "string" ? tile.state.parentTitle : null;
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
					const selected = typeof window === "undefined" ? "" : (window.getSelection()?.toString() ?? "").trim();
					studySpace.followUp?.(tile.id, selected);
				}}
			>
				Follow up
			</button>
			{chip}
		</>
	);

	return (
		<div data-testid="tile-chat" className="relative flex h-full min-h-0 flex-col">
			{!loaded && (
				<>
					<div className={styles.contextChipBar}>{chip}</div>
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
							<p className="text-[12px] text-muted-foreground">Loading chat…</p>
						)}
					</div>
				</>
			)}
			{loaded && (
				<Engine
					chatId={loaded.id}
					title={loaded.title || tile.title}
					initialMessages={loaded.messages}
					kind="teach"
					startMode={loaded.startMode ?? loaded.placement?.startMode}
					placement={loaded.placement}
					tiled={{ index: 0, focused }}
					idPrefix={`tile-${tile.id}-`}
					viewContext={viewContext}
					topBarExtra={chip}
				/>
			)}
		</div>
	);
}

// Module-load registration (README: never during render, last registration wins).
registerTileKind("chat", ChatTile);
