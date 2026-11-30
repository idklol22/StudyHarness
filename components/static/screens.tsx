"use client";

/**
 * 01-T169 — thin client screens behind the prerendered page shells.
 *
 * Every server-side data read that used to live in an app page file happens
 * here against the same relative /api/... endpoints the dev server serves.
 * Data is seeded from the snapshot cache (via useSyncExternalStore, so
 * hydration cannot mismatch) so the first painted frame is real data rather
 * than a loading state; the network refresh is quiet.
 *
 * Query strings come from window.location.search in an effect, never from
 * the useSearchParams hook: that hook makes Next client-render the subtree and
 * write an empty Suspense fallback into the exported HTML.
 */

import { useEffect, useMemo, useState, type ComponentProps } from "react";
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
import { useSnapshot } from "@/src/lib/use-snapshot";
import { mergeSettingsResponse } from "@/src/lib/settings-snapshot";
import { useReplaceRoute } from "@/src/lib/static-navigation";
import { TodayScreen } from "@/components/today/today-screen";
import { Chat } from "@/components/chat";
import { NewSession } from "@/components/new-session";
import { SubjectPage } from "@/components/study/subject-page";
import { ScopePage } from "@/components/study/scope-page";
import { MaterialReader } from "@/components/study/material-reader";
import { PluginViewScreen } from "@/components/plugin-view";
import type { TiledChatPayload } from "@/components/workspace";
import { useBrowserLocation, useQueryString, useRouteId, useRouteIds, useRouteIdsState } from "./route-ids";

/** Query params without useSearchParams — the server render sees no query,
 * so the exported HTML always contains a real page shell. */
function useQueryParams(): URLSearchParams {
	const search = useQueryString();
	return useMemo(() => new URLSearchParams(search), [search]);
}

/** A real, prerenderable shell for routes whose data is client-owned. It is
 * what the build writes into HTML and what hydrates until the API/snapshot
 * supplies the screen — never a spinner or an empty Suspense fallback. */
function RouteShell({ label, testId }: { label: string; testId: string }) {
	return (
		<div data-testid={testId} className="flex h-dvh min-w-0 flex-col">
			<header className="flex h-[58px] shrink-0 items-center px-4 text-[19px] font-semibold tracking-tight">{label}</header>
		</div>
	);
}

/** GET /api/settings → the whole delta record. A null response while a
 * snapshot exists means "no update" (first boot / file-access error), not a
 * reset: keep the saved theme and setup state on screen. */
function useSettingsSeed(): UserSettings | null {
	const saved = useSnapshot<UserSettings | null>("settings");
	const [override, setOverride] = useState<UserSettings | null | undefined>(undefined);
	useEffect(() => {
		let live = true;
		void fetch("/api/settings", { cache: "no-store" })
			.then((response) => response.ok ? response.json() as Promise<{ settings?: UserSettings | null }> : Promise.resolve({ settings: null } as { settings?: UserSettings | null }))
			.then((body) => {
				const result = mergeSettingsResponse(body.settings ?? null, readSnapshot<UserSettings | null>("settings"));
				if (!result.update) return;
				writeSnapshot("settings", result.value);
				if (live) setOverride(result.value);
			})
			.catch(() => { /* the snapshot stays on screen */ });
		return () => { live = false; };
	}, []);
	return override !== undefined ? override : saved;
}

