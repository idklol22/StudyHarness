/**
 * T70 — the Today grid is sized from the measured main column, not the
 * viewport. These are the exact ladder values, including both boundaries and
 * the degenerate widths a non-layout DOM can report.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { todayLayout, type TodayLayout } from "../src/core/today/layout.ts";

const TASKS_MIN = 420;

type Case = {
	available: number;
	mode: TodayLayout["mode"];
	calendarWidth: number;
	railWidth: number;
	gridTemplateColumns: string;
	railBelow: boolean;
};

const cases: Case[] = [
	{ available: 1200, mode: "three", calendarWidth: 354, railWidth: 348, gridTemplateColumns: "354px minmax(420px, 1fr) 348px", railBelow: false },
	{ available: 1142, mode: "three", calendarWidth: 354, railWidth: 348, gridTemplateColumns: "354px minmax(420px, 1fr) 348px", railBelow: false },
	{ available: 1130, mode: "three", calendarWidth: 354, railWidth: 336, gridTemplateColumns: "354px minmax(420px, 1fr) 336px", railBelow: false },
	{ available: 1090, mode: "three", calendarWidth: 350, railWidth: 300, gridTemplateColumns: "350px minmax(420px, 1fr) 300px", railBelow: false },
	{ available: 1070, mode: "three", calendarWidth: 330, railWidth: 300, gridTemplateColumns: "330px minmax(420px, 1fr) 300px", railBelow: false },
	{ available: 1069, mode: "two", calendarWidth: 354, railWidth: 1069, gridTemplateColumns: "354px minmax(420px, 1fr)", railBelow: true },
	{ available: 900, mode: "two", calendarWidth: 354, railWidth: 900, gridTemplateColumns: "354px minmax(420px, 1fr)", railBelow: true },
	{ available: 784, mode: "two", calendarWidth: 354, railWidth: 784, gridTemplateColumns: "354px minmax(420px, 1fr)", railBelow: true },
	{ available: 783, mode: "one", calendarWidth: 0, railWidth: 783, gridTemplateColumns: "minmax(0, 1fr)", railBelow: true },
	{ available: 0, mode: "one", calendarWidth: 0, railWidth: 0, gridTemplateColumns: "minmax(0, 1fr)", railBelow: true },
	{ available: NaN, mode: "one", calendarWidth: 0, railWidth: 0, gridTemplateColumns: "minmax(0, 1fr)", railBelow: true },
];

describe("todayLayout", () => {
	it("returns the exact ladder at and around every boundary", () => {
		for (const entry of cases) {
			const layout = todayLayout(entry.available);
			assert.equal(layout.mode, entry.mode, `mode at ${entry.available}`);
			assert.equal(layout.calendarWidth, entry.calendarWidth, `calendar at ${entry.available}`);
			assert.equal(layout.railWidth, entry.railWidth, `rail at ${entry.available}`);
			assert.equal(layout.gap, 10, `gap at ${entry.available}`);
			assert.equal(layout.gridTemplateColumns, entry.gridTemplateColumns, `template at ${entry.available}`);
			assert.equal(layout.railBelow, entry.railBelow, `railBelow at ${entry.available}`);
		}
	});

	it("fits calendar, tasks minimum, rail and both gaps inside every three-column width", () => {
		const widths = cases.map((entry) => entry.available);
		for (let available = 1092; available <= 1600; available += 1) widths.push(available);
		for (const available of widths) {
			const layout = todayLayout(available);
			if (layout.mode !== "three") continue;
			const A = Number.isFinite(available) && available > 0 ? available : 0;
			const sum = layout.calendarWidth + TASKS_MIN + layout.railWidth + 2 * layout.gap;
			assert.ok(sum <= A, `${available}: ${sum} > ${A}`);
		}
	});

	it("matches the template to the mode and only drops the rail in two/one", () => {
		const widths = [NaN, 0, -40, 783, 784, 900, 1069, 1070, 1090, 1130, 1141, 1142, 1200, 1600];
		for (const available of widths) {
			const layout = todayLayout(available);
			const expected = layout.mode === "three"
				? `${layout.calendarWidth}px minmax(420px, 1fr) ${layout.railWidth}px`
				: layout.mode === "two"
					? "354px minmax(420px, 1fr)"
					: "minmax(0, 1fr)";
			assert.equal(layout.gridTemplateColumns, expected, `template at ${available}`);
			assert.equal(layout.railBelow, layout.mode !== "three", `railBelow at ${available}`);
		}
	});
});
