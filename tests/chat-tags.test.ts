/**
 * T18 — chat topic/file tags. Pins the pure collectors/filter, the store's
 * saveTags discipline (silence on identical, no updatedAt/version churn), the
 * injected-worker `tagAfterTurn` integration (success/failure/skip), and the
 * sidebar's static chip bar. Runs under an isolated LH_DATA_DIR set BEFORE
 * any config-loading import (the birth-stamp discipline).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { after, before, describe, it } from "node:test";

// The classic-JSX shim other sidebar render tests use (harmless with automatic runtime).
(globalThis as Record<string, unknown>).React = React;

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-tags-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

let collectFileTags: typeof import("../src/server/chat-tags.ts").collectFileTags;
let topicsDue: typeof import("../src/server/chat-tags.ts").topicsDue;
let applyTagFilter: typeof import("../src/server/chat-tags.ts").applyTagFilter;
let tagAfterTurn: typeof import("../src/server/chat-tags.ts").tagAfterTurn;
let chatStore: typeof import("../src/store/chats.ts").chatStore;
let subscribe: typeof import("../src/core/events.ts").subscribe;
let emptyLibrary: typeof import("../src/core/study/model.ts").emptyLibrary;
let TagFilterBar: typeof import("../components/sidebar.tsx").TagFilterBar;

before(async () => {
	({ collectFileTags, topicsDue, applyTagFilter, tagAfterTurn } = await import("../src/server/chat-tags.ts"));
	({ chatStore } = await import("../src/store/chats.ts"));
	({ subscribe } = await import("../src/core/events.ts"));
	({ emptyLibrary } = await import("../src/core/study/model.ts"));
	({ TagFilterBar } = await import("../components/sidebar.tsx"));
});

after(() => {
	try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
});

// ── message fixtures ─────────────────────────────────────────────────────────
let seq = 0;
const nextId = () => `m${++seq}`;
function userMessage(text: string): any {
	return { id: nextId(), role: "user", content: text, timestamp: 1 };
}
function assistantMessage(content: unknown[]): any {
	return { id: nextId(), role: "assistant", content, timestamp: 2 };
}
function toolCall(name: string, args: unknown): any {
	return { type: "toolCall", id: nextId(), name, arguments: args };
}
function toolResult(details: unknown): any {
	return { id: nextId(), role: "toolResult", toolCallId: "tc-x", content: "boom", isError: true, details, timestamp: 3 };
}
const library = () => ({
	...emptyLibrary(),
	materials: [{ id: "mat-1", fileName: "Epsilon.pdf", sha256: "a", pageCount: 1, bytes: 1, scope: { subjectId: "s" }, addedAt: "2026-01-01T00:00:00.000Z" }],
}) as any;

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
	const start = Date.now();
	while (!cond()) {
		if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for tagAfterTurn");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

// ── pure collectors ──────────────────────────────────────────────────────────
describe("collectFileTags", () => {
	it("collects backticked paths, read/show_image paths and study_material ids/names; dedupes, sorts and caps", () => {
		const record = { messages: [
			userMessage("See `/docs/Alpha.PDF` and `C:\\notes\\beta.md` here"),
			assistantMessage([
				toolCall("read", { path: "/docs/Gamma.txt" }),
				toolCall("show_image", { path: "C:\\pics\\Delta.png" }),
				toolCall("study_material", { material: "mat-1" }),
				toolCall("study_material", { material: "raw/Zeta.md" }),
				toolCall("grep", { path: "/secret/Hidden.md" }), // not one of the three tools
			]),
			toolResult({ path: "/secret/Ignored.md", material: "Ignored.pdf" }), // errors/details ignored
			userMessage("Again `/docs/alpha.pdf`"), // case-insensitive duplicate
		] };
		assert.deepEqual(collectFileTags(record as any, library()), [
			"Alpha.PDF", "beta.md", "Delta.png", "Epsilon.pdf", "Gamma.txt", "Zeta.md",
		]);
	});

	it("caps at 20 after sorting", () => {
		const messages = Array.from({ length: 25 }, (_, i) => userMessage(`read \`/tmp/f${String(i).padStart(2, "0")}.md\` now`));
		const tags = collectFileTags({ messages } as any, library());
		assert.equal(tags.length, 20);
		assert.equal(tags[0], "f00.md");
		assert.equal(tags[19], "f19.md");
	});
});

// ── rolling 24h ──────────────────────────────────────────────────────────────
describe("topicsDue", () => {
	it("is due when absent/invalid and exactly at the 24h boundary; not due just before", () => {
		const now = Date.parse("2026-11-21T00:00:00.000Z");
		assert.equal(topicsDue(undefined, now), true);
		assert.equal(topicsDue("not-a-date", now), true);
		assert.equal(topicsDue("", now), true);
		assert.equal(topicsDue(new Date(now - 86_400_000 + 1).toISOString(), now), false);
		assert.equal(topicsDue(new Date(now - 86_400_000).toISOString(), now), true);
		assert.equal(topicsDue(new Date(now - 1000).toISOString(), now), false);
	});
});

// ── pure filter ──────────────────────────────────────────────────────────────
describe("applyTagFilter", () => {
	const item = (id: string, tags?: any): any => ({
		id, title: id, kind: "teach", createdAt: "x", updatedAt: "x", messageCount: 0,
		phase: "probe", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
		...(tags ? { tags } : {}),
	});
	const chats = [
		item("a", { topics: ["alpha", "beta"], files: ["one.pdf"] }),
		item("b", { topics: ["beta"], files: ["two.pdf"] }),
		item("c", { topics: ["gamma"], files: ["ONE.PDF"] }),
		item("d"),
	];
	const ids = (list: any[]) => list.map((c) => c.id);

	it("OR within topics, OR within files, AND across kinds, empty = all, case-insensitive", () => {
		assert.deepEqual(ids(applyTagFilter(chats as any, { topics: ["ALPHA", "gamma"], files: [] })), ["a", "c"]);
		assert.deepEqual(ids(applyTagFilter(chats as any, { topics: [], files: ["one.pdf"] })), ["a", "c"]);
		assert.deepEqual(ids(applyTagFilter(chats as any, { topics: ["beta"], files: ["two.pdf"] })), ["b"]);
		assert.deepEqual(ids(applyTagFilter(chats as any, { topics: [], files: [] })), ["a", "b", "c", "d"]);
		assert.deepEqual(ids(applyTagFilter(chats as any, { topics: ["alpha"], files: [] })), ["a"]);
	});
});

// ── store discipline ─────────────────────────────────────────────────────────
describe("chatStore.saveTags", () => {
	it("announces once on change, is silent when identical, and preserves updatedAt/version", () => {
		const chat = chatStore.createChat("Tags store fixture");
		const before = chatStore.getChat(chat.id)!;
		assert.equal(before.tags, undefined, "old/untagged records are valid");
		let announces = 0;
		const off = subscribe((e) => { if (e.type === "chats-changed") announces++; });

		chatStore.saveTags(chat.id, { topics: ["x"], files: ["y.pdf"] });
		assert.equal(announces, 1, "a real change announces exactly once");
		const after = chatStore.getChat(chat.id)!;
		assert.deepEqual(after.tags, { topics: ["x"], files: ["y.pdf"] });
		assert.equal(after.updatedAt, before.updatedAt, "not conversation activity");
		assert.equal(after.version, before.version, "no schema bump");

		chatStore.saveTags(chat.id, { topics: ["x"], files: ["y.pdf"] });
		chatStore.saveTags(chat.id, { topics: ["x"], files: ["y.pdf"], topicsAt: "" });
		assert.equal(announces, 1, "byte-identical writes (incl. empty topicsAt) do nothing");

		off();
		chatStore.deleteChat(chat.id);
	});
});

// ── injected-worker integration ──────────────────────────────────────────────
describe("tagAfterTurn", () => {
	const nowMs = Date.parse("2026-11-21T12:00:00.000Z");

	it("writes sanitized topics + free files and stamps topicsAt only on success", async () => {
		const chat = chatStore.createChat("Tag integration", "practice"); // practice included
		chatStore.saveMessages(chat.id, [
			userMessage("Look at `/tmp/Lecture.pdf` please"),
			assistantMessage([{ type: "text", text: "Sure, here is the answer." }, toolCall("read", { path: "/tmp/Notes.md" })]),
		]);
		let calls = 0;
		let seen: any;
		const fake = async (input: any, env: any) => {
			calls++;
			seen = input;
			assert.ok(env.engine, "the free-helper engine is passed to the worker");
			return { topics: ["alpha", "ALPHA", "beta", "   "] };
		};
		tagAfterTurn(chat.id, {
			tagChat: fake as any, engineFor: () => ({} as any), now: () => nowMs, library: () => library(),
		});
		await waitFor(() => !!chatStore.getChat(chat.id)?.tags?.topicsAt);
		const tagged = chatStore.getChat(chat.id)!;
		assert.equal(calls, 1);
		assert.deepEqual(tagged.tags!.topics, ["alpha", "beta"], "sanitized + deduped");
		assert.deepEqual(tagged.tags!.files, ["Lecture.pdf", "Notes.md"]);
		assert.equal(tagged.tags!.topicsAt, new Date(nowMs).toISOString());
		assert.equal(seen.title, "Tag integration");
		assert.match(seen.recent, /^Learner: Look at `\/tmp\/Lecture\.pdf` please$/m, "the capped new-only segment carries the Learner line");
		assert.match(seen.recent, /^Tutor: Sure, here is the answer\.$/m, "and the Tutor line");
		assert.equal(seen.opening, undefined, "the old opening/reply input is gone");
		assert.equal(seen.reply, undefined);
		assert.deepEqual(seen.files, ["Lecture.pdf", "Notes.md"]);
		assert.deepEqual(seen.topics, []);
		assert.equal(seen.place, "no subject");

		// Still inside the six-turn window: a second settle must not call the worker.
		tagAfterTurn(chat.id, {
			tagChat: (async () => { calls++; return { topics: ["should-not-land"] }; }) as any,
			engineFor: () => ({} as any), now: () => nowMs + 1000, library: () => library(),
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(calls, 1, "at most once per six-turn window");
		assert.deepEqual(chatStore.getChat(chat.id)!.tags!.topics, ["alpha", "beta"]);
		chatStore.deleteChat(chat.id);
	});

	it("a failed worker keeps prior topics and leaves topicsAt unset", async () => {
		const chat = chatStore.createChat("Tag failure");
		chatStore.saveMessages(chat.id, [userMessage("`/tmp/A.pdf`"), assistantMessage([{ type: "text", text: "ok" }])]);
		let calls = 0;
		tagAfterTurn(chat.id, {
			tagChat: (async () => { calls++; throw new Error("worker down"); }) as any,
			engineFor: () => ({} as any), now: () => nowMs, library: () => library(),
		});
		await waitFor(() => chatStore.getChat(chat.id)?.tags?.files?.length === 1);
		const tagged = chatStore.getChat(chat.id)!;
		assert.equal(calls, 1);
		assert.deepEqual(tagged.tags!.topics, [], "prior topics kept");
		assert.equal(tagged.tags!.topicsAt, undefined, "a failed call never stamps");
		assert.deepEqual(tagged.tags!.files, ["A.pdf"], "free files still saved");
		chatStore.deleteChat(chat.id);
	});

	it("no engine skips the worker silently and still saves files", async () => {
		const chat = chatStore.createChat("Tag skip");
		chatStore.saveMessages(chat.id, [userMessage("`/tmp/B.pdf`"), assistantMessage([{ type: "text", text: "ok" }])]);
		let calls = 0;
		tagAfterTurn(chat.id, {
			tagChat: (async () => { calls++; return { topics: ["x"] }; }) as any,
			engineFor: () => undefined, now: () => nowMs, library: () => library(),
		});
		await waitFor(() => chatStore.getChat(chat.id)?.tags?.files?.length === 1);
		assert.equal(calls, 0);
		const tagged = chatStore.getChat(chat.id)!;
		assert.equal(tagged.tags!.topicsAt, undefined);
		assert.deepEqual(tagged.tags!.files, ["B.pdf"]);
		chatStore.deleteChat(chat.id);
	});
});

// ── static chip bar ──────────────────────────────────────────────────────────
describe("TagFilterBar", () => {
	const item = (id: string, tags?: any): any => ({
		id, title: id, kind: "teach", createdAt: "x", updatedAt: "x", messageCount: 0,
		phase: "probe", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
		...(tags ? { tags } : {}),
	});

	it("renders file chips only — no TOPICS label, topic chips or separator; selected style and Clear still render", () => {
		const html = renderToStaticMarkup(React.createElement(TagFilterBar, {
			chats: [
				item("a", { topics: ["alpha", "beta"], files: ["one.pdf"] }),
				item("b", { topics: ["beta"], files: ["dir/Two.PDF"] }),
			],
			filter: { topics: ["beta"], files: ["one.pdf"] },
			onToggle: () => {},
			onClear: () => {},
		}) as any);
		assert.match(html, /data-testid="tag-chip"/);
		assert.doesNotMatch(html, /data-kind="topic"/);
		assert.match(html, /data-kind="file"/);
		assert.match(html, /aria-pressed="true"/);
		assert.match(html, /aria-pressed="false"/);
		assert.doesNotMatch(html, /title="topic: beta"/);
		assert.doesNotMatch(html, /#beta/);
		assert.match(html, /title="file: dir\/Two.PDF"/);
		assert.match(html, />Two.PDF</, "file chips show the basename");
		assert.match(html, /border-border\/60/);
		assert.match(html, /bg-background/);
		assert.match(html, /bg-accent/);
		assert.match(html, /ring-border-strong/);
		assert.match(html, /text-accent-foreground/);
		assert.match(html, /text-faint/);
		assert.doesNotMatch(html, />TOPICS</);
		assert.match(html, />FILES</);
		assert.doesNotMatch(html, /bg-border/, "no separator that existed only for topics");
		assert.match(html, /data-testid="tag-filter-clear"/);
		assert.ok(!html.includes("style="), "theme tokens only, no inline colours");
	});

	it("a topic-only filter from an old session shows no topic UI but can still be cleared", () => {
		const html = renderToStaticMarkup(React.createElement(TagFilterBar, {
			chats: [item("a", { topics: ["alpha"] })],
			filter: { topics: ["alpha"], files: [] },
			onToggle: () => {},
			onClear: () => {},
		}) as any);
		assert.doesNotMatch(html, /data-kind="topic"/);
		assert.doesNotMatch(html, /TOPICS/);
		assert.match(html, /data-testid="tag-filter-clear"/);
	});

	it("renders nothing when no loaded chat has tags", () => {
		assert.equal(renderToStaticMarkup(React.createElement(TagFilterBar, {
			chats: [item("a")], filter: { topics: [], files: [] }, onToggle: () => {}, onClear: () => {},
		}) as any), "");
	});
});