/** Today, with the old `?view=map` escape hatch kept as client navigation. */
export function HomeScreen() {
	const { search, ready } = useBrowserLocation();
	const viewParam = useMemo(() => new URLSearchParams(search).get("view") ?? undefined, [search]);
	const [view, setView] = useState<string | undefined>(undefined);
	const replace = useReplaceRoute();
	const map = todayViewForParam(view) === "map";
	const record = useSettingsSeed();
	useEffect(() => { setView(viewParam); }, [viewParam]);
	useEffect(() => { if (ready && map) replace("/subjects"); }, [map, ready, replace]);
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
	const chatRoute = useRouteIdsState("/chat/[id]");
	const id = chatRoute.ids?.id ?? null;
	const promptParam = useQueryParams().get("prompt") ?? undefined;
	const [prompt, setPrompt] = useState<string | undefined>(undefined);
	const replace = useReplaceRoute();
	const record = useSettingsSeed();
	const saved = useSnapshot<ChatPayload | null>(id ? `chat:${id}` : "chat:none");
	const [override, setOverride] = useState<ChatPayload | null | undefined>(undefined);
	const chat = override !== undefined ? override : saved;
	useEffect(() => { setPrompt(promptParam); }, [promptParam]);
	useEffect(() => {
		// Never redirect on the empty hydration value: wait until the real
		// pathname has been read from window.location.
		if (!chatRoute.ready) return;
		if (!id) { replace("/chat/new"); return; }
		let live = true;
		void fetch(`/api/chats/${encodeURIComponent(id)}`, { cache: "no-store" })
			.then(async (response) => {
				if (response.status === 404) { if (live) replace("/"); return null; }
				if (!response.ok) throw new Error(`Chat request failed (${response.status}).`);
				return await response.json() as ChatPayload;
			})
			.then((next) => {
				if (!next || !live) return;
				writeSnapshot(`chat:${id}`, next);
				setOverride(next);
			})
			.catch(() => { /* keep the last good snapshot */ });
		return () => { live = false; };
	}, [chatRoute.ready, id, replace]);
	if (!id || !chat) return <RouteShell testId="chat-route-shell" label="Chat" />;
	return <Chat key={chat.id} {...chatProps(chat, slotsConfigured(record?.models), prompt)} />;
}

/** /chat/new — no session is created until the first message is sent. */
export function NewSessionScreen() {
	const modeParam = useQueryParams().get("mode");
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	const record = useSettingsSeed();
	useEffect(() => { setMode(modeParam === "practice" ? "practice" : "teach"); }, [modeParam]);
	return <NewSession initialConfigured={slotsConfigured(record?.models)} mode={mode} />;
}

/** /tiles — the tiled board reads each chat through the same API route. */
export function TilesScreen() {
	const { search, ready } = useBrowserLocation();
	const idsParam = useMemo(() => new URLSearchParams(search).getAll("ids").join("|"), [search]);
	const ids = useMemo(() => parseTileIds(idsParam ? idsParam.split("|") : []), [idsParam]);
	const replace = useReplaceRoute();
	const record = useSettingsSeed();
	const saved = useSnapshot<Record<string, TiledChatPayload> | null>("tiles");
	const [override, setOverride] = useState<Record<string, TiledChatPayload> | null | undefined>(undefined);
	const chats: Record<string, TiledChatPayload> = override === undefined ? (saved ?? {}) : (override ?? {});
	useEffect(() => {
		// As with the chat route, an empty query during hydration is not an
		// invalid /tiles request — wait for the real browser URL.
		if (!ready) return;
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
			setOverride(next);
			const valid = ids.filter((id) => !!next[id]);
			if (valid.length === 0) replace("/");
		});
		return () => { live = false; };
	}, [ids, ready, record, replace]);
	const valid = ids.filter((id) => !!chats[id]);
	if (valid.length === 0) return <RouteShell testId="tiles-route-shell" label="Tiles" />;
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
	return subjectId ? <SubjectPage subjectId={subjectId} /> : <RouteShell testId="subject-route-shell" label="Subject" />;
}

export function TopicRouteScreen() {
	const ids = useRouteIds("/subjects/[subjectId]/[topicId]");
	return ids ? <ScopePage subjectId={ids.subjectId!} topicId={ids.topicId} /> : <RouteShell testId="topic-route-shell" label="Topic" />;
}

export function ReadRouteScreen() {
	const ids = useRouteIds("/subjects/[subjectId]/read/[materialId]");
	const pageParam = useQueryParams().get("page");
	const [startPage, setStartPage] = useState<number | undefined>(undefined);
	useEffect(() => { setStartPage(pageParam && /^\d+$/.test(pageParam) ? Number(pageParam) : undefined); }, [pageParam]);
	if (!ids) return <RouteShell testId="reader-route-shell" label="Material reader" />;
	return <MaterialReader subjectId={ids.subjectId!} materialId={ids.materialId!} startPage={startPage} />;
}

export function PluginRouteScreen() {
	const ids = useRouteIds("/plugins/[pluginId]/[viewId]");
	return ids ? <PluginViewScreen pluginId={ids.pluginId!} viewId={ids.viewId!} /> : <RouteShell testId="plugin-route-shell" label="Plugin" />;
}

/** Settings is dialog-only; the URL stays routable for old bookmarks. The
 * static export uses a full document replace so no RSC response is needed. */
export function SettingsScreen() {
	const replace = useReplaceRoute();
	useEffect(() => { replace("/chat/new?settings=1"); }, [replace]);
	return <RouteShell testId="settings-route-shell" label="Settings" />;
}
