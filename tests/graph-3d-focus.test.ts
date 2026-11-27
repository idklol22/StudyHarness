/** Pure click-to-focus decisions: focus → open sequencing (no DOM, no WebGL). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FOCUS_MIN_RATIO, focusAction, subjectActivation, type FocusKind } from "../src/core/graph-3d-focus.ts";

describe("focusAction", () => {
	it("focuses a subject that is not already focused", () => {
		assert.equal(focusAction(null, "s1", false), "focus");
	});

	it("opens the same, still-focused subject on a second click", () => {
		assert.equal(focusAction("s1", "s1", false), "open");
	});

	it("focuses a different subject rather than opening it", () => {
		assert.equal(focusAction("s1", "s2", false), "focus");
	});

	it("opens on a double-click, even with nothing focused", () => {
		assert.equal(focusAction(null, "s1", true), "open");
	});

	it("a double-click on the focused subject still opens", () => {
		assert.equal(focusAction("s1", "s1", true), "open");
	});

	it("after a clear, the same id focuses again", () => {
		assert.equal(focusAction("s1", "s1", false), "open");
		assert.equal(focusAction(null, "s1", false), "focus");
		assert.equal(focusAction("s1", "s1", false), "open");
		assert.equal(focusAction(null, "s1", false), "focus");
	});

	it("works for topics and ideas too (canonical id is always a string)", () => {
		assert.equal(focusAction(null, "t1", false), "focus");
		assert.equal(focusAction("t1", "t1", false), "open");
		assert.equal(focusAction("t1", "t2", false), "focus");
		assert.equal(focusAction(null, "i1", false), "focus");
		assert.equal(focusAction("i1", "i1", false), "open");
	});
});

describe("subjectActivation (T122)", () => {
	it("focuses a subject that is not focused yet", () => {
		assert.equal(subjectActivation(null, "s1", false), "focus");
	});

	it("opens the same, still-focused subject on the second click", () => {
		assert.equal(subjectActivation("s1", "s1", false), "open");
	});

	it("focuses a different subject even while another one is focused", () => {
		assert.equal(subjectActivation("s1", "s2", false), "focus");
	});

	it("opens on a double-click, even with nothing focused", () => {
		assert.equal(subjectActivation(null, "s1", true), "open");
	});

	it("a double-click on the focused subject still opens", () => {
		assert.equal(subjectActivation("s1", "s1", true), "open");
	});

	it("after a clear, the same id focuses again", () => {
		assert.equal(subjectActivation("s1", "s1", false), "open");
		assert.equal(subjectActivation(null, "s1", false), "focus");
		assert.equal(subjectActivation("s1", "s1", false), "open");
		assert.equal(subjectActivation(null, "s1", false), "focus");
	});
});

describe("FOCUS_MIN_RATIO", () => {
	it("covers the three focusable kinds with the per-kind floor", () => {
		const kinds: FocusKind[] = ["subject", "topic", "idea"];
		assert.deepEqual(kinds.map((k) => FOCUS_MIN_RATIO[k]), [0.45, 0.3, 0.2]);
	});
});
