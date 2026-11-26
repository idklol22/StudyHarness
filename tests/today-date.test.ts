/**
 * T62: Today's local calendar helpers. Dates are local YYYY-MM-DD keys —
 * never toISOString().slice(0, 10), which drifts outside UTC.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, dateKeyOf, isValidDateISO, localDateISO, parseDateISO, startOfLocalDay, yearMonthOf } from "../src/core/today/date.ts";

describe("localDateISO", () => {
	it("uses local calendar fields even late at night", () => {
		assert.equal(localDateISO(new Date(2026, 10, 26, 23, 30, 15)), "2026-11-26");
		assert.equal(localDateISO(new Date(2026, 0, 1, 0, 5)), "2026-01-01");
	});

	it("accepts only real YYYY-MM-DD dates", () => {
		for (const good of ["2026-11-26", "2024-02-29", "2026-12-31", "0001-01-01"]) {
			assert.equal(isValidDateISO(good), true, good);
		}
		for (const bad of ["", "20-11-2026", "2026-2-03", "2026-02-30", "2026-13-01", "2026-00-10", "2026-11-26T00:00:00Z", 42, null, undefined, {}]) {
			assert.equal(isValidDateISO(bad), false, JSON.stringify(bad));
		}
	});
});

describe("local date arithmetic", () => {
	it("adds days across month, year and leap-day boundaries", () => {
		assert.equal(addDays("2026-12-31", 1), "2027-01-01");
		assert.equal(addDays("2024-02-28", 1), "2024-02-29");
		assert.equal(addDays("2026-11-26", 14), "2026-12-10");
		assert.equal(addDays("2026-03-01", -1), "2026-02-28");
	});

	it("parses a key into local midnight and reads back its 1-based month", () => {
		const date = parseDateISO("2026-11-26");
		assert.equal(date.getFullYear(), 2026);
		assert.equal(date.getMonth(), 10);
		assert.equal(date.getDate(), 26);
		assert.equal(date.getHours(), 0);
		assert.deepEqual(yearMonthOf("2026-11-26"), { year: 2026, month: 11 });
		assert.equal(startOfLocalDay(new Date(2026, 10, 26, 15, 42)), new Date(2026, 10, 26, 0, 0, 0, 0).getTime());
	});

	it("maps a deadline's due to a local date key, or null when unreadable", () => {
		assert.equal(dateKeyOf("2026-11-26"), "2026-11-26");
		assert.equal(dateKeyOf(new Date(2026, 10, 26, 12, 0).toISOString()), "2026-11-26");
		assert.equal(dateKeyOf("not a date"), null);
		assert.equal(dateKeyOf(null), null);
	});
});
