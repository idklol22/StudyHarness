/**
 * T14 — OpenRouter fallback before Claude streams.
 *
 *   • pure eligibility (fallbackSpecFor) — no new setting, no key store read;
 *   • scripted stream wrapper — buffer until delivered text/tool, one replay;
 *   • the two main-chat fallback admissions (key gate / engine build);
 *   • the side-answer retry in ask() and productionEngineFor();
 *   • projection + static UI render + wire stripping of the persisted marker.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	createAssistantMessageEventStream,
	createFauxCore,
	fauxAssistantMessage,
	fauxThinking,
	fauxToolCall,
	normalizeContext,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { fallbackSpecFor, withFallbackStream } from "../src/server/model-fallback.ts";
import { asAgentMessages, projectView, toLlmMessages, type LhMessage } from "../src/core";
import type { UserSettings } from "../src/core/settings.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { SideEngine } from "../src/server/side-chat.ts";
import type { SideChatAnchor } from "../src/core/contracts/chat.ts";

// ── the seam, BEFORE any config-loading import ───────────────────────────────
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-or-fallback-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-or-fallback-key";

const { chatStore } = await import("../src/store/chats.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { createSideChatService, productionEngineFor } = await import("../src/server/side-chat.ts");
const { runningTurn, turnFailure, clearTurnFailure, settledTurnResponse } = await import("../src/server/turn-runs.ts");
const { piModels } = await import("../src/agent/models.ts");

after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const OR_MODEL = { provider: "openrouter" as const, id: "z-ai/glm-5.3-flash" };
const OR_ID = `openrouter:${OR_MODEL.id}`;
const orModel = piModels().getModel(OR_MODEL.provider, OR_MODEL.id);
assert.ok(orModel, "the OpenRouter small-task model is in the catalog");
const wrapModel = createFauxCore({}).getModel();

function settingsWithFallback(opts: { enabled?: boolean; followUp?: "cheap" | "strong"; claude?: boolean } = {}): UserSettings {
	return {
		version: 1,
		...(opts.claude ? { claudeCode: { enabled: true } } : {}),
		agent: {
			smallTasks: {
				...(opts.followUp ? { followUpModel: opts.followUp } : {}),
				openRouter: opts.enabled === false
					? { enabled: false }
					: { enabled: true, model: OR_MODEL },
			},
		},
	};
}

// ── pure eligibility ─────────────────────────────────────────────────────────

describe("fallbackSpecFor", () => {
	it("Claude + key + picked OpenRouter model → the small-task spec", () => {
		assert.deepEqual(fallbackSpecFor({ provider: "claude-code", id: "sonnet" }, settingsWithFallback(), true), {
			provider: OR_MODEL.provider, id: OR_MODEL.id, thinkingLevel: "off",
		});
	});
	it("missing key, no model, toggle off, null settings → undefined", () => {
		const primary = { provider: "claude-code", id: "sonnet" };
		assert.equal(fallbackSpecFor(primary, settingsWithFallback(), false), undefined);
		assert.equal(fallbackSpecFor(primary, null, true), undefined);
		assert.equal(fallbackSpecFor(primary, settingsWithFallback({ enabled: false }), true), undefined);
		assert.equal(fallbackSpecFor(primary, { version: 1, agent: { smallTasks: { openRouter: { enabled: true } } } }, true), undefined);
	});
	it("a non-Claude primary (or no primary) never falls back", () => {
		assert.equal(fallbackSpecFor({ provider: "openai", id: "gpt-4" }, settingsWithFallback(), true), undefined);
		assert.equal(fallbackSpecFor({ provider: "openrouter", id: OR_MODEL.id }, settingsWithFallback(), true), undefined);
		assert.equal(fallbackSpecFor(null, settingsWithFallback(), true), undefined);
	});
});

// ── scripted stream wrapper ──────────────────────────────────────────────────

const start = (): AssistantMessageEvent => ({ type: "start", partial: fauxAssistantMessage([]) });
const thinking = (): AssistantMessageEvent => ({ type: "thinking_delta", contentIndex: 0, delta: "hmm", partial: fauxAssistantMessage([fauxThinking("hmm")]) });
const textDelta = (text: string): AssistantMessageEvent => ({ type: "text_delta", contentIndex: 0, delta: text, partial: fauxAssistantMessage(text) });
const textEnd = (text: string): AssistantMessageEvent => ({ type: "text_end", contentIndex: 0, content: text, partial: fauxAssistantMessage(text) });
const toolStart = (): AssistantMessageEvent => ({ type: "toolcall_start", contentIndex: 0, partial: fauxAssistantMessage([fauxToolCall("quiz", {})]) });
const toolEnd = (): AssistantMessageEvent => ({ type: "toolcall_end", contentIndex: 0, toolCall: fauxToolCall("quiz", {}), partial: fauxAssistantMessage([fauxToolCall("quiz", {})]) });
const done = (text = ""): AssistantMessageEvent => ({ type: "done", reason: "stop", message: fauxAssistantMessage(text) });
const failure = (reason: "error" | "aborted"): AssistantMessageEvent => ({ type: "error", reason, error: fauxAssistantMessage("", { stopReason: reason, errorMessage: "primary boom" }) });

function streamOf(events: AssistantMessageEvent[], endWith?: AssistantMessage): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	for (const event of events) stream.push(event);
	if (endWith && !events.some((event) => event.type === "done" || event.type === "error")) stream.end(endWith);
	return stream;
}
function engineOf(factory: () => AssistantMessageEventStream): PiEngine {
	return { model: wrapModel, streamFn: factory };
}
function throwingEngine(): PiEngine {
	return { model: wrapModel, streamFn: () => { throw new Error("primary threw before streaming"); } };
}
function fallbackEngine(): PiEngine {
	return engineOf(() => streamOf([start(), textDelta("fallback answer"), textEnd("fallback answer"), done("fallback answer")]));
}
async function collect(engine: PiEngine): Promise<AssistantMessageEvent[]> {
	const out: AssistantMessageEvent[] = [];
	for await (const event of engine.streamFn(engine.model, normalizeContext({ messages: [] }), {})) out.push(event);
	return out;
}
const typesOf = (events: readonly AssistantMessageEvent[]) => events.map((event) => event.type);

describe("withFallbackStream", () => {
	it("buffered error with zero text → only fallback events reach the consumer; onFallback fires once", async () => {
		let calls = 0;
		const primary = engineOf(() => streamOf([start(), thinking(), failure("error")]));
		const events = await collect(withFallbackStream(primary, fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "text_delta", "text_end", "done"]);
		assert.deepEqual(events.filter((event) => event.type === "text_end").map((event) => (event as { content: string }).content), ["fallback answer"]);
		assert.equal(calls, 1);
	});

	it("an error before delivery on a stream that ends without done also falls back", async () => {
		let calls = 0;
		const primary = engineOf(() => streamOf([start(), thinking()], fauxAssistantMessage([])));
		const events = await collect(withFallbackStream(primary, fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "text_delta", "text_end", "done"]);
		assert.equal(calls, 1);
	});

	it("text then error → all primary events pass through; no fallback", async () => {
		let calls = 0;
		const primary = engineOf(() => streamOf([start(), textDelta("hi"), textEnd("hi"), failure("error")]));
		const events = await collect(withFallbackStream(primary, fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "text_delta", "text_end", "error"]);
		assert.equal(calls, 0);
	});

	it("a tool event counts as delivered, even with no text", async () => {
		let calls = 0;
		const primary = engineOf(() => streamOf([start(), toolStart(), toolEnd(), failure("error")]));
		const events = await collect(withFallbackStream(primary, fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "toolcall_start", "toolcall_end", "error"]);
		assert.equal(calls, 0);
	});

	it("aborts never fall back", async () => {
		let calls = 0;
		const primary = engineOf(() => streamOf([start(), thinking(), failure("aborted")]));
		const events = await collect(withFallbackStream(primary, fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "thinking_delta", "error"]);
		assert.equal(calls, 0);
	});

	it("a silently closing stream that was aborted never falls back", async () => {
		let calls = 0;
		const controller = new AbortController();
		controller.abort();
		const primary = engineOf(() => streamOf([start(), thinking()], fauxAssistantMessage([])));
		const out: AssistantMessageEvent[] = [];
		for await (const event of withFallbackStream(primary, fallbackEngine(), () => { calls++; }).streamFn(wrapModel, normalizeContext({ messages: [] }), { signal: controller.signal })) out.push(event);
		assert.deepEqual(typesOf(out), ["start", "thinking_delta", "error"]);
		assert.equal((out.at(-1) as { reason: string }).reason, "aborted");
		assert.equal(calls, 0);
	});
	it("a synchronous throw before text → fallback", async () => {
		let calls = 0;
		const events = await collect(withFallbackStream(throwingEngine(), fallbackEngine(), () => { calls++; }));
		assert.deepEqual(typesOf(events), ["start", "text_delta", "text_end", "done"]);
		assert.equal(calls, 1);
	});
});

// ── main chat harness ────────────────────────────────────────────────────────

function setupChat(model: { provider: string; id: string }): string {
	const chat = chatStore.createChat("Fixed title"); // not a provisional title — no title job
	chatStore.saveSettings(chat.id, { model });
	return chat.id;
}
async function runTurn(chatId: string): Promise<ReturnType<typeof chatStore.getChat>> {
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage("Fallback answer.")]);
	clearTurnFailure(chatId);
	const ack = await handleChatInput(chatId, { type: "text", text: "Teach me" }, (opts) =>
		createTeacherAgent(undefined, { chatId, messages: opts.messages, onUsage: opts.onUsage, engine: { model: orModel!, streamFn: faux.streamSimple } }),
	);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	return chatStore.getChat(chatId);
}
function assertFallbackRecord(record: NonNullable<ReturnType<typeof chatStore.getChat>>, chatId: string): void {
	const assistant = record.messages.filter((message) => message.role === "assistant").at(-1)!;
	assert.equal(assistant.model, OR_MODEL.id, "the answering engine's model id is OpenRouter");
	assert.equal((assistant as { lhFallback?: string }).lhFallback, "openrouter");
	assert.equal(record.turns?.find((turn) => turn.messageId === assistant.id)?.model, OR_ID, "per-turn usage uses the fallback model");
	assert.equal(turnFailure(chatId), undefined, "no retained failure");
	void settledTurnResponse(chatId).text().then((body) => assert.doesNotMatch(body, /"type":"error"/));
}

describe("main chat fallback", () => {
	it("admission fallback (Claude unavailable) persists the OpenRouter model and marker", async () => {
		writeSettings(settingsWithFallback());
		const chatId = setupChat({ provider: "claude-code", id: "sonnet" });
		assertFallbackRecord((await runTurn(chatId))!, chatId);
	});

	it("engine-build fallback (Claude catalog miss) persists the OpenRouter model and marker", async () => {
		writeSettings(settingsWithFallback({ claude: true }));
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fake-claude-"));
		fs.writeFileSync(path.join(dir, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o755 });
		const savedPath = process.env.PATH;
		process.env.PATH = `${dir}${path.delimiter}${savedPath ?? ""}`;
		try {
			const chatId = setupChat({ provider: "claude-code", id: "missing-claude-model" });
			assertFallbackRecord((await runTurn(chatId))!, chatId);
		} finally {
			if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

// ── side chat ────────────────────────────────────────────────────────────────

function sideFixture(): { chatId: string; anchor: SideChatAnchor } {
	const chat = chatStore.createChat("side");
	const prose = { ...fauxAssistantMessage("Lesson prose."), id: "msg_p1" } as LhMessage;
	chatStore.saveMessages(chat.id, [
		{ role: "user", content: "teach me", timestamp: Date.now(), id: "msg_u1" } as LhMessage,
		prose,
	]);
	return { chatId: chat.id, anchor: { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "Lesson prose." } };
}
type Ndjson = { type: string; error?: string };
async function readAll(res: Response): Promise<Ndjson[]> {
	return (await res.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Ndjson);
}
function withAnchor(engine: SideEngine) {
	return createSideChatService({ chatStore, engineFor: async () => engine, instructions: () => "SIDE-INSTRUCTIONS" });
}

describe("side chat fallback", () => {
	it("a zero-text error replays on OpenRouter: no error, fallback model/marker, matching usage", async () => {
		const { chatId, anchor } = sideFixture();
		const primaryFaux = createFauxCore({});
		primaryFaux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "upstream 500" })]);
		const fallbackFaux = createFauxCore({});
		fallbackFaux.setResponses([fauxAssistantMessage("Recovered answer.")]);
		const engine: SideEngine = { model: wrapModel, streamFn: primaryFaux.streamSimple };
		engine.fallback = { engine: { model: orModel!, streamFn: fallbackFaux.streamSimple }, modelId: OR_ID };
		const lines = await readAll(await withAnchor(engine).ask(chatId, { anchor, text: "why?", quotes: [] }));
		assert.ok(!lines.some((line) => line.type === "error"));
		const record = chatStore.getChat(chatId)!;
		const answer = record.sideChats![0]!.messages.at(-1)!;
		assert.equal(answer.error, undefined);
		assert.equal(answer.text, "Recovered answer.");
		assert.equal(answer.model, OR_ID);
		assert.equal((answer as { lhFallback?: string }).lhFallback, "openrouter");
		assert.equal(record.turns?.find((turn) => turn.messageId === answer.id)?.model, OR_ID);
		assert.equal(fallbackFaux.state.callCount, 1);
	});

	it("an error AFTER text keeps today's error answer (no retry)", async () => {
		const { chatId, anchor } = sideFixture();
		const primaryFaux = createFauxCore({});
		primaryFaux.setResponses([fauxAssistantMessage("partial", { stopReason: "error", errorMessage: "upstream 500" })]);
		const fallbackFaux = createFauxCore({});
		const engine: SideEngine = { model: wrapModel, streamFn: primaryFaux.streamSimple };
		engine.fallback = { engine: { model: orModel!, streamFn: fallbackFaux.streamSimple }, modelId: OR_ID };
		await readAll(await withAnchor(engine).ask(chatId, { anchor, text: "why?", quotes: [] }));
		const answer = chatStore.getChat(chatId)!.sideChats![0]!.messages.at(-1)!;
		assert.equal(answer.text, "partial");
		assert.equal(answer.error, "upstream 500");
		assert.equal(answer.model, `${wrapModel.provider}:${wrapModel.id}`);
		assert.equal((answer as { lhFallback?: string }).lhFallback, undefined);
		assert.equal(fallbackFaux.state.callCount, 0);
	});

	it("productionEngineFor() resolves the fallback and saves a stamped answer", async () => {
		writeSettings(settingsWithFallback({ followUp: "strong" }));
		const { chatId, anchor } = sideFixture();
		chatStore.saveSettings(chatId, { model: { provider: "claude-code", id: "sonnet" } });
		const resolved = await productionEngineFor(chatStore.getChat(chatId)!);
		assert.equal(resolved instanceof Response, false);
		const engine = resolved as SideEngine;
		assert.equal(engine.lhFallback, "openrouter");
		assert.equal(`${engine.model.provider}:${engine.model.id}`, OR_ID);
		const answerFaux = createFauxCore({});
		answerFaux.setResponses([fauxAssistantMessage("Production fallback.")]);
		const service = createSideChatService({
			chatStore, engineFor: async () => ({ ...engine, streamFn: answerFaux.streamSimple }), instructions: () => "SIDE-INSTRUCTIONS",
		});
		await readAll(await service.ask(chatId, { anchor, text: "why?", quotes: [] }));
		const record = chatStore.getChat(chatId)!;
		const answer = record.sideChats![0]!.messages.at(-1)!;
		assert.equal(answer.error, undefined);
		assert.equal(answer.model, OR_ID);
		assert.equal((answer as { lhFallback?: string }).lhFallback, "openrouter");
		assert.equal(record.turns?.find((turn) => turn.messageId === answer.id)?.model, OR_ID);
	});
});

// ── projection, UI, and wire stripping ───────────────────────────────────────

describe("fallback projection and UI", () => {
	const fallbackAssistant = (): LhMessage => ({
		...fauxAssistantMessage("Fallback answer."),
		id: "msg_a1", provider: OR_MODEL.provider, model: OR_MODEL.id, lhFallback: "openrouter",
	} as LhMessage & { provider: string; model: string });

	it("projectView exposes fallback from lhFallback and omits it otherwise", () => {
		const view = projectView([fallbackAssistant()]);
		assert.equal(view[0]!.role, "assistant");
		assert.equal(view[0]!.fallback, "openrouter");
		assert.equal(view[0]!.model, OR_ID);
		const plain = projectView([{ ...fallbackAssistant(), lhFallback: undefined }]);
		assert.equal("fallback" in plain[0]!, false);
	});

	it("toLlmMessages drops the app-only marker from the wire", () => {
		const wire = toLlmMessages(asAgentMessages([fallbackAssistant()]));
		assert.equal("lhFallback" in wire[0]!, false);
	});

	it("both surfaces render the exact muted label under/beside the model label", () => {
		const main = fs.readFileSync(new URL("../components/chat.tsx", import.meta.url), "utf8");
		assert.match(main, /data-testid="assistant-model-label"[\s\S]{0,300}data-testid="fallback-label"/);
		assert.match(main, /data-testid="fallback-label" className="text-\[11px\] leading-4 text-muted-foreground">via OpenRouter fallback<\/div>/);
		const side = fs.readFileSync(new URL("../components/side-thread.tsx", import.meta.url), "utf8");
		assert.match(side, /data-testid="side-model-label"[\s\S]{0,300}data-testid="side-fallback-label"/);
		assert.match(side, /data-testid="side-fallback-label"[^>]*text-muted-foreground">via OpenRouter fallback<\/span>/);
		assert.doesNotMatch(side.slice(side.indexOf('side-streaming-answer')), /fallback-label/, "never in the streaming placeholder");
	});
});
