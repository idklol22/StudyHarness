import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { registerHooks } from "node:module";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StudySpaceProvider } from "../components/study-space/tile-registry.tsx";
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

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = undefined;
	host?.remove();
	globalThis.fetch = originalFetch;
	setChatTileEngineForTests(undefined);
	recorded = [];
});

function FakeChat(props: ChatEngineProps) {
	recorded.push(props);
	return React.createElement("div", { "data-testid": "fake-chat" }, props.title);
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
		root!.render(
			React.createElement(
				StudySpaceProvider,
				{
					value: api,
					children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }),
				},
			),
		);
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
		root!.render(
			React.createElement(
				StudySpaceProvider,
				{ value: api, children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }) },
			),
		);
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
		root!.render(
			React.createElement(
				StudySpaceProvider,
				{ value: api, children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }) },
			),
		);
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
	const body = JSON.parse(bodies[0]!) as { chatId: string; input: Record<string, unknown>; viewContext?: string };
	assert.equal(body.chatId, "shared");
	assert.equal(body.input.type, "text");
	assert.equal(body.input.text, "hello from the composer");
	assert.equal("viewContext" in body.input, false, "viewContext is a top-level POST field, never part of ChatInput");
	assert.equal(body.viewContext, buildContextHeader(apiWithContext().visibleContext()));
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
				r.render(React.createElement(StudySpaceProvider, {
					value: api,
					children: React.createElement(ChatTile, { tile, focused: true, setState: () => {}, openTile: () => {} }),
				}));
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
