/**
 * T54 — incremental study-topic tagging. Pins the pure due/segment/local-match
 * helpers, the composition root's six-turn gate / compaction trigger / local
 * skip / cumulative merge / failure law, and the worker's submit policy
 * (name snap, one-new-phrase, 60-token output cap, two-turn budget).
 *
 * Same isolated LH_DATA_DIR + injected fake worker/engine seam as the T18
 * suite; the worker-policy tests use an offline faux provider (no live calls).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-tags-incr-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

let tagAfterTurn: typeof import("../src/server/chat-tags.ts").tagAfterTurn;
let newTagTranscript: typeof import("../src/core/chat-tags.ts").newTagTranscript;
let topicTagDue: typeof import("../src/core/chat-tags.ts").topicTagDue;
let localStudyTopicMatches: typeof import("../src/core/chat-tags.ts").localStudyTopicMatches;
let countUserTurns: typeof import("../src/core/chat-tags.ts").countUserTurns;
let tagChat: typeof import("../src/agent/subagents/study-workers.ts").tagChat;
let chatStore: typeof import("../src/store/chats.ts").chatStore;

before(async () => {
	({ tagAfterTurn } = await import("../src/server/chat-tags.ts"));
	({ newTagTranscript, topicTagDue, localStudyTopicMatches, countUserTurns } = await import("../src/core/chat-tags.ts"));
	({ tagChat } = await import("../src/agent/subagents/study-workers.ts"));
	({ chatStore } = await import("../src/store/chats.ts"));
});

after(() => {
	try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
});

// ── fixtures ────────────────────────────────────────────────────────────────
let seq = 0;
const nextId = () => `m${++seq}`;
function userMessage(text: string): any {
	return { id: nextId(), role: "user", content: text, timestamp: 1 };
}
function assistantMessage(text: string): any {
	return { id: nextId(), role: "assistant", content: [{ type: "text", text }], timestamp: 2 };
}
function marker(at: string): any {
	return { id: nextId(), role: "custom", customType: "compaction", content: "a summary", details: { firstKeptMessageId: "first", tokensBefore: 1, at }, timestamp: 3 };
}
function topic(id: string, subjectId: string, name: string): any {
	return { id, subjectId, name, order: 0, createdAt: "x", context: "" };
}
function library(): any {
	return {
		version: 1,
		subjects: [
			{ id: "s1", name: "Algorithms", createdAt: "x", context: "" },
			{ id: "s2", name: "Other", createdAt: "x", context: "" },
		],
		topics: [
			topic("t1", "s1", "Dynamic Programming"),
			topic("t2", "s1", "Graph Traversal"),
			topic("t3", "s1", "Hashing"),
			topic("t4", "s2", "Concurrency"),
		],
		materials: [],
	};
}
const placed = { subjectId: "s1", startMode: "scratch" } as any;

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
	const start = Date.now();
	while (!cond()) {
		if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for tagAfterTurn");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
async function settleTags(chatId: string): Promise<void> {
	await waitFor(() => !!chatStore.getChat(chatId)?.tags);
	await new Promise((resolve) => setTimeout(resolve, 30));
}
const NOW = Date.parse("2026-11-21T12:00:00.000Z");

/** A scripted engine whose one response is the given submit tool call. */
function submitEngine(toolName: string, input: unknown): any {
	const faux = createFauxCore({});
	const step: FauxResponseStep = (context) => {
		void context;
		return fauxAssistantMessage(
			[fauxToolCall(toolName, input as ToolCall["arguments"], { id: `${toolName}-call` })],
			{ stopReason: "toolUse" },
		);
	};
	faux.setResponses([step]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

// ── pure segment / due / local match ────────────────────────────────────────

describe("newTagTranscript", () => {
	it("keeps the NEWEST complete lines, prefixes the omission marker and excludes old text", () => {
		const old = userMessage("OLD SECRET TEXT");
		const watermark = assistantMessage("old answer");
		const fresh = Array.from({ length: 40 }, (_, i) => userMessage(`newline ${i} ${"x".repeat(200)}`));
		const segment = newTagTranscript({
			messages: [old, watermark, ...fresh],
			tags: { topics: [], files: [], topicsAt: new Date(NOW).toISOString(), lastTaggedMessageId: watermark.id, taggedUserTurns: 1 },
		} as any);
		assert.equal(countUserTurns([old, watermark, ...fresh]), 41);
		assert.equal(segment.userTurns, 41, "the TOTAL user count, not just the segment");
		assert.equal(segment.hasNew, true);
		assert.equal(segment.lastMessageId, fresh[fresh.length - 1]!.id);
		assert.match(segment.text, /^\[earlier messages omitted\]\n/);
		assert.ok(!segment.text.includes("OLD SECRET"), "the pre-watermark text is gone");
		assert.ok(segment.text.includes("Learner: newline 39"), "the newest line survives");
		assert.ok(!segment.text.includes("Learner: newline 0 "), "the oldest new lines were dropped");
	});

	it("a tool-only turn has no new native text and never moves the watermark", () => {
		const first = userMessage("start");
		const toolOnly = { id: nextId(), role: "assistant", content: [{ type: "toolCall", id: "tc", name: "read", arguments: {} }], timestamp: 2 };
		const segment = newTagTranscript({
			messages: [first, toolOnly, { id: nextId(), role: "toolResult", toolCallId: "tc", content: "ok", timestamp: 3 }],
			tags: { topics: [], files: [], lastTaggedMessageId: first.id },
		} as any);
		assert.equal(segment.hasNew, false);
		assert.equal(segment.text, "");
		assert.equal(segment.lastMessageId, undefined);
	});

	it("a stale watermark reads as absent (the whole history becomes the segment)", () => {
		const a = userMessage("alpha");
		const b = assistantMessage("beta");
		const segment = newTagTranscript({
			messages: [a, b],
			tags: { topics: [], files: [], lastTaggedMessageId: "no-such-id" },
		} as any);
		assert.match(segment.text, /Learner: alpha/);
		assert.match(segment.text, /Tutor: beta/);
	});
});

describe("topicTagDue", () => {
	const baseTags = (watermark: string) => ({
		topics: [], files: [], topicsAt: new Date(NOW).toISOString(),
		topicIds: [], lastTaggedMessageId: watermark, taggedUserTurns: 1,
	});

	it("the six-turn gate: 5 new user turns are not due, 6 are", () => {
		const first = userMessage("first");
		const five = Array.from({ length: 5 }, (_, i) => userMessage(`q${i}`));
		assert.equal(topicTagDue({ messages: [first, assistantMessage("a"), ...five], tags: baseTags(first.id) } as any, NOW), false);
		assert.equal(topicTagDue({ messages: [first, assistantMessage("a"), ...five, userMessage("sixth")], tags: baseTags(first.id) } as any, NOW), true);
	});

	it("a compaction after the watermark is due before six turns", () => {
		const first = userMessage("first");
		const recent = userMessage("more");
		assert.equal(topicTagDue({
			messages: [first, assistantMessage("a"), recent, marker(new Date(NOW + 1000).toISOString())],
			tags: baseTags(first.id),
		} as any, NOW), true);
	});

	it("a missing/unparseable stamp is always due", () => {
		assert.equal(topicTagDue({ messages: [], tags: { topics: [], files: [] } } as any, NOW), true);
		assert.equal(topicTagDue({ messages: [], tags: { topics: [], files: [], topicsAt: "not-a-date" } } as any, NOW), true);
	});

	it("legacy records use the rolling day or a marker since the stamp", () => {
		const record = (messages: any[]) => ({ messages, tags: { topics: [], files: [], topicsAt: new Date(NOW).toISOString() } } as any);
		assert.equal(topicTagDue(record([userMessage("old"), userMessage("new")]), NOW + 60_000), false);
		assert.equal(topicTagDue(record([userMessage("old"), userMessage("new")]), NOW + 86_400_000), true);
		assert.equal(topicTagDue(record([userMessage("old"), marker(new Date(NOW + 1000).toISOString()), userMessage("new")]), NOW + 60_000), true);
	});
});

describe("localStudyTopicMatches", () => {
	it("matches full names and all significant tokens, ignores stopwords, respects subject, dedupes by id", () => {
		assert.deepEqual(localStudyTopicMatches(library(), "we studied dynamic programming and graph traversal"), ["t1", "t2"]);
		assert.deepEqual(localStudyTopicMatches(library(), "how to learn about the hashing", placed), ["t3"]);
		assert.deepEqual(localStudyTopicMatches(library(), "concurrency and hashing", placed), ["t3"], "t4 is in another subject");
		assert.deepEqual(localStudyTopicMatches(library(), "concurrency and hashing"), ["t3", "t4"], "no placement → whole library");
		assert.deepEqual(localStudyTopicMatches(library(), "rehash the table", placed), [], "single-word names need a boundary");
		assert.deepEqual(localStudyTopicMatches(library(), ""), []);
	});
});

// ── composition root ────────────────────────────────────────────────────────

describe("tagAfterTurn (incremental)", () => {
	function deps(fake: any, engine: any, now = NOW, lib = library()) {
		return { tagChat: fake, engineFor: () => engine, now: () => now, library: () => lib } as any;
	}

	it("6-turn gate: no call at 5, one call at 6; worker sees recent and stamps the watermark", async () => {
		const chat = chatStore.createChat("incr: six-turn");
		const first = userMessage("first");
		const five = Array.from({ length: 5 }, (_, i) => userMessage(`q${i}`));
		chatStore.saveMessages(chat.id, [first, assistantMessage("answer"), ...five]);
		chatStore.saveTags(chat.id, {
			topics: ["seed"], files: [], topicsAt: new Date(NOW).toISOString(),
			topicIds: [], lastTaggedMessageId: first.id, taggedUserTurns: 1,
		});
		let calls = 0;
		let seen: any;
		const fake = async (input: any, env: any) => {
			calls++; seen = input;
			assert.ok(env.engine, "the free-helper engine is injected");
			return { topics: ["matched"] };
		};
		tagAfterTurn(chat.id, deps(fake, {} as any));
		await settleTags(chat.id);
		assert.equal(calls, 0, "five new user turns is below six");

		const sixth = userMessage("sixth");
		chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, sixth]);
		tagAfterTurn(chat.id, deps(fake, {} as any));
		await waitFor(() => calls === 1);
		assert.equal(calls, 1);
		assert.equal(seen.opening, undefined);
		assert.equal(seen.reply, undefined);
		assert.match(seen.recent, /Learner: q0/);
		assert.match(seen.recent, /Tutor: answer/);
		assert.match(seen.recent, /Learner: sixth/);
		const tagged = chatStore.getChat(chat.id)!.tags!;
		assert.deepEqual(tagged.topics, ["seed", "matched"]);
		assert.deepEqual(tagged.topicIds, []);
		assert.equal(tagged.lastTaggedMessageId, sixth.id);
		assert.equal(tagged.taggedUserTurns, 7);
		assert.equal(tagged.topicsAt, new Date(NOW).toISOString());
		chatStore.deleteChat(chat.id);
	});

	it("a compaction before six turns triggers a pass", async () => {
		const chat = chatStore.createChat("incr: compaction trigger");
		const first = userMessage("first");
		chatStore.saveMessages(chat.id, [first, assistantMessage("answer"), userMessage("more"), marker(new Date(NOW + 1000).toISOString())]);
		chatStore.saveTags(chat.id, {
			topics: ["seed"], files: [], topicsAt: new Date(NOW).toISOString(),
			topicIds: [], lastTaggedMessageId: first.id, taggedUserTurns: 1,
		});
		let calls = 0;
		tagAfterTurn(chat.id, deps(async () => { calls++; return { topics: ["after-compaction"] }; }, {} as any));
		await waitFor(() => calls === 1);
		assert.equal(calls, 1, "the marker made it due at one turn");
		assert.deepEqual(chatStore.getChat(chat.id)!.tags!.topics, ["seed", "after-compaction"]);
		chatStore.deleteChat(chat.id);
	});

	it("a local Study-topic match skips the worker entirely and stamps ids", async () => {
		const chat = chatStore.createChat("incr: local match", undefined, placed);
		const answer = assistantMessage("Sure. Memoization is the idea.");
		chatStore.saveMessages(chat.id, [userMessage("Explain dynamic programming please"), answer]);
		let calls = 0;
		tagAfterTurn(chat.id, deps(async () => { calls++; return { topics: ["should-not-happen"] }; }, {} as any));
		await waitFor(() => !!chatStore.getChat(chat.id)?.tags?.topicIds?.length);
		const tagged = chatStore.getChat(chat.id)!.tags!;
		assert.equal(calls, 0, "the model was never called");
		assert.deepEqual(tagged.topicIds, ["t1"], "the matched Study topic id");
		assert.deepEqual(tagged.topics, ["dynamic programming"], "snapped to the library name");
		assert.equal(tagged.topicsAt, new Date(NOW).toISOString());
		assert.equal(tagged.taggedUserTurns, 1);
		assert.equal(tagged.lastTaggedMessageId, answer.id);
		chatStore.deleteChat(chat.id);
	});

	it("merges cumulatively, case-insensitively, capped at 5 with newest appended winning", async () => {
		const lib = library();
		lib.topics = [topic("t6", "s1", "New Alpha"), topic("t7", "s1", "New Beta")];
		const chat = chatStore.createChat("incr: merge cap", undefined, placed);
		const first = userMessage("first");
		chatStore.saveMessages(chat.id, [
			first, assistantMessage("ok"),
			...Array.from({ length: 6 }, (_, i) => userMessage(`unrelated chatting ${i}`)),
		]);
		chatStore.saveTags(chat.id, {
			topics: ["a", "b", "c", "d", "e"], files: [], topicsAt: new Date(NOW).toISOString(),
			topicIds: ["id1", "id2", "id3", "id4", "id5"], lastTaggedMessageId: first.id, taggedUserTurns: 1,
		});
		tagAfterTurn(chat.id, deps(async () => ({ topics: ["NEW ALPHA", "new beta"] }), {} as any, NOW, lib));
		await waitFor(() => chatStore.getChat(chat.id)?.tags?.topicIds?.includes("t7") === true);
		const tagged = chatStore.getChat(chat.id)!.tags!;
		assert.deepEqual(tagged.topics, ["c", "d", "e", "NEW ALPHA", "new beta"]);
		assert.deepEqual(tagged.topicIds, ["id3", "id4", "id5", "t6", "t7"]);
		chatStore.deleteChat(chat.id);
	});

	it("a failed model pass keeps prior topics, ids and stamp but still saves files", async () => {
		const lib = library();
		lib.topics = [topic("tx", "s1", "Seed Topic")]; // present but not in the text
		const chat = chatStore.createChat("incr: failure", undefined, placed);
		const first = userMessage("first");
		chatStore.saveMessages(chat.id, [first, assistantMessage("ok"), ...Array.from({ length: 6 }, (_, i) => userMessage(`plain words ${i}`))]);
		chatStore.saveTags(chat.id, {
			topics: ["seed"], files: [], topicsAt: new Date(NOW).toISOString(),
			topicIds: ["tx"], lastTaggedMessageId: first.id, taggedUserTurns: 1,
		});
		let calls = 0;
		tagAfterTurn(chat.id, deps(async () => { calls++; throw new Error("worker down"); }, {} as any, NOW, lib));
		await settleTags(chat.id);
		assert.equal(calls, 1);
		const tagged = chatStore.getChat(chat.id)!.tags!;
		assert.deepEqual(tagged.topics, ["seed"]);
		assert.deepEqual(tagged.topicIds, ["tx"]);
		assert.equal(tagged.topicsAt, new Date(NOW).toISOString());
		assert.equal(tagged.lastTaggedMessageId, first.id, "the window was not consumed");
		assert.equal(tagged.taggedUserTurns, 1);
		chatStore.deleteChat(chat.id);
	});

	it("no engine and no new native text are silent no-ops that keep the watermark", async () => {
		const chat = chatStore.createChat("incr: no-op");
		const first = userMessage("first");
		// Only a tool result after the watermark: no native text.
		chatStore.saveMessages(chat.id, [first, { id: nextId(), role: "toolResult", toolCallId: "tc", content: "ok", timestamp: 2 } as any]);
		chatStore.saveTags(chat.id, {
			topics: ["seed"], files: [], topicsAt: new Date(NOW).toISOString(),
			topicIds: [], lastTaggedMessageId: first.id, taggedUserTurns: 1,
		});
		let calls = 0;
		tagAfterTurn(chat.id, deps(async () => { calls++; return { topics: ["x"] }; }, undefined));
		await settleTags(chat.id);
		assert.equal(calls, 0);
		const tagged = chatStore.getChat(chat.id)!.tags!;
		assert.equal(tagged.lastTaggedMessageId, first.id);
		assert.equal(tagged.taggedUserTurns, 1);
		chatStore.deleteChat(chat.id);
	});

	it("racing settles share the per-chat single-flight", async () => {
		const chat = chatStore.createChat("incr: single-flight");
		chatStore.saveMessages(chat.id, [userMessage("hello"), assistantMessage("hi")]);
		let calls = 0;
		const fake = async () => { calls++; await new Promise((resolve) => setTimeout(resolve, 30)); return { topics: ["one"] }; };
		const d = deps(fake, {} as any);
		tagAfterTurn(chat.id, d);
		tagAfterTurn(chat.id, d);
		tagAfterTurn(chat.id, d);
		await waitFor(() => calls === 1);
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(calls, 1, "three settles → one topic pass");
		chatStore.deleteChat(chat.id);
	});
});

