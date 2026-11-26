/**
 * T64: pure Monday-first calendar helpers for Today. Every date is a local
 * `YYYY-MM-DD` key — never `Date.prototype.toISOString().slice(0, 10)`, which
 * drifts outside UTC. No IO and no mutation of the API's month marks.
 */
import { localDateISO, parseDateISO } from "./date.ts";
import type { TodayMarkKind, TodayMonth } from "./model.ts";

export type CalendarCell = {
	date: string;
	day: number;
	inMonth: boolean;
	isToday: boolean;
	kinds: TodayMarkKind[];
};

export type CalendarMonth = Pick<TodayMonth, "year" | "month" | "marks">;
export type MonthDirection = -1 | 1 | "prev" | "next";

const MONTH_NAMES = [
	"January", "February", "March", "April", "May", "June",
	"July", "August", "September", "October", "November", "December",
] as const;

/** The fixed dot order. Filtering by it also dedupes and ignores unknown kinds. */
const MARK_ORDER: readonly TodayMarkKind[] = ["task", "deadline", "exam"];
const pad = (n: number): string => String(n).padStart(2, "0");

/** `November 2026` for a 1-based month. */
export function monthTitle(month: { year: number; month: number }): string {
	return `${MONTH_NAMES[month.month - 1] ?? String(month.month)} ${month.year}`;
}

/**
 * Exactly 42 Monday-first cells: leading/trailing days come from the adjacent
 * months, but marks only from the keyed date. `kinds` is a fresh array in the
 * fixed task → deadline → exam order.
 */
export function buildCalendarCells(month: CalendarMonth, todayISO: string): CalendarCell[] {
	const first = parseDateISO(`${month.year}-${pad(month.month)}-01`);
	const cursor = new Date(first.getTime());
	cursor.setDate(1 - ((first.getDay() + 6) % 7)); // Monday-first grid start

	const cells: CalendarCell[] = [];
	for (let index = 0; index < 42; index += 1) {
		const date = localDateISO(cursor);
		const marks = month.marks[date];
		cells.push({
			date,
			day: cursor.getDate(),
			inMonth: cursor.getFullYear() === month.year && cursor.getMonth() === month.month - 1,
			isToday: date === todayISO,
			kinds: MARK_ORDER.filter((kind) => marks?.includes(kind) ?? false),
		});
		cursor.setDate(cursor.getDate() + 1);
	}
	return cells;
}

/**
 * The selected day-of-month in the previous/next month, clamped to that
 * month's last day (31 January → 28/29 February). Both arrows use this so a
 * selected day survives month navigation whenever the target month has it.
 */
export function firstDayOfAdjacentMonth(selected: string, direction: MonthDirection = 1): string {
	const from = parseDateISO(selected);
	const delta = direction === -1 || direction === "prev" ? -1 : 1;
	const target = new Date(0);
	target.setHours(0, 0, 0, 0);
	target.setFullYear(from.getFullYear(), from.getMonth() + delta, 1);

	const lastOfTarget = new Date(0);
	lastOfTarget.setHours(0, 0, 0, 0);
	lastOfTarget.setFullYear(target.getFullYear(), target.getMonth() + 1, 0);

	target.setDate(Math.min(from.getDate(), lastOfTarget.getDate()));
	return localDateISO(target);
}
