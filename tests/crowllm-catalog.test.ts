/** T25 — CrowLLM free-model catalog: filtering, dedupe, 1h cache and a
 *  failed refresh that never clears the last good snapshot. */

import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
	CROWLLM_BASE_URL,
	CROWLLM_CACHE_TTL_MS,
	crowllmCachedModels,
	filterFreeModels,
	isCacheFresh,
	refreshCrowLLMModels,
	resetCrowLLMCache,
} from "../src/server/crowllm-catalog.ts";

const originalFetch = globalThis.fetch;
const KEY = "crowllm-test-key-1234";

after(() => {
	globalThis.fetch = originalFetch;
	resetCrowLLMCache();
});

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("CrowLLM catalog", () => {
	it("discovers only :free ids, deduped and sorted, with a Bearer header and no key echoed", async () => {
		resetCrowLLMCache();
		let url = "";
		let auth = "";
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			url = String(input);
			auth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? "");
			return json({ data: [
				{ id: "z-org/model:free" },
				{ id: "a-org/model:free" },
				{ id: "a-org/model:free" }, // duplicate
				{ id: "paid-org/model" },
				{ id: "another/paid:pro" },
			] });
		}) as typeof fetch;
		const models = await refreshCrowLLMModels(globalThis.fetch, KEY);
		assert.equal(url, `${CROWLLM_BASE_URL}/models`);
		assert.equal(auth, `Bearer ${KEY}`);
		assert.deepEqual(models.map((m) => m.id), ["a-org/model:free", "z-org/model:free"]);
		assert.ok(!JSON.stringify(models).includes(KEY), "the key is never echoed in model rows");
		assert.deepEqual(crowllmCachedModels().map((m) => m.id), models.map((m) => m.id));
	});

	it("isCacheFresh: fresh under 1h, stale at the boundary, never fresh without a timestamp", () => {
		assert.equal(isCacheFresh(0, CROWLLM_CACHE_TTL_MS - 1), true);
		assert.equal(isCacheFresh(0, CROWLLM_CACHE_TTL_MS), false);
		assert.equal(isCacheFresh(undefined, 0), false);
		assert.equal(isCacheFresh(1_000, 999), false, "no negative age");
	});

	it("a failed refresh keeps the previous snapshot", async () => {
		resetCrowLLMCache();
		globalThis.fetch = (async () => json({ data: [{ id: "kept/model:free" }] })) as typeof fetch;
		await refreshCrowLLMModels(globalThis.fetch, KEY);
		globalThis.fetch = (async () => json({ error: "down" }, 503)) as typeof fetch;
		const after503 = await refreshCrowLLMModels(globalThis.fetch, KEY);
		assert.deepEqual(after503.map((m) => m.id), ["kept/model:free"]);
		assert.deepEqual(crowllmCachedModels().map((m) => m.id), ["kept/model:free"]);
	});

	it("a malformed body never replaces the last good snapshot (and never throws)", async () => {
		globalThis.fetch = (async () => json({ not: "a model list" })) as typeof fetch;
		const afterBad = await refreshCrowLLMModels(globalThis.fetch, KEY);
		assert.deepEqual(afterBad.map((m) => m.id), ["kept/model:free"]);
	});

	it("filterFreeModels is pure: dedupes by id and sorts", () => {
		const rows = [
			{ id: "b:free" }, { id: "a:free" }, { id: "b:free" }, { id: "c" },
		];
		assert.deepEqual(filterFreeModels(rows).map((m) => m.id), ["a:free", "b:free"]);
		assert.deepEqual(rows.map((r) => r.id), ["b:free", "a:free", "b:free", "c"], "input untouched");
	});
});
