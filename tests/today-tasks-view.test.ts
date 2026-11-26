/**
 * T65: the pure Today task-card helpers. Headings are local-date based and
 * every optimistic reducer is immutable and operates by id, never by index.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TodayGroup, TodayTaskView } from "../src/core/today/model.ts";
import {
	applyTaskPatch,
	countDone,
	countTasks,
	formatLongDate,
	insertTaskView,
	mergeRetainedTasks,
	removeTaskView,
	replaceTaskView,
	taskHeading,
	visibleTaskGroups,
} from "../src/core/today/tasks-view.ts";

const view = (id: string, over: Partial<TodayTaskView> = {}): TodayTaskView => ({
	id, title: id, done: false, time: null, meta: "", ...over,
});

const day = (over: Partial<TodayGroup> = {}): TodayGroup => ({
	categoryId: "c1", name: "Study", color: "var(--color-foreground)", tasks: [view("a"), view("b", { done: true })], ...over,
});

const fixture = (): TodayGroup[] => [
	day(),
	{ categoryId: null, name: "Uncategorized", color: "", tasks: [view("c", { time: "09:30", meta: "09:30" })] },
];

/** Freezing the input makes any accidental in-place write throw. */
function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object") {
		Object.freeze(value);
		for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
	}
	return value;
}

describe("taskHeading", () => {
	it("labels today, tomorrow and any other local day", () => {
		assert.equal(taskHeading("2026-11-26", "2026-11-26"), "TODAY, THURSDAY");
		assert.equal(taskHeading("2026-11-27", "2026-11-26"), "TOMORROW, FRIDAY");
		assert.equal(taskHeading("2026-11-25", "2026-11-26"), "YESTERDAY, WEDNESDAY");
		assert.equal(taskHeading("2026-11-28", "2026-11-26"), "SATURDAY");
		assert.equal(taskHeading("2026-12-01", "2026-11-26"), "TUESDAY");
	});
});

describe("formatLongDate", () => {
	it("formats the local day and full month without a year", () => {
		assert.equal(formatLongDate("2026-11-26"), "26 November");
		assert.equal(formatLongDate("2026-12-01"), "1 December");
	});
});

describe("applyTaskPatch", () => {
	it("toggles only the matching id and leaves the input untouched", () => {
		const input = deepFreeze(fixture());
		const next = applyTaskPatch(input, "b", { done: false });

		assert.equal(next[0]!.tasks[1]!.done, false);
		assert.equal(next[0]!.tasks[0], input[0]!.tasks[0]);
		assert.equal(next[1], input[1]);
		assert.deepEqual(input, fixture());
		assert.equal(input[0]!.tasks[1]!.done, true);
	});

	it("rolls back immutably by id without disturbing a concurrent add", () => {
		const input = deepFreeze(fixture());
		const added = insertTaskView(input, view("temp_1"));
		const ticked = applyTaskPatch(added, "a", { done: true });
		const restored = applyTaskPatch(ticked, "a", { done: false });

		assert.deepEqual(restored, added);
		assert.deepEqual(restored[1]!.tasks.map((task) => task.id), ["c", "temp_1"]);
		assert.deepEqual(input, fixture());
	});
});

describe("insertTaskView", () => {
	it("appends into Uncategorized without mutating or reordering the input", () => {
		const input = deepFreeze(fixture());
		const next = insertTaskView(input, view("temp_1"));

		assert.deepEqual(next.map((group) => group.categoryId), ["c1", null]);
		assert.deepEqual(next[0], input[0]);
		assert.deepEqual(next[1]!.tasks.map((task) => task.id), ["c", "temp_1"]);
		assert.notEqual(next[1], input[1]);
		assert.deepEqual(input, fixture());
	});

	it("never invents an Uncategorized group that the API did not send", () => {
		const input = deepFreeze([day()]);
		assert.deepEqual(insertTaskView(input, view("temp_1")), input);
	});
});

