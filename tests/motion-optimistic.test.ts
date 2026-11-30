/** T167 — optimistic actions paint first, reconcile later, roll back on error. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyOptimistic, type ToastDetail } from "../lib/optimistic.ts";

describe("applyOptimistic", () => {
	it("applies the optimistic value synchronously, before the write settles", async () => {
		let release!: (value: string) => void;
		const pending = new Promise<string>((resolve) => { release = resolve; });
		const seen: string[] = [];
		const result = applyOptimistic({
			current: "before",
			optimistic: "after",
			action: () => pending,
			onApply: (value) => seen.push(value),
		});
		assert.deepEqual(seen, ["after"], "the learner sees the result on this tick");
		release("server");
		assert.deepEqual(await result, { value: "server", committed: true });
	});

	it("supports a producer of the next value", async () => {
		const seen: number[] = [];
		const result = await applyOptimistic<number>({
			current: 2,
			optimistic: (current) => current + 1,
			action: async () => 3,
			onApply: (value) => seen.push(value),
		});
		assert.deepEqual(seen, [3]);
		assert.equal(result.value, 3);
	});

	it("commits the server's value, not the optimistic guess", async () => {
		const commits: string[] = [];
		const result = await applyOptimistic({
			current: "old",
			optimistic: "guess",
			action: async () => "canonical",
			onCommit: (value) => commits.push(value),
		});
		assert.deepEqual(commits, ["canonical"]);
		assert.equal(result.value, "canonical");
	});

	it("rolls back and emits one error toast when the write rejects", async () => {
		const events: ToastDetail[] = [];
		const rolled: string[] = [];
		const result = await applyOptimistic({
			current: "saved",
			optimistic: "unsaved",
			action: async () => { throw new Error("offline"); },
			onApply: () => {},
			onRollback: (value) => rolled.push(value),
			emit: (detail) => events.push(detail),
		});
		assert.deepEqual(rolled, ["saved"]);
		assert.deepEqual(events, [{ message: "Could not save changes. Your edit was reverted.", tone: "error" }]);
		assert.equal(result.committed, false);
		assert.equal(result.value, "saved");
	});

	it("accepts a custom toast message factory and never rejects", async () => {
		const events: string[] = [];
		const result = await applyOptimistic({
			current: 1,
			optimistic: 2,
			action: async () => { throw new Error("nope"); },
			toastMessage: (error) => `Failed: ${(error as Error).message}`,
			emit: ({ message }) => events.push(message),
		});
		assert.deepEqual(events, ["Failed: nope"]);
		assert.equal(result.committed, false);
	});
});
