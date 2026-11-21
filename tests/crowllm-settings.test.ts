/** T25 — strict fallbackChain PUT parsing, lenient sanitize, factory default,
 *  and the widened small-task provider. */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FACTORY_SETTINGS,
	sanitizeFallbackChain,
	sanitizeSmallTasks,
	type UserSettings,
} from "../src/core/settings.ts";
import { resolveSettings, smallTaskOpenRouter } from "../src/core/settings-resolution.ts";
import { parseAgentSettingsBody } from "../src/server/settings-body.ts";

const DEFAULT = ["crowllm", "openrouter", "claude-code"];

describe("agent.fallbackChain", () => {
	it("factory default is crowllm → openrouter → claude-code", () => {
		assert.deepEqual([...FACTORY_SETTINGS.agent.fallbackChain], DEFAULT);
		assert.deepEqual(resolveSettings(null).agent.fallbackChain, DEFAULT);
	});

	it("strict PUT: 1–3 known distinct providers", () => {
		const ok = parseAgentSettingsBody({ fallbackChain: ["openrouter", "crowllm"] });
		assert.equal(ok.ok, true);
		assert.deepEqual(ok.ok && ok.settings.fallbackChain, ["openrouter", "crowllm"]);
		assert.equal(parseAgentSettingsBody({ fallbackChain: ["crowllm", "crowllm"] }).ok, false, "duplicates");
		assert.equal(parseAgentSettingsBody({ fallbackChain: [] }).ok, false, "empty");
		assert.equal(parseAgentSettingsBody({ fallbackChain: [...DEFAULT, "extra"] }).ok, false, "too long");
		assert.equal(parseAgentSettingsBody({ fallbackChain: ["openai"] }).ok, false, "unknown id");
		assert.equal(parseAgentSettingsBody({ fallbackChain: "crowllm" }).ok, false, "not an array");
	});

	it("lenient sanitize drops unknown/duplicate ids and falls back when empty", () => {
		assert.deepEqual(sanitizeFallbackChain(["openai", "crowllm", "crowllm", "claude-code"]), ["crowllm", "claude-code"]);
		assert.equal(sanitizeFallbackChain(["unknown"]), undefined);
		assert.equal(sanitizeFallbackChain("crowllm"), undefined);
		assert.deepEqual(
			resolveSettings({ version: 1, agent: { fallbackChain: ["unknown"] } }).agent.fallbackChain,
			DEFAULT,
			"empty sanitized chain resolves to the factory default",
		);
	});
});

describe("widened small-task provider", () => {
	const rec = (provider: "openrouter" | "crowllm"): UserSettings => ({
		version: 1,
		agent: { smallTasks: { openRouter: { enabled: true, model: { provider, id: "some/free:free" } } } },
	});

	it("strict PUT and sanitizer accept both free providers", () => {
		for (const provider of ["openrouter", "crowllm"] as const) {
			const parsed = parseAgentSettingsBody({ smallTasks: { openRouter: { enabled: true, model: { provider, id: "some/free:free" } } } });
			assert.equal(parsed.ok, true);
			assert.deepEqual(sanitizeSmallTasks(rec(provider).agent?.smallTasks)?.openRouter?.model, { provider, id: "some/free:free" });
		}
		assert.equal(parseAgentSettingsBody({ smallTasks: { openRouter: { model: { provider: "openai", id: "x" } } } }).ok, false);
	});

	it("smallTaskOpenRouter honors the chosen provider's key only", () => {
		assert.equal(smallTaskOpenRouter(rec("crowllm"), false, false), undefined);
		assert.deepEqual(smallTaskOpenRouter(rec("crowllm"), false, true), { provider: "crowllm", id: "some/free:free", thinkingLevel: "off" });
		assert.equal(smallTaskOpenRouter(rec("openrouter"), false, true), undefined, "a CrowLLM key does not unlock an OpenRouter pick");
		assert.deepEqual(smallTaskOpenRouter(rec("openrouter"), true, false), { provider: "openrouter", id: "some/free:free", thinkingLevel: "off" });
	});
});
