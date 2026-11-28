import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { registerHooks } from "node:module";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StudySpaceProvider } from "../components/study-space/tile-registry.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import type { StudySpaceApi } from "../src/core";
import { buildContextHeader } from "../src/core";
import { inputAppends } from "../src/core/input-events.ts";
import { SessionModel } from "../components/session-core.ts";
import { useChatSession } from "../components/session.ts";
import type { LhMessage } from "../src/core";

// CSS modules are a build-time concept; tsx needs a loader shim so the chat
// tile (which imports study-space.module.css for the context chip) loads.
registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const chatTile = await import("../components/study-space/tiles/chat-tile.tsx");
const { ChatTile, setChatTileEngineForTests } = chatTile;
type ChatEngineProps = import("../components/study-space/tiles/chat-tile.tsx").ChatEngineProps;

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: ReturnType<typeof document.createElement>;
let recorded: ChatEngineProps[] = [];

/** A controllable in-process notification channel for the chip's `chats-changed` subscription. */
type SourceCallback = (data: string) => void;
const activeSources: Array<{ handlers: Map<string, SourceCallback[]>; close(): void }> = [];
function connectFake(): NotifySource {
	const handlers = new Map<string, SourceCallback[]>();
	const source = {
		handlers,
		close() { const index = activeSources.indexOf(source); if (index >= 0) activeSources.splice(index, 1); },
		onOpen(_cb: () => void) {},
		onEvent(name: string, cb: SourceCallback) {
			const list = handlers.get(name) ?? [];
			list.push(cb);
			handlers.set(name, list);
		},
	};
	activeSources.push(source);
	return source;
}
function fire(name: string, payload: unknown): void {
	for (const source of [...activeSources]) {
		for (const cb of source.handlers.get(name) ?? []) cb(JSON.stringify(payload));
	}
}
function withEvents(children: React.ReactNode) {
	return React.createElement(ServerEventsProvider, { connect: connectFake, children });
}

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = undefined;
	host?.remove();
	activeSources.length = 0;
	globalThis.fetch = originalFetch;
	setChatTileEngineForTests(undefined);
	recorded = [];
});

function FakeChat(props: ChatEngineProps) {
	recorded.push(props);
	return React.createElement("div", { "data-testid": "fake-chat" }, props.title);
}

/** Records props AND renders the real header, so the subject chip is in the DOM. */
function HeaderChat(props: ChatEngineProps) {
	recorded.push(props);
	return React.createElement("div", null, props.topBarExtra);
}

/** A tiny real-session driver: the SAME useChatSession → SessionModel path the
 *  engine uses, with a button instead of the heavy composer. This is what makes
 *  the POST-body assertion end-to-end from a mounted ChatTile. */
function SendingChat(props: ChatEngineProps) {
	recorded.push(props);
	const { send } = useChatSession({
		chatId: props.chatId!,
		initialMessages: props.initialMessages,
		viewContext: props.viewContext,
		viewSubjects: props.viewSubjects,
	});
	return React.createElement(
		"button",
		{
			type: "button",
			"data-testid": "send",
			onClick: () => { void send({ type: "text", text: "hello from the composer" }); },
		},
		"send",
	);
}

const emptyMessages: LhMessage[] = [{
	id: "seed", role: "user", timestamp: 1,
	content: [{ type: "text", text: "Existing question" }],
}];

function apiWithContext(): StudySpaceApi {
	return {
		tiles: [
			{ id: "chat_1", kind: "chat", subjectId: "physics", chatId: "1", title: "Chat: notes" },
			{ id: "pdf_1", kind: "pdf", subjectId: "physics", fileId: "vm-smalltables", title: "vm-smalltables", state: { page: 5.8 } },
		],
		openTile: () => {},
		closeTile: () => {},
		focusTile: () => {},
		visibleContext: () => [
			{ kind: "chat", title: "Chat: notes" },
			{ kind: "pdf", fileId: "vm-smalltables", title: "vm-smalltables", page: 5 },
		],
	};
}

