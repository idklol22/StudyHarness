/**
 * 01-T176 review item 5 — cached-first merges must not flash the previous
 * record under a new key. A fetch started under key A resolves after the
 * chat/notebook/scope/material switch to key B; `fetched ?? cached` lets A's
 * messages/pages/cards/body win B's first paint. Every fetched value now
 * carries its key and is accepted only when it matches the rendered key.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { flushSnapshot, keyedSnapshot, readSnapshot, writeSnapshot } from "../src/lib/snapshot-cache.ts";

const root = new URL("../", import.meta.url);
const source = (relative: string) => readFileSync(new URL(relative, root), "utf8");

// CSS modules are a build-time concept; the chat tile imports one.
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

const { ChatTile, setChatTileEngineForTests } = await import("../components/study-space/tiles/chat-tile.tsx");
type ChatEngineProps = import("../components/study-space/tiles/chat-tile.tsx").ChatEngineProps;
const { StudySpaceProvider } = await import("../components/study-space/tile-registry.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
})) {
	saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
	Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const recorded: Array<{ title?: string; chatId?: string }> = [];
function Engine(props: ChatEngineProps) {
	recorded.push({ title: props.title, chatId: props.chatId });
	return React.createElement("div", { "data-testid": "engine" }, props.title);
}

/** Mount a tile under a controlled engine, then switch chatId in the same slot. */
async function switchChat(from: string, to: string, toSnapshot: Record<string, unknown>) {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
		const url = String(input);
		if (url === `/api/chats/${from}`) return Response.json({
			id: from, title: "Previous chat", messages: [], placement: { subjectId: "s", topicIds: [], startMode: "scratch" },
		});
		// The new key's GET is deliberately still in flight at the switch.
		if (url === `/api/chats/${to}`) return new Promise<Response>(() => {});
		return Response.json({ ok: true });
	}) as typeof fetch;
	setChatTileEngineForTests(Engine);
	const api = { tiles: [], openTile() {}, closeTile() {}, focusTile() {}, visibleContext: () => [] };
	const { createRoot } = await import("react-dom/client");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const tile = (chatId: string) => ({
		id: `tile_${chatId}`, kind: "chat" as const, subjectId: "s", chatId, title: "New chat",
	});
	const render = (chatId: string) => React.createElement(ServerEventsProvider, {
		connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
		children: React.createElement(StudySpaceProvider, {
			value: api as never,
			children: React.createElement(ChatTile, { tile: tile(chatId), focused: true, setState() {}, openTile() {} }),
		}),
	});
	try {
		await act(async () => { root.render(render(from)); });
		assert.equal(recorded.at(-1)?.title, "Previous chat", "the old chat loaded");
		// The static route already cached the NEW key; the GET merely revalidates.
		writeSnapshot(`chat:${to}`, toSnapshot);
		flushSnapshot(`chat:${to}`);
		const before = recorded.length;
		await act(async () => { root.render(render(to)); });
		return recorded.slice(before);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
		setChatTileEngineForTests(undefined);
		recorded.length = 0;
	}
}

describe("cached-first switch (01-T176 review)", () => {
	it("chat tile: the first paint after a switch uses the new chat's snapshot", async () => {
		const frames = await switchChat("old-switch-chat", "new-switch-chat", {
			id: "new-switch-chat", title: "New chat from cache", messages: [],
			placement: { subjectId: "s", topicIds: [], startMode: "scratch" },
		});
		assert.ok(frames.length > 0, "the engine rendered after the switch");
		assert.equal(frames[0]?.title, "New chat from cache", "the previous chat's record never wins");
		assert.ok(frames.every((frame) => frame.title !== "Previous chat"), "no stale frame leaks");
		assert.match(
			source("components/study-space/tiles/chat-tile.tsx"),
			/keyedSnapshot\(fetchedChat, chatKey,/,
			"the tile gates its fetch on the chat key",
		);
	});

	it("notes view: a notebook switch falls back to the new notebook's snapshot", () => {
		const oldKey = "notes:print:subjectId=s1&notebookId=old";
		const newKey = "notes:print:subjectId=s1&notebookId=new";
		const oldFetched = { key: oldKey, value: { id: "old", pages: [{ id: "p-old" }] } };
		writeSnapshot(newKey, { id: "new", pages: [{ id: "p-new" }] });
		flushSnapshot(newKey);
		const switched = keyedSnapshot(oldFetched, newKey, readSnapshot(newKey));
		assert.equal(switched?.id, "new", "the old notebook's pages do not flash");
		assert.equal(keyedSnapshot(oldFetched, oldKey, readSnapshot(oldKey))?.id, "old", "the matching key still wins");
		assert.equal(keyedSnapshot(null, newKey, readSnapshot("notes:print:missing")), null, "a cold switch is honest empty");
		assert.match(source("components/study/notes-view.tsx"), /keyedSnapshot\(fetchedBook, bookKey, cachedBook\)/);
	});

	it("cards panel: a scope switch falls back to the new scope's snapshot", () => {
		const oldFetched = { key: "cards:subjectId=s1", value: { cards: [{ id: "old-card" }], groups: [] } };
		const newKey = "cards:subjectId=s2";
		writeSnapshot(newKey, { cards: [{ id: "new-card" }], groups: [] });
		flushSnapshot(newKey);
		const switched = keyedSnapshot(oldFetched, newKey, readSnapshot(newKey));
		assert.deepEqual(switched?.cards?.map((card) => card.id), ["new-card"], "the old scope's cards do not flash");
		assert.equal(keyedSnapshot(null, "cards:subjectId=s3", null), null, "a cold scope has no pretend cards");
		assert.match(source("components/study/cards-panel.tsx"), /keyedSnapshot\(fetched, cacheKey, cached\)/);
	});

	it("material reader: a note switch falls back to the new note's snapshot", () => {
		const oldFetched = { key: "note:old-note", value: "body of the old note" };
		const newKey = "note:new-note";
		writeSnapshot(newKey, "body of the new note");
		flushSnapshot(newKey);
		assert.equal(keyedSnapshot(oldFetched, newKey, readSnapshot(newKey)), "body of the new note", "the old note body does not flash");
		assert.equal(keyedSnapshot(oldFetched, newKey, null), null, "with no snapshot the new key is honestly empty");
		assert.equal(keyedSnapshot(null, newKey, null) ?? "", "", "an empty note is a real empty page, not a wait");
		assert.match(source("components/study/material-reader.tsx"), /keyedSnapshot\(fetchedNote, noteKey, cachedNote\)/);
		assert.match(source("components/study/material-reader.tsx"), /keyedSnapshot\(editedNote, noteKey, null\)/);
	});
});
