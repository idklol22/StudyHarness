/**
 * Resilient interactive stream wrapper (T25): retry once on a transient
 * upstream failure, then fall through the user's provider chain, all inside
 * ONE stream so the agent loop (and both view paths) see a single answer.
 *
 * The wrapper never re-runs after text or tool-call content has reached the
 * view — that would duplicate visible output and possibly tool side effects.
 * On a fallback the final assistant message is stamped with `via` (the serving
 * provider id) through `stream.result()` AND the terminal event's message, so
 * both the persisted chat path (agent loop reads result()) and the side-answer
 * path (streamSideAnswer reads the done event) carry the muted label.
 */

import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { DEFAULT_FALLBACK_CHAIN } from "../core/settings.ts";
import type { PiEngine, ResolvedModelSpec } from "./models.ts";
import { decideFallback, type FallbackDecision } from "./fallback.ts";

export interface FallbackEngineOptions {
	/** The originally selected engine (also the retry engine). */
	base: PiEngine;
	/** The resolved spec the original engine was built from. */
	spec: ResolvedModelSpec;
	/** User-ordered provider ids; empty/factory default when absent. */
	chain: readonly string[];
	/** Key presence (catalog availability is checked via buildEngine). */
	keyPresent: (provider: string) => boolean;
	/** Build an engine for a fallback spec; undefined = catalog miss (skip). */
	buildEngine: (spec: ResolvedModelSpec) => PiEngine | undefined;
	/** Injectable for tests; production sleeps the decision's delayMs. */
	sleep?: (ms: number) => Promise<void>;
}

/** Pull-through stream: one consumer, terminal result installed before the
 *  terminal event is yielded (the same contract as pi-ai / PluginStream). */
class ResilientStream extends AssistantMessageEventStream {
	private started = false;
	constructor(private readonly generate: (finish: (message: AssistantMessage) => void) => AsyncGenerator<AssistantMessageEvent>) { super(); }
	override [Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
		if (this.started) throw new Error("Fallback streams support one consumer");
		this.started = true;
		return this.generate((message) => super.end(message));
	}
	override result(): Promise<AssistantMessage> {
		if (!this.started) void (async () => { for await (const _event of this) { /* drain without retaining */ } })().catch(() => {});
		return super.result();
	}
}

/** Pull an HTTP status and a failure message out of SDK errors / error events. */
export function fallbackFailureInfo(error: unknown): { status?: number; message: string } {
	if (error && typeof error === "object") {
		const record = error as { status?: unknown; statusCode?: unknown; message?: unknown; errorMessage?: unknown };
		const raw = record.status ?? record.statusCode;
		const status = typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
		const text = record.errorMessage ?? record.message;
		const message = typeof text === "string" ? text : "";
		const match = message.match(/\b(?:HTTP|status)\s+(\d{3})\b/i);
		return { ...(status !== undefined ? { status } : match ? { status: Number(match[1]) } : {}), message };
	}
	const message = typeof error === "string" ? error : String(error);
	const match = message.match(/\b(?:HTTP|status)\s+(\d{3})\b/i);
	return { ...(match ? { status: Number(match[1]) } : {}), message };
}

function isContentEvent(event: AssistantMessageEvent): boolean {
	switch (event.type) {
		case "text_start": case "text_delta": case "text_end":
		case "thinking_start": case "thinking_delta": case "thinking_end":
		case "toolcall_start": case "toolcall_delta": case "toolcall_end":
			return true;
		default:
			return false;
	}
}

function syntheticFailure(engine: PiEngine, message: string): AssistantMessage {
	const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	return {
		role: "assistant", api: engine.model.api, provider: engine.model.provider, model: engine.model.id,
		content: [], timestamp: Date.now(), usage: zero, stopReason: "error", errorMessage: message,
	};
}

/** The interactive engine: same model/level, a fallback-aware streamFn. */
export function resilientEngine(options: FallbackEngineOptions): PiEngine {
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const chain = options.chain.length ? options.chain : DEFAULT_FALLBACK_CHAIN;
	// Build each candidate at most once (availability probe + actual use share
	// the result), so a catalog miss is skipped without duplicate side effects.
	const built = new Map<string, PiEngine | undefined>();
	const build = (provider: string): PiEngine | undefined => {
		if (!built.has(provider)) built.set(provider, options.buildEngine({ ...options.spec, provider }));
		return built.get(provider);
	};
	const streamFn: StreamFunction = (_requestModel, context, streamOptions) => new ResilientStream((finish) => run(context, streamOptions, finish));

	async function* run(
		context: Parameters<StreamFunction>[1],
		streamOptions: Parameters<StreamFunction>[2],
		finish: (message: AssistantMessage) => void,
	): AsyncGenerator<AssistantMessageEvent> {
		let current: PiEngine = options.base;
		let currentProvider = options.spec.provider;
		let attempt = 0;
		let startEmitted = false;
		let textEmitted = false;
		let via: string | undefined;
		let lastPartial: AssistantMessage | undefined;

		while (true) {
			let failure: { status?: number; message: string } | undefined;
			let terminal: AssistantMessage | undefined;
			let stream: ReturnType<StreamFunction> | undefined;
			try {
				stream = current.streamFn(current.model, context, streamOptions);
			} catch (error) {
				failure = fallbackFailureInfo(error);
			}
			if (stream) {
				try {
					for await (const event of stream) {
						if ("partial" in event && event.partial) lastPartial = event.partial;
						if (event.type === "start") {
							if (!startEmitted) { startEmitted = true; yield event; }
							continue;
						}
						if (event.type === "done") {
							terminal = via ? Object.assign(event.message, { via }) : event.message;
							finish(terminal);
							yield { ...event, message: terminal };
							return;
						}
						if (event.type === "error") {
							failure = fallbackFailureInfo(event.error);
							break;
						}
						if (isContentEvent(event)) textEmitted = true;
						yield event;
					}
				} catch (error) {
					failure = fallbackFailureInfo(error);
				}
			}
			if (!failure) {
				// A stream that ended without a terminal event is an honest
				// failure, never a hung result(). Keep whatever partial arrived.
				const message = lastPartial ?? syntheticFailure(current, "Provider stream ended without a result.");
				terminal = via ? Object.assign(message, { via }) : message;
				finish(terminal);
				if (lastPartial) yield { type: "done", reason: "stop", message: terminal };
				else yield { type: "error", reason: "error", error: terminal };
				return;
			}

			const aborted = streamOptions?.signal?.aborted === true;
			const decision: FallbackDecision = aborted ? { kind: "fail" } : decideFallback({
				status: failure.status,
				message: failure.message,
				attempt,
				textEmitted,
				chain,
				currentProvider,
				keyPresent: options.keyPresent,
				engineAvailable: (provider) => build(provider) !== undefined,
			});
			if (decision.kind === "retry") {
				attempt += 1;
				await sleep(decision.delayMs);
				continue;
			}
			if (decision.kind === "fallback") {
				const next = build(decision.provider);
				if (next) {
					current = next;
					currentProvider = decision.provider;
					via = decision.provider;
					attempt += 1;
					continue;
				}
			}
			// Fail: keep the partial reply / today's error path byte-for-byte.
			const failed = lastPartial ?? syntheticFailure(current, failure.message || "The model call failed.");
			finish(failed);
			yield { type: "error", reason: "error", error: failed };
			return;
		}
	}

	return { ...options.base, streamFn };
}

/** Alias used by the server wiring (name reads at the call site). */
export const withFallback = resilientEngine;
