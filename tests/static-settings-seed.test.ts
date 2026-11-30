/**
 * 01-T169 review fix 4 — a 200 `{settings: null}` must not wipe saved UI.
 * GET /api/settings returns null on first boot and on file-access errors;
 * only an explicit clear may drop a snapshot.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeSettingsResponse } from "../src/lib/settings-snapshot.ts";

const saved = { version: 1, appearance: { theme: "catppuccin-mocha" } };

describe("settings snapshot seed", () => {
	it("keeps the saved record when the backend answers null", () => {
		for (const response of [null, undefined]) {
			const result = mergeSettingsResponse(response, saved);
			assert.equal(result.update, false);
			assert.equal(result.value, saved);
		}
	});

	it("accepts a real record, and a null only when nothing was saved", () => {
		const next = { version: 1, appearance: { theme: "ivory" } };
		assert.deepEqual(mergeSettingsResponse(next, saved), { update: true, value: next });
		assert.deepEqual(mergeSettingsResponse(null, null), { update: true, value: null });
		assert.deepEqual(mergeSettingsResponse(next, null), { update: true, value: next });
	});
});
