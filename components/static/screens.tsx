"use client";

/**
 * 01-T169 — thin client screens behind the prerendered page shells.
 *
 * Every server-side data read that used to live in an app page file happens
 * here against the same relative /api/... endpoints the dev server serves.
 * Data is seeded from the snapshot cache so the first painted frame is real
 * data rather than a loading state; the network refresh is quiet.
 */

import { useEffect, useState, type ComponentProps } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
	parseTileIds,
	placementTopicIds,
	resolveSettings,
	slotsConfigured,
	todayViewForParam,
	type ChatPlacement,
	type LhMessage,
	type UserSettings,
} from "@/src/core";
import { readSnapshot, writeSnapshot } from "@/src/lib/snapshot-cache";
import { TodayScreen } from "@/components/today/today-screen";
import { Chat } from "@/components/chat";
import { NewSession } from "@/components/new-session";
import { SubjectPage } from "@/components/study/subject-page";
import { ScopePage } from "@/components/study/scope-page";
import { MaterialReader } from "@/components/study/material-reader";
import { PluginViewScreen } from "@/components/plugin-view";
import type { TiledChatPayload } from "@/components/workspace";
import { useRouteId, useRouteIds } from "./route-ids";

/** GET /api/settings → the whole delta record. Shared by the screens that
 * used to ask the server for `slotsConfigured` / `resolveSettings`. */
function useSettingsSeed() {
	const [record, setRecord] = useState<UserSettings | null>(() => readSnapshot<UserSettings | null>("settings"));
	useEffect(() => {
		let live = true;
		void fetch("/api/settings", { cache: "no-store" })
			.then((response) => response.ok ? response.json() as Promise<{ settings?: UserSettings | null }> : Promise.resolve({ settings: null } as { settings?: UserSettings | null }))
			.then((body) => {
				const next = body.settings ?? null;
				writeSnapshot("settings", next);
				if (live) setRecord(next);
			})
			.catch(() => { /* the snapshot stays on screen */ });
		return () => { live = false; };
	}, []);
	return record;
}

/** Today, with the old `?view=map` escape hatch kept as client navigation. */
export function HomeScreen() {
	const params = useSearchParams();
	const router = useRouter();
	const view = params.get("view") ?? undefined;
	const map = todayViewForParam(view) === "map";
	const record = useSettingsSeed();
	useEffect(() => { if (map) router.replace("/subjects"); }, [map, router]);
	if (map) return null;
	return (
		<TodayScreen
			initialConfigured={slotsConfigured(record?.models)}
			rendering={resolveSettings(record).graph.rendering}
		/>
	);
}

interface ChatPayload {
	id: string;
	title: string;
	kind?: "teach" | "practice";
	placement?: ChatPlacement;
	messages: LhMessage[];
	turnError?: string;
	turnInFlight?: boolean;
	compacting?: boolean;
}

function chatProps(chat: ChatPayload, configured: boolean, prompt?: string): ComponentProps<typeof Chat> {
	const placementIds = chat.placement ? placementTopicIds(chat.placement) : [];
	const filesTopic = placementIds.length === 1 ? placementIds[0] : undefined;
	return {
		chatId: chat.id,
		title: chat.title,
		kind: chat.kind ?? "teach",
		startMode: chat.placement?.startMode,
		filesHref: chat.placement ? `/subjects/${chat.placement.subjectId}${filesTopic ? `/${filesTopic}` : ""}#files` : undefined,
		placement: chat.placement,
		initialMessages: chat.messages,
		initialError: chat.turnError,
		initialConfigured: configured,
		initialPrompt: prompt,
		initiallyInFlight: chat.turnInFlight,
		initiallyCompacting: chat.compacting,
	};
}

/** /chat/[id] — the record now arrives from GET /api/chats/<id>. */
export function ChatRouteScreen() {
	const id = useRouteId("/chat/[id]", "id");
	const params = useSearchParams();
	const router = useRouter();
	const record = useSettingsSeed();
	const prompt = params.get("prompt") ?? undefined;
	const [chat, setChat] = useState<ChatPayload | null>(() => id ? readSnapshot<ChatPayload>(`chat:${id}`) : null);
	useEffect(() => {
		if (!id) { router.replace("/chat/new"); return; }
		let live = true;
		void fetch(`/api/chats/${encodeURIComponent(id)}`, { cache: "no-store" })
			.then(async (response) => {
				if (response.status === 404) { router.replace("/"); return null; }
				if (!response.ok) throw new Error(`Chat request failed (${response.status}).`);
				return await response.json() as ChatPayload;
			})
			.then((next) => {
				if (!next || !live) return;
				writeSnapshot(`chat:${id}`, next);
				setChat(next);
			})
			.catch(() => { /* keep the last good snapshot */ });
		return () => { live = false; };
	}, [id, router]);
	if (!id || !chat) return null;
	return <Chat key={chat.id} {...chatProps(chat, slotsConfigured(record?.models), prompt)} />;
}