async function mount(tileChatId: string, fetchImpl: typeof fetch) {
	globalThis.fetch = fetchImpl;
	host = document.createElement("div");
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	root = createRoot(host);
	const tile = { id: `chat_${tileChatId}`, kind: "chat" as const, subjectId: "physics", chatId: tileChatId, title: "New chat" };
	const api = apiWithContext();
	await act(async () => {
		root!.render(withEvents(
			React.createElement(
				StudySpaceProvider,
				{
					value: api,
					children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }),
				},
			),
		));
	});
}

test("ChatTile loads the record and feeds the visible-context header to Chat", async () => {
	setChatTileEngineForTests(FakeChat);
	await mount("c1", (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/chats/c1") return Response.json({
			id: "c1", title: "Saved chat", messages: emptyMessages,
			placement: { subjectId: "physics", topicIds: [], startMode: "scratch" },
		});
		if (url === "/api/chat") return Response.json({ ok: true });
		throw new Error(`Unexpected fetch: ${url}`);
	}) as typeof fetch);

	assert.ok(host!.querySelector('[data-testid="tile-chat"]'));
	assert.equal(host!.querySelector('[data-testid="fake-chat"]')?.textContent, "Saved chat");
	assert.equal(recorded.length, 1);
	assert.deepEqual(recorded[0]!.initialMessages, emptyMessages);
	assert.equal(recorded[0]!.chatId, "c1");
	assert.equal(recorded[0]!.tiled?.focused, true);
	assert.equal(recorded[0]!.idPrefix, "tile-chat_c1-");
	assert.equal(recorded[0]!.kind, "teach");
	assert.deepEqual(recorded[0]!.placement, { subjectId: "physics", topicIds: [], startMode: "scratch" });
	assert.ok(recorded[0]!.topBarExtra);
	assert.equal(
		recorded[0]!.viewContext,
		buildContextHeader(apiWithContext().visibleContext()),
		"the engine receives the compact header derived from useStudySpace().visibleContext()",
	);
});

test("ChatTile exposes Follow up in the loaded chat header and calls studySpace.followUp", async () => {
	const calls: Array<[string, string]> = [];
	setChatTileEngineForTests((props) => React.createElement("div", null, props.topBarExtra));
	globalThis.fetch = chatFetch([], "f1");
	host = document.createElement("div");
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	root = createRoot(host);
	const tile = { id: "chat_f1", kind: "chat" as const, subjectId: "physics", chatId: "f1", title: "Parent chat" };
	const api: StudySpaceApi = {
		...apiWithContext(),
		tiles: [tile],
		followUp: (id, selection) => { calls.push([id, selection]); },
	};
	await act(async () => {
		root!.render(withEvents(
			React.createElement(
				StudySpaceProvider,
				{ value: api, children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }) },
			),
		));
	});
	const button = host!.querySelector<HTMLElement>('[data-testid="chat-tile-follow-up"]');
	assert.ok(button, "the follow-up action is rendered in the real chat header");
	await act(async () => { button!.click(); });
	assert.equal(calls.length, 1);
	assert.equal(calls[0]![0], "chat_f1");
	assert.equal(typeof calls[0]![1], "string", "the current selection is passed through");
});

test("ChatTile keeps the Follow up entry point while the chat record fails to load", async () => {
	const calls: string[] = [];
	setChatTileEngineForTests(FakeChat);
	globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
		if (String(input) === "/api/chats/missing") return new Response("not found", { status: 404 });
		throw new Error(`Unexpected fetch: ${String(input)}`);
	}) as typeof fetch;
	host = document.createElement("div");
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	root = createRoot(host);
	const tile = { id: "chat_missing", kind: "chat" as const, subjectId: "physics", chatId: "missing", title: "Parent chat" };
	const api: StudySpaceApi = { ...apiWithContext(), tiles: [tile], followUp: (id) => { calls.push(id); } };
	await act(async () => {
		root!.render(withEvents(
			React.createElement(
				StudySpaceProvider,
				{ value: api, children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }) },
			),
		));
	});
	assert.ok(host!.textContent?.includes("Couldn't load chat"));
	const button = host!.querySelector<HTMLElement>('[data-testid="chat-tile-follow-up"]');
	assert.ok(button, "follow-up stays reachable in the failed/loading branch");
	await act(async () => { button!.click(); });
	assert.deepEqual(calls, ["chat_missing"]);
});

