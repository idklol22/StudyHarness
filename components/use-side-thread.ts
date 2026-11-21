"use client";

/** #451's floating/docked companion, now a cascade of follow-up windows per
 * chat plus nested follow-ups. Closing a window detaches only that view;
 * messages live in `ChatRecord.sideChats`, drafts in memory, and layout in
 * per-chat localStorage. No close-time commits or tutor notes. */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
	canNestFollowUp, newSideThreadId, serializeCitation, sideSegmentId,
	type ChatSettings, type LhMessage, type TextSelector, type SideChatMessage, type SideChatThread,
} from "@/src/core";
import {
	parseSideWindowState, serializeSideWindowState, sideWindowsStorageKey, type SideWindowState,
} from "@/src/core";
import { arrangeFrames, cascadeFrame, type SideThreadFrame, type SideThreadViewport } from "./side-thread-float";
import { useServerEvent, useServerResync } from "./server-events";

export type SideThreadAnchor = { kind: "range"; range: Range } | { kind: "element"; element: HTMLElement } | { kind: "composer" };
export interface SidePassage {
	text: string;
	sourceMessageId: string;
	selector?: Omit<TextSelector, "text">;
	/** Set on a nested follow-up: the quoted passage has no native source, so
	 *  it renders as a plain blockquote and is sent as a bare quote. */
	parentThreadId?: string;
}
export interface SideThreadOpenArgs {
	anchor: SideThreadAnchor;
	passage?: SidePassage;
	sourceMessageId?: string;
	questionCallId?: string;
}
export interface SideThreadState {
	threadId: string;
	segmentId: string;
	messages: SideChatMessage[];
	answering: boolean;
	streamText: string;
	pendingPassage?: SidePassage;
	mode: "popover" | "panel";
	anchor: SideThreadAnchor;
	error?: string;
	failedQuestion?: string;
	/** The branch this window came from (nested follow-ups). */
	parentThreadId?: string;
	/** The effective model choice for this follow-up thread: seeded from the
	 *  durable thread, or the header's unsent pick. Sent with every ask. */
	model?: { provider: string; id: string };
	/** True when `model` is a fresh header pick not yet accepted by an ask.
	 *  A resync snapshot must not overwrite it with the durable thread's value. */
	modelPending?: boolean;
	/** T51: a reply arrived while this window was collapsed and unfocused.
	 *  View-only and ephemeral — never written into `SideWindowState`. */
	unread?: boolean;
}

/** One manager owns every window. `frame`/`collapsed`/`arranged` are view
 * state mirrored to localStorage; `mode` is mirrored onto each window so a
 * `SideThreadBody` only ever needs its own state. */
export interface SideThreadManagerState {
	mode: "popover" | "panel";
	windows: Record<string, SideThreadState>;
	frames: Record<string, SideThreadFrame>;
	collapsed: Record<string, boolean>;
	focusedThreadId: string | null;
	arranged: boolean;
	previousFrames?: Record<string, SideThreadFrame>;
}

export type SideThreadAction =
	| { type: "open"; segmentId: string; anchor: SideThreadAnchor; passage?: SidePassage; thread?: SideChatThread;
		threadId?: string; parentThreadId?: string; frame?: SideThreadFrame; viewport?: SideThreadViewport }
	| { type: "focus"; threadId: string }
	| { type: "collapse"; threadId: string }
	| { type: "uncollapse"; threadId: string }
	| { type: "close-window"; threadId: string }
	| { type: "frame"; threadId: string; frame: SideThreadFrame }
	| { type: "arrange-toggle"; viewport: SideThreadViewport }
	| { type: "arrange"; viewport: SideThreadViewport }
	| { type: "hydrate"; saved: SideWindowState; threads: readonly SideChatThread[] }
	| { type: "snapshot"; thread: SideChatThread; answering?: boolean; text?: string }
	| { type: "start"; threadId: string }
	| { type: "accepted"; threadId: string }
	| { type: "text"; threadId: string; text: string }
	| { type: "error"; threadId: string; error: string; question?: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "model"; threadId: string; model?: { provider: string; id: string } }
	| { type: "mode"; mode: "popover" | "panel" };

export const emptySideThreadManager: SideThreadManagerState = {
	mode: "popover", windows: {}, frames: {}, collapsed: {}, focusedThreadId: null, arranged: false,
};

function defaultFrame(viewport: SideThreadViewport): SideThreadFrame {
	return { x: 8, y: 8, width: Math.min(416, Math.max(0, viewport.width - 16)), height: Math.max(0, Math.min(400, viewport.height - 16)) };
}