/** /chat/new — no session is created until the first message is sent. */
export function NewSessionScreen() {
	const params = useSearchParams();
	const record = useSettingsSeed();
	const mode = params.get("mode") === "practice" ? "practice" : "teach";
	return <NewSession initialConfigured={slotsConfigured(record?.models)} mode={mode} />;
}

/** /tiles — the tiled board reads each chat through the same API route. */
export function TilesScreen() {
	const params = useSearchParams();
	const router = useRouter();
	const record = useSettingsSeed();
	const ids = parseTileIds(params.getAll("ids"));
	const [chats, setChats] = useState<Record<string, TiledChatPayload>>(() => {
		const saved = readSnapshot<Record<string, TiledChatPayload>>("tiles");
		return saved ?? {};
	});
	useEffect(() => {
		let live = true;
		void Promise.all(ids.map(async (id): Promise<[string, ChatPayload] | null> => {
			try {
				const response = await fetch(`/api/chats/${encodeURIComponent(id)}`, { cache: "no-store" });
				if (!response.ok) return null;
				return [id, await response.json() as ChatPayload];
			} catch { return null; }
		})).then((loaded) => {
			if (!live) return;
			const next: Record<string, TiledChatPayload> = {};
			for (const row of loaded) {
				if (!row) continue;
				const [id, chat] = row;
				const placementIds = chat.placement ? placementTopicIds(chat.placement) : [];
				const filesTopic = placementIds.length === 1 ? placementIds[0] : undefined;
				next[id] = {
					id: chat.id,
					title: chat.title,
					kind: chat.kind ?? "teach",
					startMode: chat.placement?.startMode,
					filesHref: chat.placement ? `/subjects/${chat.placement.subjectId}${filesTopic ? `/${filesTopic}` : ""}#files` : undefined,
					placement: chat.placement,
					initialMessages: chat.messages,
					initialError: chat.turnError,
					initialConfigured: slotsConfigured(record?.models),
					initiallyInFlight: chat.turnInFlight,
					initiallyCompacting: chat.compacting,
				};
			}
			writeSnapshot("tiles", next);
			setChats(next);
			const valid = ids.filter((id) => !!next[id]);
			if (valid.length === 0) router.replace("/");
		});
		return () => { live = false; };
	}, [ids.join("|"), record, router]);
	const valid = ids.filter((id) => !!chats[id]);
	if (valid.length === 0) return null;
	const host = chats[valid[0]!]!;
	const hostChat: ChatPayload = {
		id: host.id,
		title: host.title,
		kind: host.kind,
		placement: host.placement,
		messages: host.initialMessages,
		turnError: host.initialError,
		turnInFlight: host.initiallyInFlight,
		compacting: host.initiallyCompacting,
	};
	const props = chatProps(hostChat, slotsConfigured(record?.models));
	return <Chat key={host.id} {...props} workspaceChats={chats} />;
}

/** /subjects/<id>, /subjects/<id>/<topic> and the reader: params come from
 * the browser URL; the prerendered `_` values are never used as ids. */
export function SubjectRouteScreen() {
	const subjectId = useRouteId("/subjects/[subjectId]", "subjectId");
	return subjectId ? <SubjectPage subjectId={subjectId} /> : null;
}

export function TopicRouteScreen() {
	const ids = useRouteIds("/subjects/[subjectId]/[topicId]");
	return ids ? <ScopePage subjectId={ids.subjectId!} topicId={ids.topicId} /> : null;
}

export function ReadRouteScreen() {
	const ids = useRouteIds("/subjects/[subjectId]/read/[materialId]");
	const params = useSearchParams();
	if (!ids) return null;
	const raw = params.get("page");
	const startPage = raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
	return <MaterialReader subjectId={ids.subjectId!} materialId={ids.materialId!} startPage={startPage} />;
}

export function PluginRouteScreen() {
	const ids = useRouteIds("/plugins/[pluginId]/[viewId]");
	return ids ? <PluginViewScreen pluginId={ids.pluginId!} viewId={ids.viewId!} /> : null;
}

/** Settings is dialog-only; the URL stays routable for old bookmarks. */
export function SettingsScreen() {
	const router = useRouter();
	useEffect(() => { router.replace("/chat/new?settings=1"); }, [router]);
	return null;
}
