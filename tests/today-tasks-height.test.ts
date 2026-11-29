/** T72 — the Today grid hands its height to the tasks card, and only the
 *  grouped list scrolls (the stacked one-column mode scrolls the page). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../components/today/today.module.css", import.meta.url), "utf8");

function rule(selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`));
	assert.ok(match, `missing CSS rule: ${selector}`);
	return match[1]!;
}

describe("Today task list height", () => {
	it("gives the grid one full-height row and keeps page scrolling off", () => {
		const grid = rule(".grid");
		assert.match(grid, /grid-template-rows:\s*minmax\(0,\s*1fr\)/);
		assert.match(grid, /overflow-y:\s*hidden/);
	});

	it("passes height through the tasks slot and scrolls only the list", () => {
		assert.match(rule(".tasks"), /display:\s*flex/);
		assert.match(rule(".taskList"), /overflow-y:\s*auto/);
	});

	it("keeps the calendar reachable when the month grid is taller than the slot", () => {
		const calendar = rule(".calendar");
		assert.match(calendar, /min-height:\s*0/);
		assert.match(calendar, /overflow-y:\s*auto/);
	});

	it("lets the stacked one-column main grid scroll the page", () => {
		// The grid class is on <main> itself, so a descendant `... .grid`
		// selector never matches and the stacked content would be clipped.
		assert.doesNotMatch(css, /main\[data-layout="one"\]\s+\.grid\s*\{/);
		const oneColumn = rule('.grid[data-layout="one"]');
		assert.match(oneColumn, /grid-template-rows:\s*none/);
		assert.match(oneColumn, /overflow-y:\s*auto/);
	});
});
