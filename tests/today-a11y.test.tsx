/** Screen-reader equivalents for Today's visual state cues. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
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

const { CalendarCard } = await import("../components/today/calendar-card.tsx");
const railSource = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");

function labelFor(selected: string, today: string): string | null {
	const html = renderToStaticMarkup(React.createElement(CalendarCard, {
		month: {
			year: 2026,
			month: 11,
			marks: { "2026-11-29": ["task", "exam"] },
			counts: { "2026-11-29": 3 },
		},
		comingUp: [],
		selected,
		today,
		onSelect: () => {},
	}));
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	return doc.querySelector(`[data-testid="calendar-cell-${today}"]`)?.getAttribute("aria-label") ?? null;
}

it("describes today, selection, planned count and marks in a day button's label", () => {
	assert.equal(labelFor("2026-11-29", "2026-11-29"), "2026-11-29, today, selected, 3 planned, exam");
	assert.equal(labelFor("2026-11-28", "2026-11-29"), "2026-11-29, today, 3 planned, exam");
});

it("moves focus into an empty widget picker", () => {
	assert.match(railSource, /autoFocus=\{hiddenWidgets\.length === 0\}/);
});
