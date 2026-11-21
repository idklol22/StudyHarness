/** T25 — pure fallback decisions + the resilient stream wrapper's `via` stamp. */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AssistantMessage, AssistantMessageEvent, Usage } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { decideFallback, fallbackCandidates } from "../src/agent/fallback.ts";
import { resilientEngine } from "../src/agent/fallback-engine.ts";
import type { PiEngine } from "../src/agent/models.ts";

const CHAIN = ["crowllm", "openrouter", "claude-code"];
const keys = (present: Record<string, boolean> = { crowllm: true, openrouter: true, "claude-code": true }) =>
	(provider: string) => present[provider] === true;

describe("decideFallback (pure matrix)", () => {
	for (const [label, status, message] of [
		["500", 500, undefined],
		["524", 524, undefined],
		["429", 429, undefined],
		["temporarily unavailable", undefined, "Provider temporarily unavailable"],
	] as const) {
		it(`retries once on ${label}, then falls back`, () => {
			assert.deepEqual(decideFallback({ status, message, attempt: 0, textEmitted: false, chain: CHAIN, currentProvider: "openrouter", keyPresent: keys() }), { kind: "retry", delayMs: 2000 });
			// OpenRouter is #2 in the default chain, so the next keyed entry is #3.
			assert.deepEqual(decideFallback({ status, message, attempt: 1, textEmitted: false, chain: CHAIN, currentProvider: "openrouter", keyPresent: keys() }), { kind: "fallback", provider: "claude-code" });
			assert.deepEqual(decideFallback({ status, message, attempt: 1, textEmitted: false, chain: CHAIN, currentProvider: "custom", keyPresent: keys() }), { kind: "fallback", provider: "crowllm" }, "a provider outside the chain starts at #1");
		});
	}

	it("skips keyless and catalog-missing candidates, preserving chain order", () => {
		const input = { status: 500, attempt: 1, textEmitted: false, chain: CHAIN, currentProvider: "openrouter" };
		assert.deepEqual(decideFallback({ ...input, keyPresent: keys({ openrouter: true, "claude-code": true }) }), { kind: "fallback", provider: "claude-code" }, "keyless crowllm skipped");
		assert.deepEqual(
			decideFallback({ ...input, keyPresent: keys(), engineAvailable: (p) => p !== "crowllm" }),
			{ kind: "fallback", provider: "claude-code" },
			"catalog-miss crowllm skipped",
		);
		assert.deepEqual(fallbackCandidates({ chain: CHAIN, currentProvider: "unknown", keyPresent: keys() }), CHAIN, "unknown current → whole chain");
	});

	it("400/401 and any post-text error fail; chain exhaustion fails", () => {
		for (const status of [400, 401]) {
			assert.deepEqual(decideFallback({ status, attempt: 0, textEmitted: false, chain: CHAIN, currentProvider: "openrouter", keyPresent: keys() }), { kind: "fail" });
		}
		assert.deepEqual(decideFallback({ status: 500, attempt: 0, textEmitted: true, chain: CHAIN, currentProvider: "openrouter", keyPresent: keys() }), { kind: "fail" });
		assert.deepEqual(decideFallback({ status: 500, attempt: 2, textEmitted: false, chain: CHAIN, currentProvider: "claude-code", keyPresent: keys() }), { kind: "fail" });
		assert.deepEqual(decideFallback({ status: 500, attempt: 1, textEmitted: false, chain: CHAIN, currentProvider: "openrouter", keyPresent: () => false }), { kind: "fail" });
	});
});

// ── stream wrapper helpers ──────────────────────────────────────────────────

const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function assistant(provider: string, text: string, extra: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant", api: "openai-completions", provider, model: "free-model",
		content: text ? [{ type: "text", text }] : [], timestamp: 0, usage: ZERO, stopReason: "stop", ...extra,
	} as AssistantMessage;
}

function modelFor(provider: string): PiEngine["model"] {
	return {
		id: "free-model", name: "free-model", api: "openai-completions", provider, baseUrl: "https://crowllm.com/v1",
		input: ["text"], cost: ZERO.cost, contextWindow: 8192, maxTokens: 4096, type: "chat",
	} as unknown as PiEngine["model"];
}

