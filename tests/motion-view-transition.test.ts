/** T167 — the View Transitions API seam: opt in when present, no-op otherwise. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasViewTransitions, runViewTransition } from "../lib/view-transition.ts";

interface FakeDocument {
	startViewTransition?: (callback: () => void | Promise<unknown>) => unknown;
}

describe("runViewTransition", () => {
	it("calls startViewTransition and runs the update inside it when supported", () => {
		const calls: string[] = [];
		const doc: FakeDocument = {
			startViewTransition(callback) {
				calls.push("start");
				callback();
				calls.push("settled");
				return { finished: Promise.resolve() };
			},
		};
		assert.equal(hasViewTransitions(doc), true);
		runViewTransition(() => { calls.push("update"); }, doc);
		assert.deepEqual(calls, ["start", "update", "settled"]);
	});

	it("forwards the update's promise so the new snapshot waits for the route commit", () => {
		let release!: () => void;
		const pending = new Promise<void>((resolve) => { release = resolve; });
		let forwarded: unknown;
		const doc: FakeDocument = {
			startViewTransition(callback) {
				forwarded = callback();
				return { finished: pending };
			},
		};
		runViewTransition(() => pending, doc);
		assert.equal(forwarded, pending, "the exact promise is handed to the browser");
		let settled = false;
		void (forwarded as Promise<void>).then(() => { settled = true; });
		release();
		return pending.then(() => assert.equal(settled, true));
	});

	it("runs the update directly when the API is absent", () => {
		const calls: string[] = [];
		const doc: FakeDocument = {};
		assert.equal(hasViewTransitions(doc), false);
		runViewTransition(() => { calls.push("update"); }, doc);
		assert.deepEqual(calls, ["update"]);
	});

	it("falls back silently when the API is missing on the global document", () => {
		const scope = globalThis as { document?: FakeDocument };
		const saved = scope.document;
		scope.document = undefined;
		try {
			let ran = 0;
			runViewTransition(() => { ran += 1; });
			assert.equal(ran, 1);
		} finally {
			scope.document = saved;
		}
	});

	it("a throwing implementation still runs the update exactly once", () => {
		let ran = 0;
		runViewTransition(() => { ran += 1; }, {
			startViewTransition() { throw new Error("unsupported"); },
		});
		assert.equal(ran, 1);
	});

	it("never runs the update twice when start() threw after invoking it", () => {
		let ran = 0;
		runViewTransition(() => { ran += 1; }, {
			startViewTransition(callback) { callback(); throw new Error("late failure"); },
		});
		assert.equal(ran, 1);
	});
});