test("ChatTile shows a muted error card with Retry for a stale chat id", async () => {
	setChatTileEngineForTests(FakeChat);
	await mount("missing", (async (input: Parameters<typeof fetch>[0]) => {
		if (String(input) === "/api/chats/missing") return new Response("not found", { status: 404 });
		throw new Error(`Unexpected fetch: ${String(input)}`);
	}) as typeof fetch);
	assert.ok(host!.textContent?.includes("Couldn't load chat"));
	const retry = host!.querySelector("button");
	assert.ok(retry);
	assert.equal(recorded.length, 0);
});

test("SessionModel sends viewContext in the POST body without persisting it", async () => {
	const bodies: string[] = [];
	const model = new SessionModel({
		chatId: "shared",
		initialMessages: emptyMessages,
		viewContext: "- vm-smalltables p. 5",
		fetch: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			bodies.push(String(init?.body ?? ""));
			return Response.json({ ok: true });
		}) as typeof fetch,
	});
	await model.postInputEvent({ type: "text", text: "hello" });
	assert.equal(bodies.length, 1);
	const body = JSON.parse(bodies[0]!) as { chatId: string; input: { type: string; text: string }; viewContext?: string };
	assert.equal(body.chatId, "shared");
	assert.equal(body.input.type, "text");
	assert.equal(body.input.text, "hello");
	assert.equal(body.viewContext, "- vm-smalltables p. 5");
	assert.equal("viewContext" in body.input, false, "viewContext is NOT part of ChatInput");
});

test("inputAppends ignores a stray viewContext field", () => {
	const appends = inputAppends(
		{ kind: "teach", messages: emptyMessages },
		{ type: "text", text: "hello", viewContext: "- vm-smalltables p. 5" } as never,
	);
	assert.equal(appends.length, 1);
	assert.equal(appends[0]!.role, "user");
	assert.equal((appends[0] as { content: string }).content, "hello", "the text is appended exactly once");
});

/** Fetch stub: serves the saved record, captures /api/chat POST bodies, and
 *  keeps the post-ack reattach quiet (read + empty stream). */
function chatFetch(bodies: string[], chatId = "shared"): typeof fetch {
	return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = String(input);
		if (/^\/api\/chats\/[^/]+$/.test(url)) return Response.json({
			id: chatId, title: "Saved chat", messages: emptyMessages,
			placement: { subjectId: "physics", topicIds: [], startMode: "scratch" },
		});
		if (url === "/api/chat") {
			bodies.push(String(init?.body ?? ""));
			return Response.json({ ok: true });
		}
		if (url.endsWith("/stream")) return new Response("", { status: 200 });
		throw new Error(`Unexpected fetch: ${url}`);
	}) as typeof fetch;
}

test("a mounted ChatTile's header flows through useChatSession into the POST body", async () => {
	const bodies: string[] = [];
	setChatTileEngineForTests(SendingChat);
	await mount("shared", chatFetch(bodies, "shared"));
	const button = host!.querySelector<HTMLElement>('[data-testid="send"]');
	assert.ok(button, "the mocked engine drives the real useChatSession hook");
	await act(async () => { button!.click(); });
	assert.equal(bodies.length, 1, "sending through the composer POSTs one input event");
	const body = JSON.parse(bodies[0]!) as { chatId: string; input: Record<string, unknown>; viewContext?: string; viewSubjects?: string[] };
	assert.equal(body.chatId, "shared");
	assert.equal(body.input.type, "text");
	assert.equal(body.input.text, "hello from the composer");
	assert.equal("viewContext" in body.input, false, "viewContext is a top-level POST field, never part of ChatInput");
	assert.equal("viewSubjects" in body.input, false, "viewSubjects is a top-level POST field, never part of ChatInput");
	assert.equal(body.viewContext, buildContextHeader(apiWithContext().visibleContext()));
	assert.deepEqual(body.viewSubjects, ["physics"], "only the non-chat tile's subject is sent");
});

