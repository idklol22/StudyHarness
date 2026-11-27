"use client";

/**
 * 01-T130 — the Workspace study-space chat renderer. It is a normal tile body:
 * the slot owns the surface, border and focus ring, while this component owns
 * loading the saved chat and handing it to the unchanged `<Chat>` engine.
 *
 * The per-turn visible-context header is computed from the workspace snapshot
 * published by `useStudySpace()`; it travels only as the POST body's
 * `viewContext` field and is never added to the transcript.
 */
import { useCallback, useEffect, useState, type ComponentProps, type ComponentType } from "react";
import { Chat as ChatEngine } from "@/components/chat";
import { buildContextHeader, type ChatPlacement, type TileComponentProps } from "@/src/core";
import { useStudySpace } from "../tile-registry.tsx";
import { registerTileKind } from "../tile-registry.tsx";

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

export function ChatTile({ tile, focused, subject }: TileComponentProps) {
	const studySpace = useStudySpace();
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

	return (
		<div data-testid="tile-chat" className="flex h-full min-h-0 flex-col">
			{!loaded && (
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
					topBarExtra={
						<span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
							{subject?.name ?? tile.subjectId}
						</span>
					}
				/>
			)}
		</div>
	);
}

// Module-load registration (README: never during render, last registration wins).
registerTileKind("chat", ChatTile);
