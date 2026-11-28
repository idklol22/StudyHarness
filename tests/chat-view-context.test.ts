/**
 * T130 review: the server seam for the per-turn visible-context header.
 *
 * Drives handleChatRequest directly with an injected buildAgent so we can
 * capture AgentBuildOptions.pluginContributions — the one place the header
 * reaches the study agent. The header must be present only for a turn that
 * supplied it, and must never appear in the saved ChatRecord.messages.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

// Isolated stores/auth: no network, no ambient settings, deterministic turn gate.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-view-context-"));
const originalEnv = process.env, originalFetch = globalThis.fetch;
process.env = {
	PATH: originalEnv.PATH,
	HOME: directory,
	NODE_ENV: "test",
	NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT,
	LH_DATA_DIR: directory,
	LH_AUTH_FILE: path.join(directory, "auth.json"),
	OPENROUTER_API_KEY: "fixture",
};
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };

const { handleChatRequest, VIEW_CONTEXT_INSTRUCTION, WORKSPACE_SUBJECT_INSTRUCTION } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { study } = await import("../src/server/study-runtime.ts");
const { subscribe } = await import("../src/core/events.ts");

const physicsId = study.createSubject("Physics")?.id ?? "";
const chemistryId = study.createSubject("Chemistry")?.id ?? "";

after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(directory, { recursive: true, force: true });
});

type BuildAgent = NonNullable<Parameters<typeof handleChatRequest>[1]>;
type AgentOpts = Parameters<BuildAgent>[0];

const HEADER = "- vm-smalltables p. 5\n- Chat: notes";

function scriptedEngine(): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage([fauxText("Acknowledged.")])]);
	return { model: faux.getModel(), streamFn: faux.streamSimple } as PiEngine;
}

function post(chatId: string, viewContext?: string): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		// viewContext is a top-level POST field, never part of `input`.
		body: JSON.stringify({
			chatId,
			input: { type: "text", text: "What am I looking at?" },
			...(viewContext === undefined ? {} : { viewContext }),
		}),
	});
}

function newChat(title: string) {
	const chat = chatStore.createChat(title);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

function newWorkspaceChat(title: string) {
	const chat = chatStore.createChat(title, undefined, undefined, true);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

/** 01-T146 — a Workspace POST carries `viewSubjects` at the top level only. */
function workspacePost(chatId: string, text: string, viewSubjects?: string[]): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			chatId,
			input: { type: "text", text },
			...(viewSubjects === undefined ? {} : { viewSubjects }),
		}),
	});
}

async function runWorkspaceTurn(chatId: string, text: string, viewSubjects?: string[]): Promise<AgentOpts> {
	let captured: AgentOpts | undefined;
	const factory: BuildAgent = (opts) => {
		captured = opts;
		return createTeacherAgent(undefined, { engine: scriptedEngine(), messages: opts.messages });
	};
	const ack = await handleChatRequest(workspacePost(chatId, text, viewSubjects), factory);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	assert.ok(captured, "the handler built the agent through the injected factory");
	return captured!;
}

/** Run one text turn; return the agent-build options the handler composed. */
async function turnWithCapturedOpts(chatId: string, viewContext?: string): Promise<AgentOpts> {
	let captured: AgentOpts | undefined;
	const factory: BuildAgent = (opts) => {
		captured = opts;
		return createTeacherAgent(undefined, { engine: scriptedEngine(), messages: opts.messages });
	};
	const ack = await handleChatRequest(post(chatId, viewContext), factory);
	assert.equal(ack.status, 200, await ack.clone().text());
	// Diet B: the POST acks; drain the running turn so persistence settles.
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	assert.ok(captured, "the handler built the agent through the injected factory");
	return captured!;
}

/** Evaluate the per-turn contribution the way the agent factory does. */
function instructionsOf(opts: AgentOpts): string[] {
	// With an injected buildAgent there is no plugin host: absent a header the
	// handler composes no contributions function at all.
	if (!opts.pluginContributions) return [];
	return [...opts.pluginContributions({ chatId: "fixture", agent: "teacher" }, []).instructions];
}

/** Persisted bytes with only the nondeterministic engine fields normalized:
 *  generated message ids/timestamps and the faux engine's stamped `api` tag
 *  are not part of the context header. */
function stableMessages(chatId: string): string {
	const messages = chatStore.getChat(chatId)!.messages;
	return JSON.stringify(messages, (key, value) =>
		key === "id" || key === "timestamp" || key === "api" ? undefined : value);
}

