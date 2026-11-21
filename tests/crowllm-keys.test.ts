/** T25 — CrowLLM key plumbing: env-vs-file precedence, writability, masked
 *  status, providerKeyPresent, and the AUTH_PROVIDER_KEYS pin (crowllm absent). */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const ENV_KEY = "crowllm-env-value-1234";
const FILE_KEY = "crowllm-file-value-5678";

// Module-load-bound env seam: set up BEFORE the dynamic import below.
delete process.env.CROWLLM_API_KEY;
delete process.env.LH_IGNORE_ENV_KEYS;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-crowllm-keys-"));
const AUTH = path.join(TMP, "auth.json");
process.env.LH_AUTH_FILE = AUTH;
fs.writeFileSync(AUTH, JSON.stringify({ CROWLLM_API_KEY: FILE_KEY }));
process.env.CROWLLM_API_KEY = ENV_KEY; // real env, set before first import

const keys = await import("../src/server/keys.ts");
const { AUTH_PROVIDER_KEYS, CROWLLM_PROVIDER, isProviderEnvVar } = await import("../src/core/auth-keys.ts");

after(() => {
	delete process.env.CROWLLM_API_KEY;
	delete process.env.LH_AUTH_FILE;
	fs.rmSync(TMP, { recursive: true, force: true });
});

describe("CrowLLM keys", () => {
	it("real env wins over auth.json for keyValue and providerKeyPresent", () => {
		assert.equal(CROWLLM_PROVIDER.envVar, "CROWLLM_API_KEY");
		assert.equal(keys.keyValue("CROWLLM_API_KEY"), ENV_KEY);
		assert.equal(keys.providerKeyPresent("crowllm"), true);
	});

	it("CROWLLM_API_KEY is writable via the generic provider guard", () => {
		assert.equal(keys.isWritableAuthKey("CROWLLM_API_KEY"), true);
		assert.equal(isProviderEnvVar("CROWLLM_API_KEY"), true);
		assert.equal(keys.saveKey("CROWLLM_API_KEY", " short ").ok, false, "generic guard rejects short pastes");
	});

	it("the status row is masked, env-sourced and never carries the plaintext", () => {
		const row = keys.keyStatuses().find((s) => s.id === "CROWLLM_API_KEY");
		assert.ok(row, "a CrowLLM row exists");
		assert.equal(row.present, true);
		assert.equal(row.source, "env");
		assert.equal(row.shadowedByEnv, true);
		assert.ok(row.masked, "masked suffix present");
		const serialized = JSON.stringify(row);
		assert.ok(!serialized.includes(ENV_KEY), "live env value is never returned");
		assert.ok(!serialized.includes(FILE_KEY), "shadowed file value is never returned");
	});

	it("saving/deleting the shadowed file copy never disturbs the real env", () => {
		const saved = keys.saveKey("CROWLLM_API_KEY", "crowllm-new-file-value");
		assert.equal(saved.ok, true);
		assert.equal(keys.keyValue("CROWLLM_API_KEY"), ENV_KEY, "env still wins");
		keys.deleteKey("CROWLLM_API_KEY");
		assert.equal(keys.providerKeyPresent("crowllm"), true, "env-owned key survives a file delete");
	});

	it("is NOT added to AUTH_PROVIDER_KEYS (the pi-ai no-drift pin still holds)", () => {
		assert.equal(AUTH_PROVIDER_KEYS.some((p) => p.id === "crowllm" || p.envVar === "CROWLLM_API_KEY"), false);
		assert.equal(AUTH_PROVIDER_KEYS.find((p) => p.id === "openrouter")?.envVar, "OPENROUTER_API_KEY");
	});
});