// ── worker submit policy (offline faux engine) ──────────────────────────────

describe("tagChat submit policy", () => {
	it("snaps a supplied name and submits ONLY matches when one fits", async () => {
		const submitted = ["Dynamic Programming", "DYNAMIC PROGRAMMING", "brand new", "another new"];
		const result = await tagChat(
			{ title: "T", place: "Algorithms", files: [], topics: ["dynamic programming"], recent: "Learner: dynamic programming" },
			{ engine: submitEngine("submit_topics_for_chat", { topics: submitted }) },
		);
		assert.deepEqual(result.topics, ["dynamic programming"]);
	});

	it("when no supplied name fits, submits at most ONE new phrase", async () => {
		const submitted = ["brand new topic", "another brand new topic", "a third new topic"];
		const result = await tagChat(
			{ title: "T", place: "Algorithms", files: [], topics: ["dynamic programming"], recent: "Learner: something else" },
			{ engine: submitEngine("submit_topics_for_chat", { topics: submitted }) },
		);
		assert.deepEqual(result.topics, ["brand new topic"]);
	});

	it("an empty submission stays an empty list", async () => {
		const result = await tagChat(
			{ title: "T", place: "Algorithms", files: [], topics: [], recent: "Learner: nothing to tag" },
			{ engine: submitEngine("submit_topics_for_chat", { topics: [] }) },
		);
		assert.deepEqual(result.topics, []);
	});

	it("caps the engine output at 60 tokens", async () => {
		const faux = createFauxCore({});
		faux.setResponses([(() => fauxAssistantMessage(
			[fauxToolCall("submit_topics_for_chat", { topics: [] }, { id: "cap-call" })],
			{ stopReason: "toolUse" },
		)) as FauxResponseStep]);
		const base = { model: faux.getModel(), streamFn: faux.streamSimple };
		let seenMaxTokens: number | undefined;
		const engine = {
			...base,
			streamFn: (model: unknown, context: unknown, options: { maxTokens?: number } | undefined) => {
				seenMaxTokens = options?.maxTokens;
				return base.streamFn(model as never, context as never, options as never);
			},
		};
		await tagChat(
			{ title: "T", place: "Algorithms", files: [], topics: [], recent: "Learner: hi" },
			{ engine: engine as any },
		);
		assert.equal(seenMaxTokens, 60, "capOutput(engine, 60) was applied");
	});
});