function arrangeWindows(state: SideThreadManagerState, viewport: SideThreadViewport): SideThreadManagerState {
	const ids = Object.keys(state.windows);
	if (!ids.length) return { ...state, arranged: true };
	const frames = ids.map((id) => state.frames[id] ?? defaultFrame(viewport));
	const arranged = arrangeFrames(frames, viewport);
	return { ...state, arranged: true, frames: Object.fromEntries(ids.map((id, index) => [id, arranged[index]!])) };
}

function sameFrame(a: SideThreadFrame | undefined, b: SideThreadFrame): boolean {
	return !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

type SideStreamAction = Extract<SideThreadAction, { type: "snapshot" | "start" | "accepted" | "text" | "error" | "done" | "model" }>;

function streamWindow(window: SideThreadState, action: SideStreamAction): SideThreadState {
	if (action.type === "snapshot" || action.type === "done") return {
		...window, messages: action.thread.messages,
		// A snapshot reflects the durable thread, except when the header has a
		// pick the server has not accepted yet — that local choice wins.
		...(action.type === "snapshot" && !window.modelPending ? { model: action.thread.model } : {}),
		...(action.type === "done" || (action.type === "snapshot" && action.answering === false && action.thread.messages.at(-1)?.role === "assistant") ? { error: undefined } : {}),
		...(action.type === "done" ? { answering: false, streamText: "" } : {
			...(action.answering !== undefined ? { answering: action.answering } : {}),
			...(action.text !== undefined ? { streamText: action.text } : {}),
		}),
	};
	if (action.type === "start") return { ...window, answering: true, streamText: "", error: undefined, failedQuestion: undefined };
	if (action.type === "accepted") return { ...window, pendingPassage: undefined, modelPending: false };
	if (action.type === "text") return { ...window, answering: true, streamText: action.text };
	if (action.type === "model") return { ...window, model: action.model, modelPending: true };
	return { ...window, answering: false, error: action.error, failedQuestion: action.question };
}

/** Multi-window reducer. Stream actions are keyed by threadId so a stale
 *  stream can never overwrite a different (or closed) window. Opening is
 *  additive (T50): a spawn only ever writes its OWN window/frame/collapse
 *  entry. No other threadId is closed, replaced or relocated by it. */
export function sideThreadReducer(state: SideThreadManagerState = emptySideThreadManager, action: SideThreadAction): SideThreadManagerState {
	switch (action.type) {
		case "open": {
			const threadId = action.threadId ?? action.thread?.id ?? `side_${action.segmentId}`;
			const existing = state.windows[threadId];
			const windows = existing
				? { ...state.windows, [threadId]: { ...existing, mode: state.mode, unread: false, ...(action.passage ? { pendingPassage: action.passage } : {}) } }
				: { ...state.windows, [threadId]: {
					threadId, segmentId: action.segmentId, messages: action.thread?.messages ?? [], answering: false, streamText: "", unread: false,
					mode: state.mode, anchor: action.anchor, pendingPassage: action.passage,
					...(action.thread?.model ? { model: action.thread.model } : {}),
					...(action.parentThreadId ? { parentThreadId: action.parentThreadId } : {}),
				} };
			const frames = action.frame && !sameFrame(state.frames[threadId], action.frame)
				? { ...state.frames, [threadId]: action.frame } : state.frames;
			const next: SideThreadManagerState = {
				...state, windows, frames, focusedThreadId: threadId,
				collapsed: { ...state.collapsed, [threadId]: false },
			};
			return state.arranged && action.viewport ? arrangeWindows(next, action.viewport) : next;
		}
		case "focus": {
			const window = state.windows[action.threadId];
			if (!window) return state;
			const windows = window.unread
				? { ...state.windows, [action.threadId]: { ...window, unread: false } }
				: state.windows;
			return { ...state, focusedThreadId: action.threadId, windows };
		}
		case "collapse": {
			const window = state.windows[action.threadId];
			if (!window || state.collapsed[action.threadId]) return state;
			return { ...state, collapsed: { ...state.collapsed, [action.threadId]: true },
				windows: { ...state.windows, [action.threadId]: { ...window, unread: false } } };
		}
		case "uncollapse": {
			const window = state.windows[action.threadId];
			if (!window || !state.collapsed[action.threadId]) return state;
			return { ...state, collapsed: { ...state.collapsed, [action.threadId]: false },
				windows: { ...state.windows, [action.threadId]: { ...window, unread: false } } };
		}
		case "close-window": {
			if (!Object.hasOwn(state.windows, action.threadId)) return state;
			const windows = { ...state.windows }; delete windows[action.threadId];
			const frames = { ...state.frames }; delete frames[action.threadId];
			const collapsed = { ...state.collapsed }; delete collapsed[action.threadId];
			const focusedThreadId = state.focusedThreadId === action.threadId ? Object.keys(windows).at(-1) ?? null : state.focusedThreadId;
			return { ...state, windows, frames, collapsed, focusedThreadId };
		}
		case "frame":
			return Object.hasOwn(state.windows, action.threadId) && !sameFrame(state.frames[action.threadId], action.frame)
				? { ...state, frames: { ...state.frames, [action.threadId]: action.frame } } : state;
		case "arrange":
			return arrangeWindows(state, action.viewport);
		case "arrange-toggle":
			if (!state.arranged) return { ...arrangeWindows(state, action.viewport), previousFrames: { ...state.frames } };
			return { ...state, arranged: false, frames: state.previousFrames ?? state.frames, previousFrames: undefined };
		case "hydrate": {
			// Only windows whose durable thread still exists come back. The
			// anchor is a benign placeholder: geometry and messages are what the
			// restored view needs until a real selection re-anchors it.
			const byId = new Map(action.threads.map((thread) => [thread.id, thread]));
			const windows: Record<string, SideThreadState> = {};
			for (const id of Object.keys(action.saved.windows)) {
				const thread = byId.get(id);
				if (!thread) continue;
				windows[id] = { threadId: id, segmentId: thread.anchor.messageId, messages: thread.messages,
					answering: false, streamText: "", mode: state.mode, anchor: { kind: "composer" },
					...(thread.model ? { model: thread.model } : {}),
					...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}) };
			}
			const frames = Object.fromEntries(Object.entries(action.saved.windows).filter(([id]) => Object.hasOwn(windows, id))
				.map(([id, entry]) => [id, entry.frame as SideThreadFrame]));
			const collapsed = Object.fromEntries(Object.entries(action.saved.windows).filter(([id]) => Object.hasOwn(windows, id))
				.map(([id, entry]) => [id, entry.collapsed]));
			const focusedThreadId = action.saved.focusedThreadId && Object.hasOwn(windows, action.saved.focusedThreadId) ? action.saved.focusedThreadId : null;
			return { ...state, windows, frames, collapsed, focusedThreadId,
				arranged: action.saved.arranged,
				...(action.saved.previousFrames ? { previousFrames: { ...action.saved.previousFrames } as Record<string, SideThreadFrame> } : {}) };
		}
		case "mode":
			return { ...state, mode: action.mode,
				windows: Object.fromEntries(Object.entries(state.windows).map(([id, window]) => [id, { ...window, mode: action.mode }])) };
		default: {
			const threadId = "thread" in action ? action.thread.id : action.threadId;
			const window = state.windows[threadId];
			if (!window) return state; // closed or never opened: stale stream ignored
			const updated = streamWindow(window, action);
			// T51: only this window's own reply marks its pill unread, and only
			// while it is collapsed and another thread holds focus. Drafts and
			// replies to sibling threads never touch another window's flag.
			const reply = action.type === "text" || action.type === "done";
			const unread = reply && state.collapsed[threadId] === true && state.focusedThreadId !== threadId;
			const next = unread && !window.unread ? { ...updated, unread: true } : updated;
			return next === window ? state : { ...state, windows: { ...state.windows, [threadId]: next } };
		}
	}
}