test("a supplied header reaches the agent for a text turn, and is absent otherwise", async () => {
	const withHeader = newChat("view-context: with header");
	const withoutHeader = newChat("view-context: without header");

	const supplied = instructionsOf(await turnWithCapturedOpts(withHeader.id, HEADER));
	const instruction = supplied.find((value) => value.includes(VIEW_CONTEXT_INSTRUCTION));
	assert.ok(instruction, "the one-turn instruction is appended to the agent's system context");
	assert.ok(instruction!.includes("- vm-smalltables p. 5"), "the compact header reaches the agent");
	assert.ok(instruction!.includes("- Chat: notes"), "every bounded line reaches the agent");

	const plain = instructionsOf(await turnWithCapturedOpts(withoutHeader.id));
	assert.equal(
		plain.some((value) => value.includes(VIEW_CONTEXT_INSTRUCTION)),
		false,
		"no viewContext on the request → no instruction on that turn",
	);
});

test("the header never mutates ChatRecord.messages", async () => {
	const withHeader = newChat("view-context: persistence with header");
	const withoutHeader = newChat("view-context: persistence without header");

	await turnWithCapturedOpts(withHeader.id, HEADER);
	await turnWithCapturedOpts(withoutHeader.id);

	// Same input, same turn shape, one header: the saved transcript is the same
	// sequence of messages, byte for byte apart from generated ids/timestamps.
	assert.equal(
		stableMessages(withHeader.id),
		stableMessages(withoutHeader.id),
		"the header changes no persisted message content",
	);
	const saved = JSON.stringify(chatStore.getChat(withHeader.id)!.messages);
	assert.equal(saved.includes(HEADER), false, "the header is not stored in the transcript");
	assert.equal(saved.includes(VIEW_CONTEXT_INSTRUCTION), false, "the instruction is not stored in the transcript");
});

// ── 01-T146 — Workspace subject scope ────────────────────────────────────────

test("a Workspace text turn with open tiles saves the inferred placement", async () => {
	const chat = newWorkspaceChat("workspace: first turn");
	assert.equal(chatStore.getChat(chat.id)!.placement, undefined, "a fresh Workspace chat is unplaced");

	await runWorkspaceTurn(chat.id, "Can you explain this?", [physicsId]);
	assert.deepEqual(chatStore.getChat(chat.id)!.placement, {
		subjectId: physicsId, topicIds: [], startMode: "scratch",
	});
});

test("naming another subject switches the placement and emits chats-changed", async () => {
	const chat = newWorkspaceChat("workspace: switch");
	await runWorkspaceTurn(chat.id, "First question", [physicsId]);

	let changes = 0;
	const off = subscribe((event) => { if (event.type === "chats-changed") changes++; });
	try {
		await runWorkspaceTurn(chat.id, `Tell me about Chemistry`, [physicsId]);
	} finally {
		off();
	}
	assert.ok(changes >= 1, "savePlacement announces the list-shape change");
	assert.equal(chatStore.getChat(chat.id)!.placement?.subjectId, chemistryId);
});

test("an unrelated turn keeps the current placement", async () => {
	const chat = newWorkspaceChat("workspace: sticky");
	await runWorkspaceTurn(chat.id, `Tell me about Chemistry`, [physicsId]);
	const before = chatStore.getChat(chat.id)!.placement;

	await runWorkspaceTurn(chat.id, "Thanks — can you elaborate on that?");

	assert.deepEqual(chatStore.getChat(chat.id)!.placement, before);
});

test("a non-Workspace chat never changes placement", async () => {
	const placed: { subjectId: string; topicIds: string[]; startMode: "scratch" } = { subjectId: physicsId, topicIds: [], startMode: "scratch" };
	const chat = chatStore.createChat("subject chat: stays put", undefined, placed);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });

	await runWorkspaceTurn(chat.id, `Tell me about Chemistry`, [chemistryId]);
	assert.deepEqual(chatStore.getChat(chat.id)!.placement, placed);
});

test("viewSubjects is never persisted in the record or the input; unplaced turns get the one-turn instruction", async () => {
	const chat = newWorkspaceChat("workspace: no signal");
	const opts = await runWorkspaceTurn(chat.id, "hello there", []);

	// No open tiles and no name/lexical hit → stays unplaced, and the prompt
	// instruction is composed for this turn only.
	assert.equal(chatStore.getChat(chat.id)!.placement, undefined);
	assert.ok(instructionsOf(opts).includes(WORKSPACE_SUBJECT_INSTRUCTION));

	const raw = JSON.stringify(chatStore.getChat(chat.id));
	assert.equal(raw.includes("viewSubjects"), false, "the top-level field is not persisted");
	assert.equal(raw.includes(WORKSPACE_SUBJECT_INSTRUCTION), false, "the instruction is not persisted");
	assert.ok(
		chatStore.getChat(chat.id)!.messages.some((message) => JSON.stringify(message).includes("hello there")),
		"the learner's plain text is the only input that lands in the record",
	);
});
