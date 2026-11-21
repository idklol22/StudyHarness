/**
 * The pure retry/fallback decision (T25). No I/O, no clocks, no stores — the
 * resilient stream wrapper in fallback-engine.ts owns sleeps and engine builds.
 *
 * Retry ONCE on a transient upstream failure before any text has been emitted;
 * then fall through the user's chain to the first usable keyed provider, else
 * fail. Non-retryable errors and any already-emitted text always fail: a
 * partially delivered reply must never be silently re-run (tool calls may have
 * side effects, and the view already shows the partial text).
 */

export type FallbackDecision =
	| { kind: "retry"; delayMs: number }
	| { kind: "fallback"; provider: string }
	| { kind: "fail" };

export const FALLBACK_RETRY_DELAY_MS = 2_000;

export interface FallbackInput {
	/** HTTP status when the transport reported one (5xx/524/429 retryable). */
	status?: number;
	/** Provider failure text ("/temporarily unavailable/i" retryable). */
	message?: string;
	/** 0 for the first failure; 1 after the single retry. */
	attempt: number;
	/** True once any text or tool-call content reached the view. */
	textEmitted: boolean;
	/** User-ordered provider ids (factory default crowllm, openrouter, claude-code). */
	chain: readonly string[];
	/** Provider that produced this failure. */
	currentProvider: string;
	/** Key presence AND catalog availability, supplied by the caller. */
	keyPresent: (provider: string) => boolean;
	/** Optional extra gate (e.g. "can an engine be built for this id?"). */
	engineAvailable?: (provider: string) => boolean;
}

/** Retryable status codes: all 5xx (including Cloudflare's 524) and 429. */
export function isRetryableFallbackStatus(status: number | undefined): boolean {
	return status !== undefined && Number.isFinite(status) && ((status >= 500 && status <= 599) || status === 429);
}

/** Retryable when the status qualifies or the failure text says so. */
export function isRetryableFallbackFailure(status: number | undefined, message: string | undefined): boolean {
	return isRetryableFallbackStatus(status) || (typeof message === "string" && /temporarily unavailable/i.test(message));
}

/**
 * Candidates strictly AFTER the current provider in the chain. If the current
 * provider is not in the chain (an older record or an explicit pin), scan the
 * whole chain from its first entry. Keyless and catalog-missing providers are
 * skipped here; the engine wrapper also skips an engine it cannot build.
 */
export function fallbackCandidates(input: Pick<FallbackInput, "chain" | "currentProvider" | "keyPresent" | "engineAvailable">): string[] {
	const index = input.chain.indexOf(input.currentProvider);
	const tail = index === -1 ? input.chain : input.chain.slice(index + 1);
	const out: string[] = [];
	for (const provider of tail) {
		if (provider === input.currentProvider) continue;
		if (!input.keyPresent(provider)) continue;
		if (input.engineAvailable && !input.engineAvailable(provider)) continue;
		if (!out.includes(provider)) out.push(provider);
	}
	return out;
}

export function decideFallback(input: FallbackInput): FallbackDecision {
	if (input.textEmitted) return { kind: "fail" };
	// Only a transient failure earns a retry OR a provider fallback. A 400/401
	// (bad key, bad request) must surface today's error path unchanged.
	if (!isRetryableFallbackFailure(input.status, input.message)) return { kind: "fail" };
	if (input.attempt === 0) return { kind: "retry", delayMs: FALLBACK_RETRY_DELAY_MS };
	const provider = fallbackCandidates(input)[0];
	return provider ? { kind: "fallback", provider } : { kind: "fail" };
}
