/**
 * T14 — OpenRouter fallback before Claude streams.
 *
 * Pure eligibility + stream wrapper. Eligibility reads the SAME resolved
 * small-task route every other consumer uses (settings-resolution.ts); this
 * module never reads auth.json or any other key store — key presence is
 * reported by the caller, exactly like the rest of the resolution layer.
 *
 * The wrapper holds a primary stream's events until the turn has actually
 * delivered something a learner could see (non-empty assistant text or a tool
 * call). If the primary dies before that point, the buffered events are
 * discarded and the same request is replayed on the fallback engine, so the
 * retry looks like an ordinary successful turn. Aborts never fall back, and
 * once text/tool output has been delivered the primary's errors behave exactly
 * as they did before this seam existed.
 */
import {
	createAssistantMessageEventStream,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Api,
	type Model,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { smallTaskOpenRouter, type EffectiveModelSpec } from "../core/settings-resolution.ts";
import type { UserSettings } from "../core/settings.ts";

/** The OpenRouter small-task model is the ONLY fallback, and only when the
 *  conversation's primary model is Claude Code. No new setting: the existing
 *  toggle + picked model + key presence decide it (owner ruling, T14). */
export function fallbackSpecFor(
	primary: EffectiveModelSpec | null | undefined,
	settings: UserSettings | null,
	keyPresent: boolean,
): EffectiveModelSpec | undefined {
	if (primary?.provider !== CLAUDE_CODE_PROVIDER) return undefined;
	return smallTaskOpenRouter(settings, keyPresent);
}

/** The first event that means the learner already saw this generation: a
 *  non-empty text block or any tool call. Thinking-only deltas are invisible
 *  so they do NOT count as delivered. */
function delivers(event: AssistantMessageEvent): boolean {
	if (event.type === "toolcall_start" || event.type === "toolcall_end") return true;
	if ((event.type as string) === "tool_execution_start") return true;
	if (event.type === "text_delta" || event.type === "text_end") {
		return event.partial.content.some((block) => block.type === "text" && block.text.length > 0);
	}
	return false;
}

/** A terminal error message for the rare case where a stream throws AFTER
 *  delivery — the agent loop expects an error event, not a bare rejection. */
function errorAssistant(model: Model<Api>, error: unknown, aborted: boolean): AssistantMessage {
	const message: AssistantMessage = {
		role: "assistant",
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [],
		stopReason: aborted ? "aborted" : "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
	return message;
}

/**
 * Wrap the conversation engine's stream function with a one-shot OpenRouter
 * retry. `onFallback` fires at most once, when the replay starts — the caller
 * uses it to restamp the turn's model/metadata before persistence. The engine
 * itself switches to the fallback for every later stream call (a tool loop),
 * so a broken primary is never re-attempted mid-turn.
 */
export function withFallbackStream(primary: PiEngine, fallback: PiEngine, onFallback: () => void): PiEngine {
	let switched = false;
	return {
		...primary,
		streamFn: (model, context, options) => {
			if (switched) return fallback.streamFn(fallback.model, context, options);
			const signal = options?.signal;
			let primaryStream: AssistantMessageEventStream;
			try {
				primaryStream = primary.streamFn(model, context, options);
			} catch (error) {
				if (signal?.aborted) throw error;
				switched = true;
				onFallback();
				return fallback.streamFn(fallback.model, context, options);
			}

			const out = createAssistantMessageEventStream();
			const buffer: AssistantMessageEvent[] = [];
			let delivered = false;
			let sawDone = false;
			let terminal = false;
			let lastPartial: AssistantMessage | undefined;
			const push = (event: AssistantMessageEvent) => {
				if ("partial" in event) lastPartial = event.partial;
				out.push(event);
				if (event.type === "done" || event.type === "error") terminal = true;
			};
			const flush = () => {
				for (const event of buffer) push(event);
				buffer.length = 0;
				delivered = true;
			};
			/** An abort is terminal: surface the already-buffered thinking/text
			 *  exactly as today, but never replay it on the fallback engine. */
			const abortTerminal = () => {
				flush();
				if (!terminal) push({ type: "error", reason: "aborted", error: errorAssistant(model, "The stream was aborted.", true) });
			};
			const replay = async () => {
				// Re-check: an abort signalled between the caller's guard and here
				// must stay terminal (aborts never fall back).
				if (signal?.aborted) { abortTerminal(); return; }
				switched = true;
				onFallback();
				try {
					const fallbackStream = fallback.streamFn(fallback.model, context, options);
					for await (const event of fallbackStream) push(event);
					if (!terminal) out.end(lastPartial ?? errorAssistant(fallback.model, "The model stream ended without a result.", false));
				} catch (error) {
					if (!terminal) push({ type: "error", reason: signal?.aborted ? "aborted" : "error", error: errorAssistant(fallback.model, error, signal?.aborted ?? false) });
				}
			};
			void (async () => {
				try {
					for await (const event of primaryStream) {
						if ("partial" in event) lastPartial = event.partial;
						if (event.type === "done") sawDone = true;
						if (event.type === "error") {
							if (event.reason === "aborted" || signal?.aborted) {
								// An abort is terminal and never a fallback. Surface the
								// already-buffered thinking/text exactly as today.
								flush();
								push(event);
								return;
							}
							if (!delivered) { void replay(); return; }
							push(event);
							return;
						}
						if (!delivered && delivers(event)) flush();
						if (delivered) push(event);
						else buffer.push(event);
					}
					// A stream that simply stops without `done` produced no answer.
					if (!delivered && !sawDone) { if (signal?.aborted) abortTerminal(); else void replay(); return; }
					if (!delivered) flush();
					if (!terminal) out.end(lastPartial ?? errorAssistant(model, "The model stream ended without a result.", false));
				} catch (error) {
					if (!delivered && !signal?.aborted) { void replay(); return; }
					if (!terminal) push({ type: "error", reason: signal?.aborted ? "aborted" : "error", error: errorAssistant(model, error, signal?.aborted ?? false) });
				}
			})();
			return out;
		},
	};
}
