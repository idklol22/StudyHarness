/**
 * The FREE helper engine seam (T19): the two silent jobs (chat tags for T18
 * and per-subject running notes) share the small-task route — OpenRouter's
 * small-task model when enabled, else the CHEAP slot forced to thinking off.
 * Titles stay on their own "extractor" chain; this seam never consults it.
 */
import type { PiEngine } from "../agent/models.ts";
import { capOutput, piEngineForSpec } from "../agent/models.ts";
import type { WorkerEnv } from "../agent/subagents/study-workers.ts";
import { resolveFreeHelperSpec } from "../core/settings-resolution.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

/** Build the capped helper engine, or undefined when no free route exists.
 *  Callers skip the job silently — no fallback to the strong slot. */
export function freeHelperEngine(): PiEngine | undefined {
	const spec = resolveFreeHelperSpec(stores.settingsStore.readSettings(), providerKeyPresent("openrouter"));
	if (!spec) return undefined;
	return capOutput(piEngineForSpec(spec, true, undefined, undefined, "helper"), 8192);
}

/** The same engine, wrapped in the worker env the submit workers take. */
export function freeHelperEnv(chatId?: string): WorkerEnv {
	return { engine: freeHelperEngine(), ...(chatId !== undefined ? { chatId } : {}) };
}
