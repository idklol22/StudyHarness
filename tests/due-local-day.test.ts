import assert from "node:assert/strict";
import { test } from "node:test";
import { daysUntil, relativeDue } from "../src/core/study/overview.ts";

test("a date-only due is a local calendar day in any timezone", () => {
	const now = new Date(2026, 11, 4, 9, 0, 0); // local 4 Dec 09:00
	assert.equal(daysUntil("2026-12-05", now), 1);
	assert.equal(relativeDue("2026-12-04", now), "today");
});
