import { redirect } from "next/navigation";
import { Chat } from "@/components/chat";
import type { TiledChatPayload } from "@/components/workspace";
import { parseTileIds, placementTopicIds, slotsConfigured } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * Tiled board (T17 → T27). Server-renders every chat's full props from the same
 * sources as /chat/[id]; the first valid id hosts the transcript and the rest
 * become windows in its snap workspace. Next 16: searchParams is a Promise and
 * may arrive as a repeated-param array.
 */
export default async function TilesPage({
	searchParams,
}: {
	searchParams: Promise<{ ids?: string | string[] }>;
}) {
	const { ids: raw } = await searchParams;
	const ids = parseTileIds(raw);
	const record = readSettingsRecord();
	const chats: Record<string, TiledChatPayload> = {};
	for (const id of ids) {
		const chat = getChat(id);
		if (!chat) continue; // a stale/unknown id is dropped, never an error card
		const placementIds = chat.placement ? placementTopicIds(chat.placement) : [];
		const notesTopic = placementIds.length === 1 ? placementIds[0] : undefined;
		chats[id] = {
			id: chat.id,
			title: chat.title,
			kind: chat.kind ?? "teach",
			startMode: chat.placement?.startMode,
			notesHref: chat.placement ? `/subjects/${chat.placement.subjectId}${notesTopic ? `/${notesTopic}` : ""}#notes` : undefined,
			placement: chat.placement,
			// The record IS native agent history — the client derives the view.
			initialMessages: chat.messages,
			initialError: turnFailure(chat.id),
			initialConfigured: slotsConfigured(record?.models),
			initiallyInFlight: isTurnRunning(chat.id),
			initiallyCompacting: compactionInFlight(chat.id),
		};
	}
	const validIds = ids.filter(id => !!chats[id]);
	if (validIds.length === 0) redirect("/");
	const host = chats[validIds[0]!]!;
	return <Chat
		chatId={host.id}
		title={host.title}
		kind={host.kind ?? "teach"}
		startMode={host.startMode}
		notesHref={host.notesHref}
		placement={host.placement}
		initialMessages={host.initialMessages}
		initialError={host.initialError}
		initiallyInFlight={host.initiallyInFlight}
		initiallyCompacting={host.initiallyCompacting}
		initialConfigured={host.initialConfigured}
		workspaceChats={chats}
	/>;
}