describe("replaceTaskView / removeTaskView", () => {
	it("merges a server task in place and removes only that id", () => {
		const input = deepFreeze(fixture());
		const server = view("temp_1", { title: "Saved", time: null, meta: "" });
		const inserted = insertTaskView(input, view("temp_1"));
		const merged = replaceTaskView(inserted, "temp_1", server);

		assert.deepEqual(merged[1]!.tasks.map((task) => task.id), ["c", "temp_1"]);
		assert.equal(merged[1]!.tasks[1]!.title, "Saved");

		const removed = removeTaskView(merged, "temp_1");
		assert.deepEqual(removed, input);
		assert.deepEqual(input, fixture());
	});
});

describe("mergeRetainedTasks", () => {
	it("reinserts a retained done view into its recorded group immutably", () => {
		const input = deepFreeze(fixture());
		const next = mergeRetainedTasks(input, [{ task: view("c", { done: true }), categoryId: null }]);

		assert.deepEqual(next[1]!.tasks.map((task) => [task.id, task.done]), [["c", true]]);
		assert.equal(next[1]!.tasks.length, 1, "a retained row replaces in place, never duplicates");
		assert.deepEqual(input, fixture(), "the API groups are never mutated");
	});

	it("replaces a row already present by id and falls back to Uncategorized", () => {
		const input = deepFreeze(fixture());
		const next = mergeRetainedTasks(input, [
			{ task: view("a", { done: true }), categoryId: "c1" },
			{ task: view("gone", { done: true }), categoryId: "missing" },
		]);

		assert.deepEqual(next[0]!.tasks.map((task) => [task.id, task.done]), [["a", true], ["b", true]]);
		assert.deepEqual(next[1]!.tasks.map((task) => task.id), ["c", "gone"]);
		assert.equal(countTasks(next), 4);
		assert.equal(countDone(next), 3);
		assert.deepEqual(input, fixture());
	});

	it("never invents a group for a retained task the API did not send", () => {
		const input = deepFreeze([day()]);
		assert.deepEqual(
			mergeRetainedTasks(input, [{ task: view("gone", { done: true }), categoryId: null }]),
			input,
		);
	});
});

describe("visibleTaskGroups", () => {
	it("drops empty groups immutably, keeping order and object identity", () => {
		const input = deepFreeze([
			day(),
			{ categoryId: "empty", name: "Empty", color: "", tasks: [] },
			{ categoryId: null, name: "Uncategorized", color: "", tasks: [view("c")] },
		]);
		const next = visibleTaskGroups(input);

		assert.deepEqual(next.map((group) => group.categoryId), ["c1", null]);
		assert.equal(next[0], input[0], "surviving groups are the same objects");
		assert.equal(next[1], input[2]);
		assert.equal(next[0]!.tasks[0], input[0]!.tasks[0], "tasks are never rebuilt");
		assert.deepEqual(input, [
			day(),
			{ categoryId: "empty", name: "Empty", color: "", tasks: [] },
			{ categoryId: null, name: "Uncategorized", color: "", tasks: [view("c")] },
		]);
	});

	it("returns [] when every group is empty", () => {
		const input = deepFreeze([
			{ categoryId: "a", name: "A", color: "", tasks: [] },
			{ categoryId: null, name: "Uncategorized", color: "", tasks: [] },
		]);
		assert.deepEqual(visibleTaskGroups(input), []);
	});

	it("keeps a group whose only task is done", () => {
		const done = view("z", { done: true });
		const input = deepFreeze([
			{ categoryId: "done", name: "Done", color: "", tasks: [done] },
			{ categoryId: "empty", name: "Empty", color: "", tasks: [] },
		]);
		const next = visibleTaskGroups(input);

		assert.equal(next.length, 1);
		assert.equal(next[0], input[0]);
		assert.equal(next[0]!.tasks[0], done);
		assert.equal(next[0]!.tasks[0]!.done, true);
	});
});

describe("counts", () => {
	it("counts all view tasks and only the done ones", () => {
		const input = fixture();
		assert.equal(countTasks(input), 3);
		assert.equal(countDone(input), 1);
		assert.equal(countDone(applyTaskPatch(input, "a", { done: true })), 2);
		assert.equal(countTasks([]), 0);
		assert.equal(countDone([]), 0);
	});
});
