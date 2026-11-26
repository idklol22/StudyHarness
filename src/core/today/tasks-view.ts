/**
 * T65: pure Today task-card helpers — headings and the immutable group
 * reducers used for optimistic adds/ticks. All dates are local `YYYY-MM-DD`
 * keys; nothing here touches IO or mutates the API's group arrays.
 */
import { addDays, parseDateISO } from "./date.ts";
import type { TodayGroup, TodayTaskView } from "./model.ts";

const WEEKDAYS = [
	"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
] as const;
const MONTHS = [
	"January", "February", "March", "April", "May", "June",
	"July", "August", "September", "October", "November", "December",
] as const;

const upper = (value: string): string => value.toUpperCase();
const weekday = (date: Date): string => upper(WEEKDAYS[date.getDay()] ?? "");
const month = (date: Date): string => MONTHS[date.getMonth()] ?? "";

/** The card's kicker: today, tomorrow, or a full local date. */
export function taskHeading(date: string, today: string): string {
	const at = parseDateISO(date);
	if (date === today) return `TODAY, ${weekday(at)}`;
	// The big title under this label already shows the day and month, so the
	// label only adds what the title lacks: the relative day and the weekday.
	if (date === addDays(today, 1)) return `TOMORROW, ${weekday(at)}`;
	if (date === addDays(today, -1)) return `YESTERDAY, ${weekday(at)}`;
	return weekday(at);
}

/** The card's title: local day and full month, no year. */
export function formatLongDate(date: string): string {
	const at = parseDateISO(date);
	return `${at.getDate()} ${month(at)}`;
}

/** Fields an optimistic tick may change. Other task fields stay untouched. */
export type TaskPatch = Partial<Pick<TodayTaskView, "title" | "done" | "time" | "meta">>;

/** Every view task in a day, including done ones. */
export function countTasks(groups: readonly TodayGroup[]): number {
	return groups.reduce((sum, group) => sum + group.tasks.length, 0);
}

/** Done is counted from the view tasks, never from a server-supplied total. */
export function countDone(groups: readonly TodayGroup[]): number {
	return groups.reduce((sum, group) => sum + group.tasks.filter((task) => task.done).length, 0);
}

/**
 * View-only: drop API groups with no tasks, keeping the same groups in the
 * same order with identical group/task object identity. No sorting, renaming,
 * recolouring or task changes. Counts read the unfiltered rows so retained
 * done tasks still count.
 */
export function visibleTaskGroups(groups: readonly TodayGroup[]): TodayGroup[] {
	return groups.filter((group) => group.tasks.length > 0);
}

/**
 * Apply a patch to one task id, leaving every other task (and group) as it
 * was. Used both for the optimistic tick and for its by-id rollback.
 */
export function applyTaskPatch(groups: readonly TodayGroup[], id: string, patch: TaskPatch): TodayGroup[] {
	return groups.map((group) => {
		if (!group.tasks.some((task) => task.id === id)) return group;
		return {
			...group,
			tasks: group.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
		};
	});
}

function insertInto(groups: readonly TodayGroup[], categoryId: string | null, task: TodayTaskView): TodayGroup[] {
	return groups.map((group) =>
		group.categoryId === categoryId ? { ...group, tasks: [...group.tasks, task] } : group);
}

/**
 * Append an optimistic task to the API's Uncategorized group, at the end.
 * Groups are never re-sorted and a missing group is never invented.
 */
export function insertTaskView(groups: readonly TodayGroup[], task: TodayTaskView): TodayGroup[] {
	return insertInto(groups, null, task);
}

/** Replace a task by id in its existing position, without reordering the day. */
export function replaceTaskView(groups: readonly TodayGroup[], id: string, task: TodayTaskView): TodayGroup[] {
	return groups.map((group) => {
		const index = group.tasks.findIndex((candidate) => candidate.id === id);
		if (index < 0) return group;
		const tasks = group.tasks.slice();
		tasks[index] = task;
		return { ...group, tasks };
	});
}

/** Drop one task by id so rollback cannot erase a concurrent add. */
export function removeTaskView(groups: readonly TodayGroup[], id: string): TodayGroup[] {
	return groups.map((group) => {
		if (!group.tasks.some((task) => task.id === id)) return group;
		return { ...group, tasks: group.tasks.filter((task) => task.id !== id) };
	});
}

/** A view the client keeps showing even when the API drops its row (e.g. done). */
export type RetainedTask = { task: TodayTaskView; categoryId: string | null };

/**
 * Fold client-retained views into fresh API groups by id. A row already in the
 * response is replaced in place; otherwise the view is appended to its recorded
 * category, falling back to the API's Uncategorized. No group is ever invented.
 */
export function mergeRetainedTasks(
	groups: readonly TodayGroup[],
	retained: readonly RetainedTask[],
): TodayGroup[] {
	let next: TodayGroup[] = groups.slice();
	for (const { task, categoryId } of retained) {
		if (next.some((group) => group.tasks.some((candidate) => candidate.id === task.id))) {
			next = replaceTaskView(next, task.id, task);
			continue;
		}
		const target = next.find((group) => group.categoryId === categoryId)
			?? next.find((group) => group.categoryId === null);
		if (target) next = insertInto(next, target.categoryId, task);
	}
	return next;
}
