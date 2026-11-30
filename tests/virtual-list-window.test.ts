/** T166 — long lists mount only the visible slice plus overscan. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { visibleRange, visibleRangeAt } from "../components/virtual-list.tsx";

describe("virtual list window", () => {
	it("starts at the top with overscan", () => {
		assert.deepEqual(visibleRange(500, 32, 0, 320, 4), { start: 0, end: 18 });
	});

	it("moves the window with the scroll offset", () => {
		const range = visibleRange(500, 32, 3200, 320, 4);
		assert.equal(range.start, 96, "100th row minus four overscan");
		assert.equal(range.end, 114);
		assert.ok(range.end - range.start < 100, "far fewer rows than the full list");
	});

	it("clamps at the end and handles empty lists", () => {
		assert.equal(visibleRange(500, 32, 100000, 320, 4).end, 500);
		assert.deepEqual(visibleRange(0, 32, 0, 320), { start: 0, end: 0 });
		assert.deepEqual(visibleRange(10, 0, 0, 320), { start: 0, end: 0 });
	});

	it("windows variable-height rows by their offsets (inline rename row)", () => {
		// Rows 0..3 are 68px; row 4 (rename) is 76px; the rest 68px again.
		const offsets = [0, 68, 136, 204, 272, 348, 416];
		assert.deepEqual(visibleRangeAt(offsets, 0, 204, 1), { start: 0, end: 4 });
		const deep = visibleRangeAt(offsets, 300, 68, 1);
		assert.ok(deep.start <= 4 && deep.end >= 5, "the 76px row stays addressable by index");
		assert.deepEqual(visibleRangeAt([0], 0, 320), { start: 0, end: 0 });
	});
});
