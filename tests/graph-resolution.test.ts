/** Pure pixel-ratio helpers: range clamping and the first-run device default. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_PIXEL_RATIO_CAP, MAX_PIXEL_RATIO, MIN_PIXEL_RATIO, clampPixelRatio, defaultPixelRatio } from "../components/graph-resolution.ts";

describe("clampPixelRatio", () => {
	it("passes in-range values through", () => {
		for (const v of [0.5, 1, 2]) assert.equal(clampPixelRatio(v), v);
	});

	it("clamps out-of-range values to [0.5, 2]", () => {
		assert.equal(clampPixelRatio(0.1), 0.5);
		assert.equal(clampPixelRatio(3), 2);
	});

	it("maps non-finite values to 1", () => {
		assert.equal(clampPixelRatio(Number.NaN), 1);
		assert.equal(clampPixelRatio(Number.POSITIVE_INFINITY), 1);
		assert.equal(clampPixelRatio(Number.NEGATIVE_INFINITY), 1);
	});
});

describe("defaultPixelRatio", () => {
	it("follows the device ratio up to the 1.5 cap", () => {
		assert.equal(defaultPixelRatio(0.75), 0.75);
		assert.equal(defaultPixelRatio(1), 1);
		assert.equal(defaultPixelRatio(1.5), 1.5);
		assert.equal(defaultPixelRatio(2), 1.5);
		assert.equal(defaultPixelRatio(3), 1.5);
	});

	it("floors low ratios and maps non-finite values to 1", () => {
		assert.equal(defaultPixelRatio(0.1), 0.5);
		assert.equal(defaultPixelRatio(Number.NaN), 1);
		assert.equal(defaultPixelRatio(Number.POSITIVE_INFINITY), 1);
		assert.equal(defaultPixelRatio(Number.NEGATIVE_INFINITY), 1);
	});
});

describe("pixel-ratio invariants", () => {
	it("order the constants and keep defaults inside the slider range", () => {
		assert.ok(MIN_PIXEL_RATIO < DEFAULT_PIXEL_RATIO_CAP);
		assert.ok(DEFAULT_PIXEL_RATIO_CAP < MAX_PIXEL_RATIO);
		for (const dpr of [0.1, 0.75, 1, 1.5, 2, 3]) {
			const d = defaultPixelRatio(dpr);
			assert.ok(MIN_PIXEL_RATIO <= d && d <= MAX_PIXEL_RATIO, `${dpr} → ${d}`);
		}
	});

	it("clamping is idempotent", () => {
		for (const v of [0.1, 0.5, 0.75, 1, 1.5, 2, 3]) {
			const once = clampPixelRatio(v);
			assert.equal(clampPixelRatio(once), once);
		}
	});

	it("clamping is monotonic for ascending inputs", () => {
		const out = [0.1, 0.5, 0.75, 1, 1.5, 2, 3].map(clampPixelRatio);
		for (let i = 1; i < out.length; i++) assert.ok(out[i - 1]! <= out[i]!);
	});
});
