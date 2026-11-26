/**
 * T62: pure Today views — category/task ordering and meta, month marks and
 * the Coming up list. Deleted and archived rows never appear; done rows are
 * grouped and marked/counted, but stay out of Coming up.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Deadline, Library } from "../src/core/study/model.ts";
import type { CategoryRow, TaskRow } from "../src/core/today/model.ts";
import { buildMonthMarks, comingUp, groupTasks, taskView } from "../src/core/today/view.ts";

const library: Library = {
	version: 1,
	subjects: [
		{ id: "s1", name: "Physics", createdAt: "2026-01-01T00:00:00.000Z", context: "" },
		{ id: "s2", name: "A very long subject name for meta truncation", createdAt: "2026-01-01T00:00:00.000Z", context: "" },
	],
	topics: [], materials: [],
};

const task = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
	id, title: id, date: "2026-11-26", categoryId: null, parentId: null, seriesId: null,
	order: 0, done: false, completedAt: null, time: null, durationMin: null, rrule: null,
	deadline: false, kind: "general", note: null, createdAt: "2026-11-20T10:00:00.000Z",
	updatedAt: "2026-11-20T10:00:00.000Z", deletedAt: null, ...over,
});

const category = (id: string, name: string, order: number, over: Partial<CategoryRow> = {}): CategoryRow => ({
	id, name, color: `#${id}`, icon: null, order, linkedSubjectId: null, archived: false,
	createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null, ...over,
});

const deadline = (id: string, due: string, kind: Deadline["kind"], over: Partial<Deadline> = {}): Deadline => ({
	id, subjectId: "s1", title: id, due, kind, ...over,
});

describe("groupTasks", () => {
	it("sorts categories by order then name, Uncategorized last", () => {
		const groups = groupTasks([], [
			category("c3", "Zeta", 2),
			category("c2", "Beta", 1),
			category("c1", "Alpha", 1),
			category("arch", "Hidden", 0, { archived: true }),
			category("gone", "Gone", 0, { deletedAt: "2026-11-26T00:00:00.000Z" }),
		], library);
		assert.deepEqual(groups.map((g) => g.categoryId), ["c1", "c2", "c3", null]);
		assert.deepEqual(groups.map((g) => g.name), ["Alpha", "Beta", "Zeta", "Uncategorized"]);
		assert.equal(groups[3]?.color, "");
	});

	it("sorts open tasks before done ones by order, createdAt then id, drops deleted and remaps unknown categories", () => {
		const groups = groupTasks([
			task("z", { order: 2 }),
			task("a", { order: 1, createdAt: "2026-11-22T00:00:00.000Z" }),
			task("b", { order: 1, createdAt: "2026-11-21T00:00:00.000Z" }),
			task("c", { order: 1, createdAt: "2026-11-21T00:00:00.000Z" }),
			task("done", { done: true, completedAt: "2026-11-24T00:00:00.000Z" }),
			task("gone", { deletedAt: "2026-11-24T00:00:00.000Z" }),
			task("missing", { categoryId: "nope", order: 3 }),
			task("cat", { categoryId: "c1" }),
		], [category("c1", "Alpha", 1)], library);
		assert.deepEqual(groups[0]!.tasks.map((t) => t.id), ["cat"]);
		assert.deepEqual(groups[1]!.tasks.map((t) => t.id), ["b", "c", "a", "z", "missing", "done"]);
		assert.equal(groups[1]!.tasks.at(-1)!.done, true, "the done row comes after every open row");
	});

	it("uses the linked subject name for study meta, else time, capped at 28 chars", () => {
		const cats = [
			category("c1", "Alpha", 1, { linkedSubjectId: "s1" }),
			category("c2", "Beta", 2, { linkedSubjectId: "s2" }),
		];
		assert.equal(taskView(task("a", { kind: "study", categoryId: "c1" }), cats, library).meta, "Physics");
		assert.equal(taskView(task("b", { kind: "study", categoryId: "c2" }), cats, library).meta.length, 28);
		assert.equal(taskView(task("c", { kind: "study", categoryId: null }), cats, library).meta, "");
		assert.equal(taskView(task("d", { time: "09:30" }), cats, library).meta, "09:30");
		assert.equal(taskView(task("e"), cats, library).meta, "");
		assert.equal(taskView(task("f", { time: "09:30" }), cats, library).time, "09:30");
	});
});

describe("buildMonthMarks", () => {
	it("adds task/deadline/exam marks, deduped and ordered, only for the local month", () => {
		const month = buildMonthMarks([
			task("a", { date: "2026-11-26", deadline: true }),
			task("b", { date: "2026-11-26" }),
			task("done", { date: "2026-11-26", done: true }),
			task("gone", { date: "2026-11-26", deletedAt: "2026-11-27T00:00:00.000Z" }),
			task("other", { date: "2026-12-01" }),
		], [
			deadline("exam", "2026-11-26T09:00:00.000Z", "exam"),
			deadline("quiz", "2026-11-27", "quiz"),
			deadline("done", "2026-11-28", "exam", { done: true }),
		], 2026, 11);
		assert.equal(month.year, 2026);
		assert.equal(month.month, 11);
		assert.deepEqual(month.marks["2026-11-26"], ["task", "deadline", "exam"]);
		assert.deepEqual(month.marks["2026-11-27"], ["deadline"]);
		assert.equal(month.marks["2026-12-01"], undefined);
		assert.equal(month.marks["2026-11-28"], undefined);
		assert.deepEqual(month.counts, { "2026-11-26": 3 }, "open, flagged and done task rows each count once");
	});
});

describe("comingUp", () => {
	it("takes today..+14 days, sorted by date then title, at most limit items", () => {
		const now = new Date(2026, 10, 26, 12, 0, 0);
		const rows = [
			task("a", { date: "2026-11-26", title: "Zebra" }),
			task("b", { date: "2026-11-26", title: "Apple" }),
			task("c", { date: "2026-12-10" }),
			task("late", { date: "2026-12-11" }),
			task("past", { date: "2026-11-25" }),
			task("done", { date: "2026-11-27", done: true }),
			task("gone", { date: "2026-11-27", deletedAt: "2026-11-26T00:00:00.000Z" }),
		];
		const deadlines = [
			deadline("exam", "2026-11-28T09:00:00.000Z", "exam", { title: "Midterm" }),
			deadline("quiz", "2026-11-29", "quiz", { title: "Quiz" }),
			deadline("done", "2026-11-30", "exam", { title: "Old exam", done: true }),
		];
		const items = comingUp(rows, deadlines, now);
		assert.deepEqual(items.map((item) => [item.date, item.title, item.kind]), [
			["2026-11-26", "Apple", "task"],
			["2026-11-26", "Zebra", "task"],
			["2026-11-28", "Midterm", "exam"],
			["2026-11-29", "Quiz", "deadline"],
			["2026-12-10", "c", "task"],
		]);
		assert.deepEqual(comingUp(rows, deadlines, now, 2), items.slice(0, 2));
	});
});
