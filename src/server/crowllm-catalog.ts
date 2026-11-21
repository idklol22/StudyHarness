/**
 * CrowLLM's free-model catalog (T25): a fixed OpenAI-compatible endpoint whose
 * `:free` ids are discovered once an hour and registered as a normal keyed
 * provider (server/custom-provider.ts). Pure helpers are exported for tests;
 * the cache is module-level and a failed refresh never clears the last good
 * snapshot. Timeout (15s) and body cap (8 MiB) come from discoverModels.
 */

import { CROWLLM_PROVIDER } from "../core/auth-keys.ts";
import type { CustomModel } from "../core/settings.ts";
import { discoverModels } from "./custom-provider.ts";

export const CROWLLM_BASE_URL = "https://crowllm.com/v1";

export const CROWLLM_CACHE_TTL_MS = 3_600_000;

/** Keep only `:free` ids, deduplicated by id (first occurrence wins) and sorted. */
export function filterFreeModels(rows: readonly CustomModel[]): CustomModel[] {
	const byId = new Map<string, CustomModel>();
	for (const row of rows) {
		if (!row.id.endsWith(":free")) continue;
		if (!byId.has(row.id)) byId.set(row.id, row);
	}
	return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Fresh for strictly less than the TTL; exactly TTL ms old is stale. */
export function isCacheFresh(fetchedAt: number | undefined, now: number, ttlMs = CROWLLM_CACHE_TTL_MS): boolean {
	if (fetchedAt === undefined || !Number.isFinite(fetchedAt)) return false;
	const age = now - fetchedAt;
	return age >= 0 && age < ttlMs;
}

let models: readonly CustomModel[] = [];
let fetchedAt: number | undefined;

/** The last good snapshot (empty before the first successful refresh). */
export function crowllmCachedModels(): readonly CustomModel[] {
	return models;
}

export function crowllmCacheFetchedAt(): number | undefined {
	return fetchedAt;
}

/**
 * Discover + cache the free models. A failed discovery keeps the previous
 * snapshot untouched. `fetchFn` is injectable for tests; production uses the
 * global fetch. `apiKey` is supplied by the caller (the keys seam owns env/file
 * precedence) so this module never imports the store-backed keys module.
 */
export async function refreshCrowLLMModels(
	fetchFn: typeof fetch = fetch,
	apiKey?: string,
): Promise<readonly CustomModel[]> {
	const result = await discoverModels(CROWLLM_BASE_URL, apiKey ?? undefined, fetchFn);
	if (result.ok) {
		models = filterFreeModels(result.models);
		fetchedAt = Date.now();
	}
	return models;
}

/** Test-only snapshot reset. Never called in production. */
export function resetCrowLLMCache(): void {
	models = [];
	fetchedAt = undefined;
}

export const CROWLLM_ENV_VAR = CROWLLM_PROVIDER.envVar;
