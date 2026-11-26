/**
 * T89: done Planner rows stay visible in the groups and contribute to the
 * month's marks and per-day counts; deleted rows and library deadlines do not.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Deadline, Library } from "../src/core/study/model.ts";
import type { CategoryRow, TaskRow } from "../src/core/today/model.ts";
import { buildMonthMarks, groupTasks } from "../src/core/today/view.ts";

const library: Library = {
	version: 1,
	subjects: [{ id: "s1", name: "Physics", createdAt: "2026-01-01T00:00:00.000Z", context: "" }],
	topics: [], materials: [],
};

const task = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
	id, title: id, date: "2026-11-26", categoryId: null, parentId: null, seriesId: null,
	order: 0, done: false, completedAt: null, time: null, durationMin: null, rrule: null,
	deadline: false, kind: "general", note: null, createdAt: "2026-11-20T10:00:00.000Z",
	updatedAt: "2026-11-20T10:00:00.000Z", deletedAt: null, ...over,
});

const category = (id: string, order: number): CategoryRow => ({
	id, name: id, color: `#${id}`, icon: null, order, linkedSubjectId: null, archived: false,
	createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null,
});

const deadline = (id: string, due: string, kind: Deadline["kind"], over: Partial<Deadline> = {}): Deadline => ({
	id, subjectId: "s1", title: id, due, kind, ...over,
});

describe("done rows in groups", () => {
	it("puts every open row before the done rows, in the correct category", () => {
		const groups = groupTasks([
			task("done-cat", { categoryId: "c1", done: true, completedAt: "2026-11-25T00:00:00.000Z" }),
			task("open-cat-late", { categoryId: "c1", order: 2 }),
			task("open-cat-early", { categoryId: "c1", order: 1 }),
			task("done-unknown", { categoryId: "nope", done: true }),
			task("open-unknown", { categoryId: "nope", order: 1 }),
		], [category("c1", 1)], library);

		assert.deepEqual(groups.map((group) => group.categoryId), ["c1", null]);
		assert.deepEqual(groups[0]!.tasks.map((view) => [view.id, view.done]), [
			["open-cat-early", false], ["open-cat-late", false], ["done-cat", true],
		]);
		assert.deepEqual(groups[1]!.tasks.map((view) => [view.id, view.done]), [
			["open-unknown", false], ["done-unknown", true],
		], "an unknown category still falls into Uncategorized");
	});

	it("keeps deleted rows out of the groups", () => {
		const groups = groupTasks([task("gone", { deletedAt: "2026-11-24T00:00:00.000Z" })], [], library);
		assert.equal(groups.length, 1);
		assert.deepEqual(groups[0]!.tasks, []);
	});
});

describe("month marks and counts", () => {
	it("marks and counts a done-only day once, with a deadline mark when flagged", () => {
		const plain = buildMonthMarks([task("solo", {
			done: true, completedAt: "2026-11-26T12:00:00.000Z",
		})], [], 2026, 11);
		assert.deepEqual(plain.marks["2026-11-26"], ["task"]);
		assert.deepEqual(plain.counts, { "2026-11-26": 1 });

		const flagged = buildMonthMarks([task("solo", {
			done: true, completedAt: "2026-11-26T12:00:00.000Z", deadline: true,
		})], [], 2026, 11);
		assert.deepEqual(flagged.marks["2026-11-26"], ["task", "deadline"]);
		assert.deepEqual(flagged.counts, { "2026-11-26": 1 }, "a done deadline counts once");
	});

	it("counts each open/done/flagged task row once and orders marks task, deadline, exam", () => {
		const month = buildMonthMarks([
			task("open"),
			task("open-deadline", { deadline: true }),
			task("done", { done: true, completedAt: "2026-11-26T12:00:00.000Z" }),
			task("done-deadline", { done: true, completedAt: "2026-11-26T13:00:00.000Z", deadline: true }),
		], [deadline("exam", "2026-11-26T09:00:00.000Z", "exam")], 2026, 11);

		assert.deepEqual(month.marks["2026-11-26"], ["task", "deadline", "exam"]);
		assert.equal(month.counts["2026-11-26"], 4);
	});

	it("drops deleted rows from marks and counts", () => {
		const gone = task("gone", { deadline: true, deletedAt: "2026-11-27T00:00:00.000Z" });
		const month = buildMonthMarks([gone], [], 2026, 11);
		assert.equal(month.marks["2026-11-26"], undefined);
		assert.deepEqual(month.counts, {});
	});

	it("ignores task rows and library deadlines outside the shown month", () => {
		const month = buildMonthMarks([
			task("before", { date: "2026-10-31" }),
			task("in", { date: "2026-11-01" }),
			task("after", { date: "2026-12-01", deadline: true }),
		], [
			deadline("in-exam", "2026-11-30T09:00:00.000Z", "exam"),
			deadline("out", "2026-12-01", "quiz"),
		], 2026, 11);

		assert.equal(month.marks["2026-10-31"], undefined);
		assert.equal(month.marks["2026-12-01"], undefined);
		assert.deepEqual(month.marks["2026-11-30"], ["exam"]);
		assert.deepEqual(month.counts, { "2026-11-01": 1 });
	});

	it("lets library deadlines make marks only, never counts", () => {
		const month = buildMonthMarks([], [
			deadline("exam", "2026-11-26T09:00:00.000Z", "exam"),
			deadline("quiz", "2026-11-27", "quiz"),
			deadline("old", "2026-11-28", "exam", { done: true }),
		], 2026, 11);

		assert.deepEqual(month.marks["2026-11-26"], ["exam"]);
		assert.deepEqual(month.marks["2026-11-27"], ["deadline"]);
		assert.equal(month.marks["2026-11-28"], undefined);
		assert.deepEqual(month.counts, {});
	});
});