test("two tiles sharing one chat id send different headers for their own open files", async () => {
	const bodies: string[] = [];
	setChatTileEngineForTests(SendingChat);
	globalThis.fetch = chatFetch(bodies, "shared");
	const { createRoot } = await import("react-dom/client");
	const hosts: Array<ReturnType<typeof document.createElement>> = [];
	const roots: Root[] = [];
	const contexts = [
		[{ kind: "pdf" as const, fileId: "vm-smalltables", title: "vm-smalltables", page: 5 }],
		[{ kind: "pdf" as const, fileId: " Lecture 3 ", title: "Lecture 3", page: 2 }],
	];
	try {
		for (const visible of contexts) {
			const hostEl = document.createElement("div");
			document.body.append(hostEl);
			hosts.push(hostEl);
			const api: StudySpaceApi = {
				tiles: [], openTile: () => {}, closeTile: () => {}, focusTile: () => {}, visibleContext: () => visible,
			};
			const tile = { id: "chat_shared", kind: "chat" as const, subjectId: "physics", chatId: "shared", title: "New chat" };
			const r = createRoot(hostEl);
			roots.push(r);
			await act(async () => {
				r.render(withEvents(React.createElement(StudySpaceProvider, {
					value: api,
					children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }),
				})));
			});
		}
		for (const hostEl of hosts) {
			const button = hostEl.querySelector<HTMLElement>('[data-testid="send"]');
			assert.ok(button);
			await act(async () => { button!.click(); });
		}
	} finally {
		for (const r of roots) await act(async () => r.unmount());
		for (const hostEl of hosts) hostEl.remove();
	}
	assert.equal(bodies.length, 2, "each tile sent its own turn");
	const headers = bodies.map((raw) => (JSON.parse(raw) as { viewContext?: string }).viewContext);
	assert.deepEqual(headers, contexts.map((entries) => buildContextHeader(entries)));
	assert.notEqual(headers[0], headers[1], "the same chat id carries different headers per tile");
});

// ── 01-T146 — the subject scope chip ─────────────────────────────────────────

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const chipSubjects = [
	{ id: "physics", name: "Physics", createdAt: "2026-01-01T00:00:00Z", context: "" },
	{ id: "chemistry", name: "Chemistry", createdAt: "2026-01-01T00:00:00Z", context: "" },
];

type Placement = { subjectId: string; topicIds: string[]; startMode: "scratch" };

/** Serves the library + chat record, records placement PUTs and lets a test
 *  mutate the server-side placement before firing `chats-changed`. */
function chipFetch(state: { placement?: Placement }, puts: unknown[]): typeof fetch {
	return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/study/library") return Response.json({ library: { version: 1, subjects: chipSubjects, topics: [], materials: [] } });
		if (url === "/api/chats/scope") return Response.json({
			id: "scope", title: "Saved chat", messages: emptyMessages,
			...(state.placement ? { placement: state.placement } : {}),
		});
		if (url === "/api/chats/scope/placement" && init?.method === "PUT") {
			const body = JSON.parse(String(init.body ?? "{}")) as { placement: Placement | null };
			puts.push(body);
			if (body.placement) state.placement = body.placement;
			else delete state.placement;
			return Response.json({ id: "scope", placement: body.placement });
		}
		if (url === "/api/chat") return Response.json({ ok: true });
		if (url.endsWith("/stream")) return new Response("", { status: 200 });
		throw new Error(`Unexpected fetch: ${url}`);
	}) as typeof fetch;
}

async function mountChip(fetchImpl: typeof fetch): Promise<void> {
	globalThis.fetch = fetchImpl;
	host = document.createElement("div");
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	root = createRoot(host);
	const tile = { id: "chat_scope", kind: "chat" as const, subjectId: "physics", chatId: "scope", title: "New chat" };
	await act(async () => {
		root!.render(withEvents(React.createElement(StudySpaceProvider, {
			value: { ...apiWithContext(), tiles: [tile] },
			children: React.createElement("div", { "data-tile-id": "chat_scope" },
				React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} })),
		})));
	});
	await act(async () => { await flush(); });
}

const chipButton = (): HTMLElement | null => host!.querySelector<HTMLElement>('[aria-label^="Study subject:"]');
const scopeDialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[aria-label="Study subject"]');

