/**
 * Local calendar dates for Today. Every date the API exposes is a local
 * `YYYY-MM-DD` key — never `toISOString().slice(0, 10)`, which would move a
 * date across a day boundary outside UTC. Pure, no IO.
 */

const pad = (n: number): string => String(n).padStart(2, "0");

/** Local calendar day of a Date (or now). */
export function localDateISO(date: Date = new Date()): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** True only for a real calendar date in `YYYY-MM-DD` form. */
export function isValidDateISO(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(0);
	date.setHours(0, 0, 0, 0);
	date.setFullYear(year, month - 1, day);
	return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** Parse a local `YYYY-MM-DD` key into local midnight. Callers validate first. */
export function parseDateISO(value: string): Date {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) throw new Error(`Bad local date: ${value}`);
	const date = new Date(0);
	date.setHours(0, 0, 0, 0);
	date.setFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return date;
}

/** Shift a local date by whole days (DST-safe: setDate works on local days). */
export function addDays(value: string, days: number): string {
	const date = parseDateISO(value);
	date.setDate(date.getDate() + days);
	return localDateISO(date);
}

/** Local midnight of the day containing `now`, as epoch milliseconds. */
export function startOfLocalDay(now: Date | number): number {
	const date = typeof now === "number" ? new Date(now) : now;
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * A Study deadline's `due` (local date key or ISO date/time) as a local date
 * key. Null when it cannot be parsed — a malformed deadline is skipped, never
 * given a fabricated date.
 */
export function dateKeyOf(due: unknown): string | null {
	if (isValidDateISO(due)) return due;
	if (typeof due !== "string") return null;
	const parsed = new Date(due);
	return Number.isFinite(parsed.getTime()) ? localDateISO(parsed) : null;
}

/** The 1-based month of a local date key (matching UI month titles). */
export function yearMonthOf(value: string): { year: number; month: number } {
	const date = parseDateISO(value);
	return { year: date.getFullYear(), month: date.getMonth() + 1 };
}
