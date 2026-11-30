/** T166 — localStorage persistence writes once per idle burst. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createIdleWriter, type Schedule } from "../lib/idle-write.ts";

/** Manual scheduler: queue() moves the callback into `pending`; run() fires it. */
function manualSchedule() {
	let pending: (() => void) | null = null;
	let cancelled = 0;
	const schedule: Schedule = (run) => {
		pending = run;
		return () => { if (pending === run) { pending = null; cancelled++; } };
	};
	return {
		schedule,
		run() { const run = pending; pending = null; run?.(); },
		get cancelled() { return cancelled; },
		get hasPending() { return pending !== null; },
	};
}

describe("idle-batched persistence", () => {
	it("writes once for a burst of queue() calls, with the newest value", () => {
		const writes: string[] = [];
		const clock = manualSchedule();
		const writer = createIdleWriter<string>((value) => writes.push(value), clock.schedule);
		for (const value of ["a", "ab", "abc", "abcd"]) writer.queue(value);
		assert.equal(writes.length, 0, "nothing is written while the burst is open");
		assert.equal(clock.cancelled, 3, "earlier idle callbacks were replaced");
		clock.run();
		assert.deepEqual(writes, ["abcd"]);
	});

	it("starts a fresh burst after a delivered write", () => {
		const writes: number[] = [];
		const clock = manualSchedule();
		const writer = createIdleWriter<number>((value) => writes.push(value), clock.schedule);
		writer.queue(1); writer.queue(2);
		clock.run();
		writer.queue(3);
		clock.run();
		assert.deepEqual(writes, [2, 3]);
	});

	it("flush() writes a pending value immediately and exactly once", () => {
		const writes: string[] = [];
		const clock = manualSchedule();
		const writer = createIdleWriter<string>((value) => writes.push(value), clock.schedule);
		writer.queue("draft");
		writer.flush();
		writer.flush();
		clock.run();
		assert.deepEqual(writes, ["draft"], "pagehide flush does not duplicate the idle write");
	});

	it("cancel() drops a pending value without writing it", () => {
		const writes: string[] = [];
		const clock = manualSchedule();
		const writer = createIdleWriter<string>((value) => writes.push(value), clock.schedule);
		writer.queue("throw away");
		writer.cancel();
		clock.run();
		assert.deepEqual(writes, []);
	});
});
