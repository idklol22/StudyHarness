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
import { Chat as ChatEngine } from "@/components/chat";
import { useLibrary } from "@/components/study/subject-panel";
import { buildContextHeader, contextListOf, contextSetOf, type ChatPlacement, type TileComponentProps } from "@/src/core";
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

/**
 * The live context chip. `api.tiles` is already in reading order (the shell
 * builds it with `readingOrder`), so the same ids feed `contextSetOf`. The
 * library supplies subject names for the popover rows; unknown ids fall back
 * to the id itself.
 */
function ContextChip({ api, subjectNames }: {
	api: ReturnType<typeof useStudySpace>;
	subjectNames: Readonly<Record<string, string>>;
}) {
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLSpanElement | null>(null);
	const set = useMemo(
		() => contextSetOf(api.tiles, api.tiles.map((tile) => tile.id)),
		[api.tiles],
	);
	const rows = useMemo(() => contextListOf(set, api.tiles, subjectNames), [set, api.tiles, subjectNames]);

	// Esc closes the popover; the event stays a bubble so other dialogs still
	// see it. Focus loss outside the chip also closes it.
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (target && rootRef.current && !rootRef.current.contains(target)) setOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open]);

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
			{open && (
				<span className={styles.contextPopover} role="dialog" aria-label="Context">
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
				</span>
			)}
		</span>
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

	return (
		<div data-testid="tile-chat" className="flex h-full min-h-0 flex-col">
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
