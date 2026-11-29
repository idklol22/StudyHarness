/**
 * T64 review regression — the cream "today" circle and the header's Today
 * button stay anchored to the real current day. GET /api/today echoes the
 * *requested* date, so navigating to another month must never adopt that
 * echoed date as "today" (which would also make Today's button a no-op).
 *
 * tsx uses the classic JSX transform, so `React` must be a resolvable global.
 * CSS modules cannot be imported by tsx; a node:module load hook stubs them.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { TodayScreen } = await import("../components/today/today-screen.tsx");
const { localDateISO } = await import("../src/core/today/date.ts");
const { firstDayOfAdjacentMonth, monthTitle } = await import("../src/core/today/calendar.ts");

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const titleOf = (date: string) => monthTitle({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
const cellFor = (date: string) => document.querySelector<HTMLElement>(`[data-testid="calendar-cell-${date}"]`);
const isTodayCell = (cell: Element | null) => (cell?.querySelector("span")?.className.includes("bg-foreground") ?? false);
const isSelected = (date: string) => cellFor(date)?.getAttribute("aria-pressed") === "true";
const monthLabel = () => document.querySelector<HTMLElement>('[data-testid="calendar-month-title"]')?.textContent;
async function flush() {
	await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}
async function click(selector: string) {
	await act(async () => {
		document.querySelector(selector)!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await flush();
}

it("navigating to another month keeps the Today target and highlight on the real current day", async () => {
	const realToday = localDateISO();
	const nextMonth = firstDayOfAdjacentMonth(realToday, 1);
	const requested: string[] = [];
	// The rail also fetches /api/today/widget-pictures (no date); only count the
	// dated Today requests when asserting which day was loaded.
	const lastDateRequest = () => requested.filter(Boolean).at(-1);
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const date = new URL(String(input), "http://localhost").searchParams.get("date") ?? "";
		requested.push(date);
		return {
			ok: true,
			json: async () => ({
				date, // the API echoes the requested date — never the real today
				synced: false,
				groups: [],
				month: { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), marks: {} },
				comingUp: [],
				widgets: { readiness: null, cardsDue: null, nextExam: null, continue: null, leastRead: null },
			}),
		} as Response;
	}) as typeof fetch;

	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	try {
		await act(async () => { root.render(<TodayScreen initialConfigured={false} />); });
		await flush();

		assert.equal(monthLabel(), titleOf(realToday));
		assert.equal(isSelected(realToday), true);
		assert.equal(isTodayCell(cellFor(realToday)), true);

		await click('[aria-label="Next month"]');

		assert.equal(lastDateRequest(), nextMonth);
		assert.equal(monthLabel(), titleOf(nextMonth));
		assert.equal(isSelected(nextMonth), true);
		assert.equal(isSelected(realToday), false);
		assert.equal(isTodayCell(cellFor(nextMonth)), false, "the cream circle never follows the selection");
		const highlighted = [...document.querySelectorAll('[data-testid^="calendar-cell-"]')]
			.filter((cell) => isTodayCell(cell))
			.map((cell) => cell.getAttribute("data-date"));
		assert.deepEqual(highlighted, cellFor(realToday) ? [realToday] : []);

		await click('[aria-label="Today"]');

		assert.equal(lastDateRequest(), realToday, "Today reselects the real current day, not the viewed one");
		assert.equal(monthLabel(), titleOf(realToday));
		assert.equal(isSelected(realToday), true);
		assert.equal(isTodayCell(cellFor(realToday)), true);
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
		globalThis.fetch = originalFetch;
	}
});
