import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDocCache, placeholderSizes, windowPages, retryRead } from "../lib/pdf-virtual.ts";
import { zoomAnchorOffset } from "../lib/reader-zoom.ts";

describe("pdf virtualization window", () => {
	it("keeps visible pages +/-1, clamped", () => {
		assert.deepEqual([...windowPages([1], 10)].sort((a, b) => a - b), [1, 2]);
		assert.deepEqual([...windowPages([5, 6], 10)].sort((a, b) => a - b), [4, 5, 6, 7]);
		assert.deepEqual([...windowPages([10], 10)].sort((a, b) => a - b), [9, 10]);
	});
	it("is empty when nothing is visible (hidden tab) and ignores bad pages", () => {
		assert.equal(windowPages([], 10).size, 0);
		assert.equal(windowPages([0, 11, 1.5], 10).size, 0);
	});
	it("placeholders use first-page aspect until measured", () => {
		const s = placeholderSizes(3, { width: 10, height: 20 }, new Map([[2, { width: 30, height: 40 }]]));
		assert.deepEqual(s, [{ width: 10, height: 20 }, { width: 30, height: 40 }, { width: 10, height: 20 }]);
	});
});

describe("zoom anchoring", () => {
	it("keeps the point under the cursor fixed", () => {
		const off = zoomAnchorOffset(100, 50, 1, 2);
		assert.equal((100 + 50) / 1, (off + 50) / 2);
	});
});

describe("pdf doc cache", () => {
	it("shares one open per key and destroys after the last release", async () => {
		let opened = 0, destroyed = 0;
		const cache = createDocCache<number>(() => { opened++; return { promise: Promise.resolve(1), destroy() { destroyed++; } }; }, 5);
		const a = cache.acquire("m"), b = cache.acquire("m");
		assert.equal(opened, 1);
		a.release(); a.release();
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(destroyed, 0, "still held by the second tab");
		b.release();
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(destroyed, 1);
		cache.acquire("m");
		assert.equal(opened, 2);
	});
	it("reopening within the idle window reuses the doc", () => {
		let opened = 0;
		const cache = createDocCache<number>(() => { opened++; return { promise: Promise.resolve(1), destroy() {} }; }, 1000);
		cache.acquire("m").release();
		cache.acquire("m");
		assert.equal(opened, 1);
	});
});

describe("retryRead", () => {
	it("recovers from failed range reads and stops when told to", async () => {
		let calls = 0;
		const flaky = async () => { if (++calls < 4) throw new Error("range failed"); return calls; };
		assert.equal(await retryRead(flaky, () => false, 1), 4);
		calls = 0;
		await assert.rejects(retryRead(flaky, (failures) => failures >= 2, 1), /range failed/);
		assert.equal(calls, 2);
	});
});