test("the chip shows the placement subject, lists subjects, and PUTs select/clear bodies", async () => {
	const state: { placement?: Placement } = { placement: { subjectId: "physics", topicIds: [], startMode: "scratch" } };
	const puts: unknown[] = [];
	setChatTileEngineForTests(HeaderChat);
	await mountChip(chipFetch(state, puts));

	assert.equal(chipButton()?.getAttribute("aria-label"), "Study subject: Physics. Click to change.");
	assert.ok(chipButton()?.textContent?.includes("Physics"));

	await act(async () => { chipButton()!.click(); });
	const dialog = scopeDialog();
	assert.ok(dialog, "clicking the chip opens the subject popover");
	assert.ok(dialog!.textContent?.includes("All subjects (clear)"));
	assert.ok(dialog!.textContent?.includes("Physics"));
	assert.ok(dialog!.textContent?.includes("Chemistry"));

	const chemistry = [...dialog!.querySelectorAll("button")].find((button) => button.textContent === "Chemistry")!;
	await act(async () => { chemistry.click(); });
	assert.deepEqual(puts[0], { placement: { subjectId: "chemistry", topicIds: [], startMode: "scratch" } });
	assert.equal(chipButton()?.getAttribute("aria-label"), "Study subject: Chemistry. Click to change.");

	await act(async () => { chipButton()!.click(); });
	const clear = [...scopeDialog()!.querySelectorAll("button")].find((button) => button.textContent === "All subjects (clear)")!;
	await act(async () => { clear.click(); });
	assert.deepEqual(puts[1], { placement: null });
	assert.equal(chipButton()?.getAttribute("aria-label"), "Study subject: All subjects. Click to change.");
});

test("chats-changed updates the chip without a remount or a second engine capture", async () => {
	setChatTileEngineForTests(HeaderChat);
	const state: { placement?: Placement } = { placement: { subjectId: "physics", topicIds: [], startMode: "scratch" } };
	await mountChip(chipFetch(state, []));
	const captures = recorded.length;
	assert.equal(captures, 1);

	state.placement = { subjectId: "chemistry", topicIds: [], startMode: "scratch" };
	await act(async () => { fire("chats-changed", {}); await flush(); });

	assert.equal(recorded.length, captures, "the engine is not remounted or re-captured by a server event");
	assert.equal(chipButton()?.getAttribute("aria-label"), "Study subject: Chemistry. Click to change.");
	assert.equal(chipButton()?.getAttribute("title"), "Switched to Chemistry from your question");
	assert.ok(chipButton()?.textContent?.includes("→ Chemistry"), "the transient switch suffix is shown");
});

test("the subject popover closes on Escape", async () => {
	setChatTileEngineForTests(HeaderChat);
	const state: { placement?: Placement } = { placement: { subjectId: "physics", topicIds: [], startMode: "scratch" } };
	await mountChip(chipFetch(state, []));
	await act(async () => { chipButton()!.click(); });
	assert.ok(scopeDialog());

	const escape = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
	await act(async () => { window.dispatchEvent(escape as unknown as KeyboardEvent); });
	assert.equal(scopeDialog(), null, "Escape closes the popover");
});

test("narrow screens measure the tile's left edge and clamp the popover", async () => {
	setChatTileEngineForTests(HeaderChat);
	const state: { placement?: Placement } = { placement: { subjectId: "physics", topicIds: [], startMode: "scratch" } };
	await mountChip(chipFetch(state, []));

	const originalMatchMedia = window.matchMedia;
	const originalWidth = (window as unknown as { innerWidth?: number }).innerWidth;
	const originalHeight = (window as unknown as { innerHeight?: number }).innerHeight;
	try {
		Object.assign(window, { innerWidth: 400, innerHeight: 800 });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true }) });
		const chip = chipButton()!;
		Object.defineProperty(chip, "getBoundingClientRect", { configurable: true, value: () => ({ left: 700, right: 710, top: 10, bottom: 26, width: 10, height: 16 }) });
		const tile = host!.querySelector<HTMLElement>('[data-tile-id="chat_scope"]')!;
		Object.defineProperty(tile, "getBoundingClientRect", { configurable: true, value: () => ({ left: 40, right: 300, top: 0, bottom: 200, width: 260, height: 200 }) });

		await act(async () => { chip.click(); });
		const dialog = scopeDialog()!;
		// tileLeft + 8 = 48, inside [8, viewport - width - 8] with width 320.
		assert.equal(dialog.style.left, "48px");
		assert.equal(dialog.style.width, "320px");
	} finally {
		Object.assign(window, { innerWidth: originalWidth, innerHeight: originalHeight });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
	}
});
