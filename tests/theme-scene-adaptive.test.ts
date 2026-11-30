/** T166 — the adaptive-quality policy used by the live scene loop.
 *  Pure state machine; no DOM or frame clock needed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSceneQuality } from "../components/theme-scene-quality.ts";

describe("theme scene adaptive quality", () => {
	it("starts at full quality and ignores a single hiccup", () => {
		const q = createSceneQuality({ dropAfter: 5, restoreAfter: 4 });
		assert.equal(q.scale, 1);
		assert.equal(q.level, 0);
		assert.equal(q.sample(200), false, "one long frame never downgrades the picture");
		assert.equal(q.scale, 1);
	});

	it("lowers the backing resolution after sustained over-budget frames", () => {
		const q = createSceneQuality({ dropAfter: 3, restoreAfter: 3, levels: [1, 1.5, 2] });
		for (let i = 0; i < 2; i++) assert.equal(q.sample(30), false);
		assert.equal(q.sample(30), true);
		assert.equal(q.scale, 1.5);
		for (let i = 0; i < 3; i++) q.sample(30);
		assert.equal(q.scale, 2, "a second run steps down again");
		for (let i = 0; i < 10; i++) q.sample(30);
		assert.equal(q.scale, 2, "never goes past the lowest level");
	});

	it("restores full quality after sustained cheap frames", () => {
		const q = createSceneQuality({ dropAfter: 3, restoreAfter: 3, levels: [1, 1.5, 2] });
		for (let i = 0; i < 6; i++) q.sample(30);
		assert.equal(q.scale, 2);
		for (let i = 0; i < 2; i++) assert.equal(q.sample(6), false);
		assert.equal(q.sample(6), true);
		assert.equal(q.scale, 1.5);
		for (let i = 0; i < 3; i++) q.sample(6);
		assert.equal(q.scale, 1, "full quality is restored");
		assert.equal(q.sample(6), false, "and stays there");
	});

	it("treats an interleaved cheap frame as a reset", () => {
		const q = createSceneQuality({ dropAfter: 3, restoreAfter: 3, levels: [1, 1.5, 2] });
		q.sample(30); q.sample(30); q.sample(6);
		q.sample(30); q.sample(30); q.sample(6);
		assert.equal(q.scale, 1, "two short runs do not degrade the picture");
	});

	it("ignores non-finite samples and resets on demand", () => {
		const q = createSceneQuality({ dropAfter: 1, levels: [1, 1.5, 2] });
		q.sample(100);
		assert.equal(q.scale, 1.5);
		assert.equal(q.sample(Number.NaN), false);
		assert.equal(q.sample(-2), false);
		q.reset();
		assert.equal(q.scale, 1);
	});
});