function streamOf(events: AssistantMessageEvent[], final: AssistantMessage) {
	const stream = createAssistantMessageEventStream();
	for (const event of events) stream.push(event);
	stream.end(final);
	return stream;
}

function sequenceEngine(provider: string, steps: { events: AssistantMessageEvent[]; final: AssistantMessage }[]): PiEngine {
	let index = 0;
	return {
		model: modelFor(provider),
		streamFn: () => {
			const step = steps[Math.min(index++, steps.length - 1)]!;
			return streamOf(step.events, step.final);
		},
	};
}

const http500 = (provider: string) => assistant(provider, "", { stopReason: "error", errorMessage: "HTTP 500" });
const failing = (provider: string) => ({
	events: [
		{ type: "start", partial: assistant(provider, "") } as AssistantMessageEvent,
		{ type: "error", reason: "error", error: http500(provider) } as AssistantMessageEvent,
	],
	final: http500(provider),
});
const success = (provider: string, text: string) => ({
	events: [
		{ type: "start", partial: assistant(provider, "") } as AssistantMessageEvent,
		{ type: "text_delta", contentIndex: 0, delta: text, partial: assistant(provider, text) } as AssistantMessageEvent,
		{ type: "done", reason: "stop", message: assistant(provider, text) } as AssistantMessageEvent,
	],
	final: assistant(provider, text),
});

async function collect(engine: PiEngine): Promise<{ events: AssistantMessageEvent[]; result: AssistantMessage }> {
	const stream = engine.streamFn(engine.model, {} as Parameters<PiEngine["streamFn"]>[1], {});
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return { events, result: await stream.result() };
}

describe("resilientEngine", () => {
	it("retries once after 2s, then falls back and stamps via on the final message", async () => {
		const slept: number[] = [];
		let builds = 0;
		const wrapped = resilientEngine({
			// A selected provider outside the chain (e.g. a custom endpoint)
			// falls through to the chain's first entry: CrowLLM.
			base: sequenceEngine("custom", [failing("custom"), failing("custom")]),
			spec: { provider: "custom", id: "free-model" },
			chain: CHAIN,
			keyPresent: keys(),
			buildEngine: (spec) => {
				if (spec.provider !== "crowllm") return undefined;
				builds += 1;
				return sequenceEngine("crowllm", [success("crowllm", "served")]);
			},
			sleep: async (ms) => { slept.push(ms); },
		});
		const { events, result } = await collect(wrapped);
		assert.deepEqual(slept, [2000]);
		assert.equal(builds, 1);
		const stamped = result as AssistantMessage & { via?: string };
		assert.equal(stamped.via, "crowllm");
		assert.ok(!events.some((e) => e.type === "error"), "no error reaches the view");
		const done = events.find((e) => e.type === "done");
		assert.equal(done && done.type === "done" ? (done.message as AssistantMessage & { via?: string }).via : undefined, "crowllm");
	});

	it("fails (no retry/fallback) once text has streamed", async () => {
		let builds = 0;
		const partial = assistant("openrouter", "partial");
		const base = sequenceEngine("openrouter", [{
			events: [
				{ type: "start", partial: assistant("openrouter", "") } as AssistantMessageEvent,
				{ type: "text_delta", contentIndex: 0, delta: "partial", partial } as AssistantMessageEvent,
				{ type: "error", reason: "error", error: assistant("openrouter", "partial", { stopReason: "error", errorMessage: "HTTP 500" }) } as AssistantMessageEvent,
			],
			final: partial,
		}]);
		const wrapped = resilientEngine({
			base, spec: { provider: "openrouter", id: "free-model" }, chain: CHAIN,
			keyPresent: keys(), buildEngine: () => { builds += 1; return undefined; }, sleep: async () => {},
		});
		const { events } = await collect(wrapped);
		assert.equal(builds, 0, "catalog availability is never even probed after text");
		assert.ok(events.some((e) => e.type === "error"));
	});

	it("no fallback candidate → the provider error survives", async () => {
		const wrapped = resilientEngine({
			base: sequenceEngine("openrouter", [failing("openrouter")]),
			spec: { provider: "openrouter", id: "free-model" }, chain: CHAIN,
			keyPresent: () => false, buildEngine: () => undefined, sleep: async () => {},
		});
		const { events } = await collect(wrapped);
		assert.ok(events.some((e) => e.type === "error"));
	});
});
