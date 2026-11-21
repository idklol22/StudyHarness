/**
 * T19 — the two FREE silent helper jobs: chat topic tags (consumed by T18)
 * and per-subject running notes. Pins the free-route resolution, the usage
 * labels/background flag, the exact notes file format + throttle, and that
 * both workers sanitize/cap their submit payload through injected engines
 * (no live model calls anywhere in this suite).
 *
 * Runs under an isolated LH_DATA_DIR (the seam is set before any
 * config-loading import, so every app-module import is dynamic).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-free-helpers-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

let resolveFreeHelperSpec: typeof import("../src/core/settings-resolution.ts").resolveFreeHelperSpec;
let submitTaskLabel: typeof import("../src/agent/subagents/submit-agent.ts").submitTaskLabel;
let currentUsageContext: typeof import("../src/agent/usage.ts").currentUsageContext;
let tagChat: typeof import("../src/agent/subagents/study-workers.ts").tagChat;
let mergeRunningNotes: typeof import("../src/agent/subagents/study-workers.ts").mergeRunningNotes;
let parseRunningNotes: typeof import("../src/server/running-notes.ts").parseRunningNotes;
let mergeRunningNotesText: typeof import("../src/server/running-notes.ts").mergeRunningNotesText;
let runningNotesDue: typeof import("../src/server/running-notes.ts").runningNotesDue;
let readRunningNotes: typeof import("../src/server/running-notes.ts").readRunningNotes;
let writeRunningNotes: typeof import("../src/server/running-notes.ts").writeRunningNotes;
let readRunningStamps: typeof import("../src/server/running-notes.ts").readRunningStamps;
let writeRunningStamp: typeof import("../src/server/running-notes.ts").writeRunningStamp;
let runningNotesAfterTurn: typeof import("../src/server/running-notes.ts").runningNotesAfterTurn;
let runningNotesFile: typeof import("../src/server/running-notes.ts").runningNotesFile;
let stores: typeof import("../src/server/stores.ts").stores;
let emptyLibrary: typeof import("../src/core/study/model.ts").emptyLibrary;
let createSubject: typeof import("../src/core/study/model.ts").createSubject;

before(async () => {
	({ resolveFreeHelperSpec } = await import("../src/core/settings-resolution.ts"));
	({ submitTaskLabel } = await import("../src/agent/subagents/submit-agent.ts"));
	({ currentUsageContext } = await import("../src/agent/usage.ts"));
	({ tagChat, mergeRunningNotes } = await import("../src/agent/subagents/study-workers.ts"));
	({
		parseRunningNotes, mergeRunningNotesText, runningNotesDue, readRunningNotes, writeRunningNotes,
		readRunningStamps, writeRunningStamp, runningNotesAfterTurn, runningNotesFile,
	} = await import("../src/server/running-notes.ts"));
	({ stores } = await import("../src/server/stores.ts"));
	({ emptyLibrary, createSubject } = await import("../src/core/study/model.ts"));
});

after(() => {
	try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
});

/** A scripted engine whose one response is the given submit tool call. */
function submitEngine(toolName: string, input: unknown, onCall?: () => void): any {
	const faux = createFauxCore({});
	const step: FauxResponseStep = (context) => {
		void context;
		onCall?.();
		return fauxAssistantMessage(
			[fauxToolCall(toolName, input as ToolCall["arguments"], { id: `${toolName}-call` })],
			{ stopReason: "toolUse" },
		);
	};
	faux.setResponses([step]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function libraryWithSubject(subjectId: string, name: string) {
	const created = createSubject(emptyLibrary(), name);
	return { ...created.library, subjects: [{ ...created.subject, id: subjectId }] };
}

function fixtureChat(id: string, withPlacement: boolean, practice = false) {
	const placement = withPlacement ? { subjectId: "subj_ok", startMode: "scratch" as const } : undefined;
	const chat = stores.chatStore.createChat(`Fixture ${id}`, practice ? "practice" : undefined, placement);
	stores.chatStore.saveMessages(chat.id, [
		{ id: `${id}-u`, role: "user", content: "Why does this algorithm work?", timestamp: Date.now() } as never,
		{ id: `${id}-a`, role: "assistant", content: [{ type: "text", text: "Here is the explanation." }], timestamp: Date.now() } as never,
	]);
	return chat;
}

async function settle(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate() && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

describe("resolveFreeHelperSpec", () => {
	it("uses the OpenRouter small-task route when enabled, picked and keyed", () => {
		const record = {
			agent: { smallTasks: { openRouter: { enabled: true, model: { provider: "openrouter", id: "or-small" } } } },
			models: { strong: { model: { provider: "anthropic", id: "strong" } }, cheap: { model: { provider: "anthropic", id: "cheap" } } },
		} as never;
		assert.deepEqual(resolveFreeHelperSpec(record, true), { provider: "openrouter", id: "or-small", thinkingLevel: "off" });
	});

	it("falls back to the cheap slot with thinking off when there is no key", () => {
		const record = {
			agent: { smallTasks: { openRouter: { enabled: true, model: { provider: "openrouter", id: "or-small" } } } },
			models: { strong: { model: { provider: "anthropic", id: "strong" } }, cheap: { model: { provider: "anthropic", id: "cheap" }, thinkingLevel: "high" } },
		} as never;
		assert.deepEqual(resolveFreeHelperSpec(record, false), { provider: "anthropic", id: "cheap", thinkingLevel: "off" });
	});

	it("is undefined when no cheap slot exists — never the strong slot", () => {
		assert.equal(resolveFreeHelperSpec({ models: { strong: { model: { provider: "anthropic", id: "strong" } } } } as never, false), undefined);
	});

	it("ignores an extractor override (titles alone keep their own chain)", () => {
		const record = {
			agent: { models: { extractor: { model: { provider: "openrouter", id: "huge-extractor" }, thinkingLevel: "high" } } },
			models: { strong: { model: { provider: "anthropic", id: "strong" } }, cheap: { model: { provider: "anthropic", id: "cheap" } } },
		} as never;
		assert.deepEqual(resolveFreeHelperSpec(record, false), { provider: "anthropic", id: "cheap", thinkingLevel: "off" });
	});
});

describe("usage labels and background", () => {
	it("the two new tools carry their fixed labels", () => {
		assert.equal(submitTaskLabel("submit_topics_for_chat", "extractor"), "tags");
		assert.equal(submitTaskLabel("submit_running_notes", "extractor"), "running-notes");
	});

	it("a background submit job records background: true in its usage context", async () => {
		let seen: { task?: string; background?: boolean } | undefined;
		const engine = submitEngine("submit_topics_for_chat", { topics: ["one"] }, () => {
			seen = currentUsageContext();
		});
		const result = await tagChat({ title: "T", files: [], topics: [], place: "S", recent: "Learner: hello\nTutor: hi" }, { engine });
		assert.deepEqual(result.topics, ["one"]);
		assert.ok(seen);
		assert.equal(seen!.task, "tags");
		assert.equal(seen!.background, true);
	});
});

describe("running notes pure seams", () => {
	it("parse reads only the two exact headings and their bullets", () => {
		const text = "## Open questions\n\n- Why P vs NP?\n-  how locks work  \n\n## Todos\n\n- read ch 3\n\n## Other\n- ignored\n";
		assert.deepEqual(parseRunningNotes(text), { openQuestions: ["Why P vs NP?", "how locks work"], todos: ["read ch 3"] });
		assert.deepEqual(parseRunningNotes(""), { openQuestions: [], todos: [] });
	});

	it("merge keeps unresolved verbatim, drops resolved, adds new once, exact format", () => {
		const existing = "## Open questions\n\n- Why P vs NP?\n- how locks work\n\n## Todos\n\n- read ch 3\n";
		const merged = mergeRunningNotesText(existing, {
			openQuestions: ["why p vs np?", "- New question", "NEW QUESTION", "second new"],
			todos: ["read ch 3", "write essay"],
		});
		assert.equal(merged, [
			"## Open questions", "",
			"- Why P vs NP?", "- New question", "- second new", "",
			"## Todos", "",
			"- read ch 3", "- write essay",
		].join("\n"));
	});

	it("caps each list at 20 and renders empty sections in the exact format", () => {
		const many = Array.from({ length: 30 }, (_, i) => `item ${i}`);
		const merged = mergeRunningNotesText("", { openQuestions: many, todos: [] });
		const parsed = parseRunningNotes(`${merged}\n`);
		assert.equal(parsed.openQuestions.length, 20);
		assert.deepEqual(parsed.todos, []);
		assert.equal(merged, `## Open questions\n\n${many.slice(0, 20).map((x) => `- ${x}`).join("\n")}\n\n## Todos\n`);
	});

	it("runningNotesDue at 59/60/61 minutes (and the map form)", () => {
		const at = "2026-01-01T00:00:00.000Z";
		const t = Date.parse(at);
		assert.equal(runningNotesDue(at, t + 59 * 60_000), false);
		assert.equal(runningNotesDue(at, t + 60 * 60_000), true);
		assert.equal(runningNotesDue(at, t + 61 * 60_000), true);
		assert.equal(runningNotesDue(undefined, t), true);
		assert.equal(runningNotesDue({ c1: at }, t + 59 * 60_000, "c1"), false);
	});
});

describe("running notes files", () => {
	it("lands at study/notes/<subjectId>/running.md, trailing newline, no temp leftovers", () => {
		writeRunningNotes("subj_ok", "## Open questions\n\n- q\n\n## Todos\n\n- t");
		const file = path.join(TMP_DATA, "study", "notes", "subj_ok", "running.md");
		assert.equal(runningNotesFile("subj_ok"), file);
		assert.equal(fs.readFileSync(file, "utf8"), "## Open questions\n\n- q\n\n## Todos\n\n- t\n");
		assert.equal(readRunningNotes("subj_ok"), "## Open questions\n\n- q\n\n## Todos\n\n- t\n");
		assert.equal(fs.readdirSync(path.dirname(file)).some((name) => name.includes(".tmp-")), false);
		assert.equal(readRunningNotes("never_written"), "");
	});

	it("rejects a bad subject id", () => {
		assert.throws(() => writeRunningNotes("../escape", "x"), /Invalid subject id/);
		assert.throws(() => writeRunningNotes("a".repeat(81), "x"), /Invalid subject id/);
	});

	it("writes the stamp keyed by chatId and reads it back", () => {
		const t = Date.parse("2026-02-02T00:00:00.000Z");
		writeRunningStamp("subj_ok", "chat_stamp", t);
		assert.equal(readRunningStamps("subj_ok")["chat_stamp"], "2026-02-02T00:00:00.000Z");
		assert.equal(runningNotesDue(readRunningStamps("subj_ok")["chat_stamp"], t + 30 * 60_000), false);
	});
});

describe("runningNotesAfterTurn", () => {
	it("skips practice and unplaced chats without calling the engine", async () => {
		for (const [id, withPlacement, practice] of [["practice", true, true], ["unplaced", false, false]] as const) {
			const chat = fixtureChat(id, withPlacement, practice);
			let calls = 0;
			runningNotesAfterTurn(chat.id, {
				engineFor: () => { calls++; return submitEngine("submit_running_notes", { openQuestions: [], todos: [] }); },
				now: () => Date.now(),
				library: () => libraryWithSubject("subj_ok", "Algorithms"),
			});
			await settle(() => false, 50);
			assert.equal(calls, 0, `${id} chat must not launch a helper`);
			assert.equal(fs.existsSync(runningNotesFile("subj_ok_merge_absent")), false);
		}
	});

	it("a failed merge leaves the old stamp (the hour is not consumed)", async () => {
		const chat = fixtureChat("failure", true);
		const t0 = Date.parse("2026-03-03T00:00:00.000Z");
		writeRunningStamp("subj_ok", chat.id, t0);
		let called = false;
		runningNotesAfterTurn(chat.id, {
			engineFor: () => ({
				model: {} as never,
				streamFn: () => { called = true; throw new Error("helper exploded"); },
			}),
			now: () => t0 + 61 * 60_000,
			library: () => libraryWithSubject("subj_ok", "Algorithms"),
		});
		await settle(() => called, 3000);
		assert.equal(called, true);
		assert.equal(readRunningStamps("subj_ok")[chat.id], "2026-03-03T00:00:00.000Z");
	});

	it("merges a successful pass and then stamps the chat", async () => {
		const chat = fixtureChat("success", true);
		const t0 = Date.parse("2026-04-04T00:00:00.000Z");
		let calls = 0;
		runningNotesAfterTurn(chat.id, {
			engineFor: () => {
				calls++;
				return submitEngine("submit_running_notes", { openQuestions: ["why does this work?"], todos: ["try the proof"] });
			},
			now: () => t0,
			library: () => libraryWithSubject("subj_ok", "Algorithms"),
		});
		await settle(() => calls > 0 && fs.existsSync(runningNotesFile("subj_ok")) && readRunningStamps("subj_ok")[chat.id] !== undefined, 3000);
		assert.equal(calls, 1);
		assert.deepEqual(parseRunningNotes(readRunningNotes("subj_ok")), { openQuestions: ["why does this work?"], todos: ["try the proof"] });
		assert.equal(readRunningStamps("subj_ok")[chat.id], new Date(t0).toISOString());
		assert.equal(readRunningStamps("subj_ok")[chat.id], new Date(t0).toISOString());
	});
});

describe("helper workers (injected engines only)", () => {
	it("tagChat snaps supplied Study topic names and drops new phrases when one fits", async () => {
		const submitted = [
			"Dynamic Programming", "DYNAMIC PROGRAMMING", "brand new topic",
			"some very long phrase that exceeds the allowed maximum length of characters",
			"a b c d e f g", "!weird!",
		];
		const result = await tagChat(
			{ title: "A chat", files: ["notes.pdf"], topics: ["dynamic programming"], place: "Algorithms", recent: "Learner: explain dynamic programming\nTutor: sure" },
			{ engine: submitEngine("submit_topics_for_chat", { topics: submitted }) },
		);
		// A supplied name fits → submit ONLY that name, snapped back verbatim.
		assert.deepEqual(result.topics, ["dynamic programming"]);
		assert.ok(result.topics.every((t) => t === t.toLowerCase() && t.split(" ").length <= 4 && t.length <= 32));
	});

	it("mergeRunningNotes keeps existing items verbatim, drops resolved and caps new items", async () => {
		const submitted = {
			openQuestions: ["old question", "New Question", "new question", ...Array.from({ length: 10 }, (_, i) => `fresh ${i}`)],
			todos: ["old todo", "new todo"],
		};
		const result = await mergeRunningNotes(
			{ subject: "Algorithms", place: "Algorithms", openQuestions: ["Old Question", "resolved question"], todos: ["old todo"], transcript: "Learner: hi" },
			{ engine: submitEngine("submit_running_notes", submitted) },
		);
		// 1 kept existing + at most 8 NEW items on top (the list's own 20 cap
		// never overrides the "add at most 8" rule).
		assert.equal(result.openQuestions.length, 9);
		assert.equal(result.openQuestions[0], "Old Question");
		assert.deepEqual(result.openQuestions.slice(1, 4), ["New Question", "fresh 0", "fresh 1"]);
		assert.deepEqual(result.todos, ["old todo", "new todo"]);
		assert.ok(!result.openQuestions.includes("resolved question"));
	});
});