/** Convert the manager into the localStorage payload (view state only). */
export function sideWindowStateOf(manager: SideThreadManagerState): SideWindowState {
	return {
		windows: Object.fromEntries(Object.entries(manager.windows).map(([id, window]) => [id, {
			frame: manager.frames[id] ?? { x: 8, y: 8, width: 416, height: 400 }, collapsed: manager.collapsed[id] === true,
		}])),
		focusedThreadId: manager.focusedThreadId,
		arranged: manager.arranged,
		...(manager.previousFrames ? { previousFrames: manager.previousFrames } : {}),
	};
}

function viewportSize(): SideThreadViewport {
	if (typeof window === "undefined") return { width: 1400, height: 900 };
	return { width: window.innerWidth, height: window.innerHeight };
}

export function useSideThread(chatId: string, messages: readonly LhMessage[], getWorking?: () => string) {
	const [manager, dispatch] = useReducer(sideThreadReducer, emptySideThreadManager);
	const [threads, setThreads] = useState<SideChatThread[]>([]);
	const managerRef = useRef(manager); managerRef.current = manager;
	const messagesRef = useRef(messages); messagesRef.current = messages;
	const threadsRef = useRef(threads); threadsRef.current = threads;
	const workingRef = useRef(getWorking); workingRef.current = getWorking;
	const connections = useRef(new Map<string, { controller: AbortController; token: number }>());
	const serial = useRef(0);
	const revision = useRef(0);
	const refreshSerial = useRef(0);
	const uncertain = useRef(new Map<string, { segmentId: string; text: string; quote?: string; requestId: string }>());
	const drafts = useRef(new Map<string, string>());
	const [, syncExternalDraft] = useState(0);
	const state = manager.focusedThreadId ? manager.windows[manager.focusedThreadId] ?? null : null;
	const draftFor = useCallback((threadId: string) => drafts.current.get(threadId) ?? "", []);
	const saveDraft = useCallback((threadId: string, text: string, notify = false) => {
		drafts.current.set(threadId, text);
		if (notify) syncExternalDraft((value) => value + 1);
	}, []);
	const adopt = useCallback((thread: SideChatThread) => {
		revision.current++;
		setThreads((current) => current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread]);
	}, []);
	const refresh = useCallback(async () => {
		const request = ++refreshSerial.current;
		const before = revision.current;
		try {
			const response = await fetch(`/api/chats/${chatId}/side-chats`, { cache: "no-store" });
			if (!response.ok) return;
			const payload = await response.json() as { threads: SideChatThread[]; answering: Record<string, string> };
			if (request !== refreshSerial.current || before !== revision.current) return;
			setThreads(payload.threads);
			for (const id of Object.keys(managerRef.current.windows)) {
				const thread = payload.threads.find((entry) => entry.id === id);
				if (thread) dispatch({ type: "snapshot", thread,
					answering: Object.hasOwn(payload.answering, id), text: payload.answering[id] ?? "" });
			}
		} catch { /* a later change/resync retries a detached view's read */ }
	}, [chatId]);
	useEffect(() => { void refresh(); return () => { refreshSerial.current++; for (const { controller } of connections.current.values()) controller.abort(); connections.current.clear(); }; }, [refresh]);
	useServerEvent("side-chats-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerEvent("record-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerResync(() => { void refresh(); });

	// Per-chat layout: read once on mount, apply once durable threads arrive,
	// then write debounced. The durable threads themselves are never mirrored.
	const pendingLayout = useRef<SideWindowState | null>(null);
	useEffect(() => {
		if (typeof localStorage === "undefined") return;
		try {
			pendingLayout.current = parseSideWindowState(localStorage.getItem(sideWindowsStorageKey(chatId)));
		} catch { /* a corrupt layout just starts fresh */ }
	}, [chatId]);
	useEffect(() => {
		if (!pendingLayout.current || !threads.length) return;
		const saved = pendingLayout.current;
		pendingLayout.current = null;
		dispatch({ type: "hydrate", saved, threads });
	}, [threads]);
	useEffect(() => {
		if (typeof localStorage === "undefined") return;
		const timer = setTimeout(() => {
			try { localStorage.setItem(sideWindowsStorageKey(chatId), serializeSideWindowState(sideWindowStateOf(manager))); } catch { /* private mode */ }
		}, 150);
		return () => clearTimeout(timer);
	}, [chatId, manager]);

	const consume = useCallback(async (response: Response, threadId: string, token: number) => {
		if (token !== connections.current.get(threadId)?.token) { await response.body?.cancel(); return; }
		if (!response.ok) {
			const body = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
			throw new Error(typeof body?.error === "string" ? body.error : body?.error?.message ?? "The side conversation could not be reached.");
		}
		const reader = response.body?.getReader();
		if (!reader) throw new Error("The side answer had no response stream.");
		const decoder = new TextDecoder(); let buffer = ""; let terminal = false;
		const apply = (line: string) => {
			if (!line.trim() || token !== connections.current.get(threadId)?.token) return;
			const event = JSON.parse(line) as { type: string; thread?: SideChatThread; text?: string; error?: string };
			if (event.type === "done" || event.type === "error") terminal = true;
			if (event.thread) {
				adopt(event.thread);
				dispatch({ type: event.type === "done" ? "done" : "snapshot", thread: event.thread });
				uncertain.current.delete(threadId);
			} else if (event.type === "text") {
				revision.current++; // an older GET must not rewind a newer stream tail
				dispatch({ type: "text", threadId, text: event.text ?? "" });
			}
			else if (event.type === "error") throw new Error(event.error ?? "The side answer failed.");
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) { buffer += decoder.decode(); if (buffer.trim()) apply(buffer); break; }
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) { apply(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
			}
			if (!terminal && token === connections.current.get(threadId)?.token) throw new Error("The side answer disconnected. Reopen the conversation to reconnect.");
		} finally { reader.releaseLock(); }
	}, [adopt]);

	const detach = useCallback((threadId: string) => {
		connections.current.get(threadId)?.controller.abort();
		connections.current.delete(threadId);
	}, []);
	const attach = useCallback((thread: SideChatThread) => {
		detach(thread.id);
		const controller = new AbortController(); const token = ++serial.current;
		connections.current.set(thread.id, { controller, token });
		void fetch(`/api/chats/${chatId}/side-chats/${thread.id}`, { cache: "no-store", signal: controller.signal })
			.then((response) => consume(response, thread.id, token))
			.catch((error) => { if (!controller.signal.aborted && connections.current.get(thread.id)?.token === token) dispatch({ type: "error", threadId: thread.id, error: String(error.message ?? error) }); });
	}, [chatId, consume, detach]);

	const cascadeFromFocused = useCallback((viewport: SideThreadViewport): SideThreadFrame | undefined => {
		const focused = managerRef.current.focusedThreadId;
		const frame = focused ? managerRef.current.frames[focused] : undefined;
		return frame ? cascadeFrame(frame, viewport) : undefined;
	}, []);
	const open = useCallback(({ anchor, passage, sourceMessageId, questionCallId }: SideThreadOpenArgs) => {
		const source = sourceMessageId ?? passage?.sourceMessageId ?? (questionCallId ? messagesRef.current.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === questionCallId))?.id : undefined);
		const segmentId = sideSegmentId(messagesRef.current, source);
		if (!segmentId) return;
		const thread = threadsRef.current.find((entry) => entry.anchor.messageId === segmentId);
		const threadId = thread?.id ?? `side_${segmentId}`;
		const viewport = viewportSize();
		// A second selection in the same segment focuses the existing window.
		dispatch({ type: "open", segmentId, anchor, passage, thread, threadId,
			...(managerRef.current.windows[threadId] ? {} : { frame: cascadeFromFocused(viewport) }), viewport });
		if (thread) attach(thread);
		else detach(threadId);
	}, [attach, cascadeFromFocused, detach]);
	const openNested = useCallback((parentThreadId: string, passage: SidePassage, anchor: SideThreadAnchor) => {
		// T50: a child is an independent window with its own id; the parent stays
		// open at its own frame and keeps its own draft/model.
		const parent = managerRef.current.windows[parentThreadId];
		if (!parent || !canNestFollowUp(parentThreadId, threadsRef.current)) return;
		const viewport = viewportSize();
		// Placement belongs to the workspace: it docks the child beside the
		// parent. Do not force a cascaded float frame for a nested open; the
		// new thread id and its parentThreadId are kept verbatim.
		dispatch({ type: "open", segmentId: parent.segmentId, anchor: parent.anchor, threadId: newSideThreadId(),
			parentThreadId, passage: { ...passage, parentThreadId }, viewport });
	}, []);
	const focus = useCallback((threadId: string) => dispatch({ type: "focus", threadId }), []);
	const collapse = useCallback((threadId: string) => dispatch({ type: "collapse", threadId }), []);
	const uncollapse = useCallback((threadId: string) => dispatch({ type: "uncollapse", threadId }), []);
	const closeWindow = useCallback((threadId: string) => { detach(threadId); dispatch({ type: "close-window", threadId }); }, [detach]);
	const close = useCallback((expectedThreadId?: string) => {
		const id = expectedThreadId ?? managerRef.current.focusedThreadId;
		if (id) closeWindow(id);
	}, [closeWindow]);
	const collapseFocused = useCallback(() => {
		const id = managerRef.current.focusedThreadId;
		if (id) dispatch({ type: "collapse", threadId: id });
	}, []);
	const setFrame = useCallback((threadId: string, frame: SideThreadFrame) => dispatch({ type: "frame", threadId, frame }), []);
	const toggleArrange = useCallback(() => dispatch({ type: "arrange-toggle", viewport: viewportSize() }), []);

	const ask = useCallback(async (text: string, retry = false, expectedThreadId?: string, images?: readonly Readonly<ImageContent>[]): Promise<boolean> => {
		const threadId = expectedThreadId ?? managerRef.current.focusedThreadId;
		const current = threadId ? managerRef.current.windows[threadId] : null;
		if (!current || current.answering || (!text.trim() && !images?.length && !retry)) return false;
		const passage = current.pendingPassage;
		const quote = passage && !passage.parentThreadId ? serializeCitation({ version: 1, chatId, messageId: passage.sourceMessageId, text: passage.text,
			...(passage.selector ?? { start: 0, end: passage.text.length, prefix: "", suffix: "" }) }) : undefined;
		const previous = uncertain.current.get(current.threadId);
		const requestId = previous?.segmentId === current.segmentId && previous.text === text && previous.quote === quote
			? previous.requestId : `ask_${crypto.randomUUID().replaceAll("-", "")}`;
		uncertain.current.set(current.threadId, { segmentId: current.segmentId, text, quote, requestId });
		detach(current.threadId);
		const controller = new AbortController(); const token = ++serial.current;
		connections.current.set(current.threadId, { controller, token });
		revision.current++;
		dispatch({ type: "start", threadId: current.threadId });
		try {
			const existing = threadsRef.current.some((thread) => thread.id === current.threadId);
			const working = current.segmentId === sideSegmentId(messagesRef.current) ? workingRef.current?.() : undefined;
			// `current.model` is the effective thread choice: seeded from the
			// durable thread on open/hydrate, or the header's latest pick. Send
			// it on every ask (including retry) so the server resolves it
			// instead of the Settings default; Auto means no model on the wire.
			const effectiveModel = current.model;
			const identity = existing ? { threadId: current.threadId }
				: current.parentThreadId ? { threadId: current.threadId, parentThreadId: current.parentThreadId } : { anchor: {
					messageId: current.segmentId, partId: `${current.segmentId}-t0`, blockIndex: 0, blockText: "This teaching segment and its question.",
				} };
			const response = await fetch(`/api/chats/${chatId}/side-chats`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ ...identity, text, quotes: passage ? [passage.text] : [], ...(quote ? { quoteCitations: [quote] } : {}),
					...(images?.length ? { images: images.map(image => ({ ...image })) } : {}), requestId, ...(retry ? { retry: true, threadId: current.threadId } : {}),
					...(working ? { working } : {}), ...(effectiveModel ? { model: effectiveModel } : {}) }),
			});
			if (!response.ok) { await consume(response, current.threadId, token); return false; }
			dispatch({ type: "accepted", threadId: current.threadId });
			void consume(response, current.threadId, token).catch((error) => {
				if (!controller.signal.aborted && connections.current.get(current.threadId)?.token === token) {
					dispatch({ type: "error", threadId: current.threadId, error: String(error.message ?? error) }); void refresh();
				}
			});
			return true;
		} catch (error) {
			if (!controller.signal.aborted && connections.current.get(current.threadId)?.token === token) {
				dispatch({ type: "error", threadId: current.threadId, error: String((error as Error).message ?? error), question: text });
			}
			return false;
		}
	}, [chatId, consume, detach, refresh]);
	const stop = useCallback((threadId?: string) => {
		const id = typeof threadId === "string" ? threadId : managerRef.current.focusedThreadId;
		if (id) void fetch(`/api/chats/${chatId}/side-chats/${id}/stop`, { method: "POST" }).catch(() => {});
	}, [chatId]);
	const setModel = useCallback((model?: ChatSettings["model"], threadId?: string) => {
		const id = threadId ?? managerRef.current.focusedThreadId;
		if (id) dispatch({ type: "model", threadId: id, model });
	}, []);
	return {
		state, manager, threads, windows: manager.windows, frames: manager.frames, collapsed: manager.collapsed, arranged: manager.arranged,
		open, openNested, focus, collapse, uncollapse, close, closeWindow, collapseFocused, setFrame, toggleArrange,
		ask, stop, setModel, draftFor, saveDraft, currentSegmentId: sideSegmentId(messages),
		expand: () => dispatch({ type: "mode", mode: "panel" }),
		float: () => dispatch({ type: "mode", mode: "popover" }),
		hasHistory: (sourceMessageId: string) => {
			const segmentId = sideSegmentId(messages, sourceMessageId);
			return threads.some((thread) => thread.anchor.messageId === segmentId && thread.messages.length > 0);
		},
	};
}
