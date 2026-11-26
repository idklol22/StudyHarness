/**
 * T64: the pure Today calendar grid. 42 local `YYYY-MM-DD` cells, Monday-first,
 * with adjacent-month days, deduped/ordered dots and arrow day clamping.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCalendarCells, firstDayOfAdjacentMonth, monthTitle } from "../src/core/today/calendar.ts";
import type { TodayMarkKind, TodayMonth } from "../src/core/today/model.ts";

const month = (year: number, number: number, marks: Record<string, TodayMarkKind[]> = {}): TodayMonth => ({
	year, month: number, marks, counts: {},
});

describe("buildCalendarCells", () => {
	it("returns exactly 42 cells, Monday-first, with adjacent-month days", () => {
		const cells = buildCalendarCells(month(2026, 11), "2026-11-26");
		assert.equal(cells.length, 42);
		assert.equal(cells[0]?.date, "2026-10-26"); // Mon before Sun 1 Nov
		assert.equal(cells[0]?.day, 26);
		assert.equal(cells[0]?.inMonth, false);
		assert.equal(cells[41]?.date, "2026-12-06");
		assert.equal(cells[41]?.inMonth, false);
		assert.equal(cells.filter((cell) => cell.inMonth).length, 30);
		assert.deepEqual(cells.slice(0, 3).map((cell) => cell.date), ["2026-10-26", "2026-10-27", "2026-10-28"]);
		assert.deepEqual(cells.slice(36).map((cell) => cell.date), [
			"2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
		]);
	});

	it("handles leap February and the last day of the month", () => {
		const cells = buildCalendarCells(month(2024, 2), "2024-02-29");
		assert.equal(cells.length, 42);
		assert.equal(cells.filter((cell) => cell.inMonth).length, 29);
		assert.equal(cells[31]?.date, "2024-02-29");
		assert.equal(cells[31]?.day, 29);
		assert.equal(cells[31]?.inMonth, true);
		assert.equal(cells[32]?.date, "2024-03-01");
		assert.equal(cells[32]?.inMonth, false);
		// A non-leap February has only 28 in-month cells.
		assert.equal(buildCalendarCells(month(2026, 2), "2026-02-14").filter((cell) => cell.inMonth).length, 28);
	});

	it("flags today by exact local key, and a selected key matches one cell", () => {
		const cells = buildCalendarCells(month(2026, 11), "2026-11-26");
		assert.deepEqual(cells.filter((cell) => cell.isToday).map((cell) => cell.date), ["2026-11-26"]);
		assert.equal(buildCalendarCells(month(2026, 11), "2027-01-01").some((cell) => cell.isToday), false);
		const selected = "2026-10-28"; // an adjacent-month cell is still selectable
		assert.deepEqual(cells.filter((cell) => cell.date === selected).map((cell) => cell.inMonth), [false]);
	});

	it("reads marks only from each cell's key, deduped and in fixed order, without mutating input", () => {
		const marks: Record<string, TodayMarkKind[]> = {
			"2026-11-26": ["exam", "task", "deadline", "task", "bogus"] as unknown as TodayMarkKind[],
			"2026-10-28": ["deadline"],
		};
		const before = structuredClone(marks);
		const cells = buildCalendarCells(month(2026, 11, marks), "2026-11-26");
		const byDate = new Map(cells.map((cell) => [cell.date, cell]));
		assert.deepEqual(byDate.get("2026-11-26")?.kinds, ["task", "deadline", "exam"]);
		assert.deepEqual(byDate.get("2026-10-28")?.kinds, ["deadline"]);
		assert.deepEqual(byDate.get("2026-11-25")?.kinds, []);
		assert.deepEqual(marks, before);
	});
});

describe("monthTitle", () => {
	it("uses the English month name and the 4-digit year", () => {
		assert.equal(monthTitle({ year: 2026, month: 11 }), "November 2026");
		assert.equal(monthTitle({ year: 2024, month: 2 }), "February 2024");
		assert.equal(monthTitle({ year: 2027, month: 1 }), "January 2027");
	});
});

describe("firstDayOfAdjacentMonth", () => {
	it("keeps the selected day-of-month when the target month has it", () => {
		assert.equal(firstDayOfAdjacentMonth("2026-11-26", 1), "2026-12-26");
		assert.equal(firstDayOfAdjacentMonth("2026-11-26", -1), "2026-10-26");
		assert.equal(firstDayOfAdjacentMonth("2026-12-15", 1), "2027-01-15");
		assert.equal(firstDayOfAdjacentMonth("2027-01-15", -1), "2026-12-15");
	});

	it("clamps a 31st to February's last day, including leap years, and short months", () => {
		assert.equal(firstDayOfAdjacentMonth("2026-01-31", 1), "2026-02-28");
		assert.equal(firstDayOfAdjacentMonth("2024-01-31", 1), "2024-02-29");
		assert.equal(firstDayOfAdjacentMonth("2026-03-31", -1), "2026-02-28");
		assert.equal(firstDayOfAdjacentMonth("2026-03-31", 1), "2026-04-30");
		assert.equal(firstDayOfAdjacentMonth("2026-01-31"), "2026-02-28");
		assert.equal(firstDayOfAdjacentMonth("2026-01-31", "next"), "2026-02-28");
		assert.equal(firstDayOfAdjacentMonth("2026-03-31", "prev"), "2026-02-28");
	});
});
