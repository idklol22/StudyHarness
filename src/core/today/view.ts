/**
 * Today's derived views — pure functions over hub rows and the Study library.
 * Deleted rows (and archived categories) are excluded everywhere; done rows
 * appear in groups and month marks/counts, but not in Coming up.
 */
import type { Deadline, Library } from "../study/model.ts";
import { addDays, dateKeyOf, localDateISO } from "./date.ts";
import type { CategoryRow, TaskRow, TodayComingUp, TodayGroup, TodayMarkKind, TodayMonth, TodayTaskView } from "./model.ts";

const META_MAX = 28;
const pad = (n: number): string => String(n).padStart(2, "0");
const truncate = (text: string): string => (text.length > META_MAX ? text.slice(0, META_MAX) : text);
const notDeleted = (row: TaskRow): boolean => !row.deletedAt;
const live = (row: TaskRow): boolean => notDeleted(row) && !row.done;
const active = (row: CategoryRow): boolean => !row.deletedAt && !row.archived;

/** A single row → the compact task the API/UI uses. */
export function taskView(row: TaskRow, categories: readonly CategoryRow[], library: Library): TodayTaskView {
	let meta = "";
	if (row.kind === "study") {
		const category = categories.find((c) => c.id === row.categoryId && active(c));
		const subjectId = category?.linkedSubjectId;
		if (subjectId) meta = library.subjects.find((s) => s.id === subjectId)?.name ?? "";
	} else if (row.time) {
		meta = row.time;
	}
	return { id: row.id, title: row.title, done: row.done, time: row.time, meta: truncate(meta) };
}

/** Categories by order then name, Uncategorized last; tasks open first, then by order, createdAt, id. */
export function groupTasks(tasks: readonly TaskRow[], categories: readonly CategoryRow[], library: Library): TodayGroup[] {
	const groups: TodayGroup[] = categories
		.filter(active)
		.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
		.map((category) => ({ categoryId: category.id, name: category.name, color: category.color, tasks: [] }));
	groups.push({ categoryId: null, name: "Uncategorized", color: "", tasks: [] });

	const byCategory = new Map<string | null, TodayGroup>(groups.map((group) => [group.categoryId, group]));
	const sorted = tasks.filter(notDeleted).sort((a, b) =>
		(a.done ? 1 : 0) - (b.done ? 1 : 0) || a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
	for (const row of sorted) {
		const key = row.categoryId !== null && byCategory.has(row.categoryId) ? row.categoryId : null;
		byCategory.get(key)!.tasks.push(taskView(row, categories, library));
	}
	return groups;
}

/** Local date marks and task counts for one 1-based month; kinds are deduped and ordered task, deadline, exam. */
export function buildMonthMarks(tasks: readonly TaskRow[], deadlines: readonly Deadline[], year: number, month: number): TodayMonth {
	const prefix = `${year}-${pad(month)}-`;
	const marks: Record<string, TodayMarkKind[]> = {};
	const counts: Record<string, number> = {};
	const add = (key: string | null, kind: TodayMarkKind): void => {
		if (!key || !key.startsWith(prefix)) return;
		const list = marks[key] ?? [];
		if (!list.includes(kind)) list.push(kind);
		marks[key] = list;
	};
	for (const row of tasks) {
		if (!notDeleted(row) || !row.date.startsWith(prefix)) continue;
		add(row.date, "task");
		if (row.deadline) add(row.date, "deadline");
		counts[row.date] = (counts[row.date] ?? 0) + 1;
	}
	for (const deadline of deadlines) {
		if (deadline.done) continue;
		add(dateKeyOf(deadline.due), deadline.kind === "exam" ? "exam" : "deadline");
	}
	// The insertion order above is task → deadline → exam; sort also fixes a
	// hand-made input where an exam arrived before a task's deadline mark.
	for (const list of Object.values(marks)) {
		const rank: Record<TodayMarkKind, number> = { task: 0, deadline: 1, exam: 2 };
		list.sort((a, b) => rank[a] - rank[b]);
	}
	return { year, month, marks, counts };
}

/** Not-done items due today through +14 days, by date then title, at most `limit`. */
export function comingUp(tasks: readonly TaskRow[], deadlines: readonly Deadline[], now: Date | number, limit = 5): TodayComingUp[] {
	const at = typeof now === "number" ? new Date(now) : now;
	const start = localDateISO(at);
	const end = addDays(start, 14);
	const within = (date: string | null): date is string => !!date && date >= start && date <= end;
	const items: TodayComingUp[] = [];
	for (const row of tasks) {
		if (live(row) && within(row.date)) items.push({ date: row.date, title: row.title, kind: "task" });
	}
	for (const deadline of deadlines) {
		if (deadline.done) continue;
		const date = dateKeyOf(deadline.due);
		if (within(date)) items.push({ date, title: deadline.title, kind: deadline.kind === "exam" ? "exam" : "deadline" });
	}
	return items
		.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title))
		.slice(0, Math.max(0, limit));
}
