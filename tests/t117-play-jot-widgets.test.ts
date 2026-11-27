/**
 * 02-T117 — the three opt-in play/jot tiles. The pure rain helpers are
 * exercised directly; registry, rail wiring and persistence keys are checked
 * from source text / state so a regression cannot quietly drop a tile.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
// tsx compiles the component files with the classic JSX transform.
(globalThis as Record<string, unknown>).React = React;
import { rainIntensity, weekdayRainCounts } from "../src/core/today/widgets.ts";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_REGISTRY,
	packWidgetLayout,
	readWidgetLayout,
	widgetLayoutReducer,
	type WidgetId,
	type WidgetLayoutState,
} from "../src/core/today/widget-layout.ts";

const rail = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../components/today/widget-rail.module.css", import.meta.url), "utf8");
const dinoSource = readFileSync(new URL("../components/today/widgets/dino-widget.tsx", import.meta.url), "utf8");
const notesSource = readFileSync(new URL("../components/today/widgets/notes-widget.tsx", import.meta.url), "utf8");
const rainSource = readFileSync(new URL("../components/today/widgets/rain-widget.tsx", import.meta.url), "utf8");
const ALL_IDS = WIDGET_REGISTRY.map((meta) => meta.id);

/** CSS modules are not loadable by tsx; give each class its own key name. */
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
const { RainWidget } = await import("../components/today/widgets/rain-widget.tsx");

const NEW_METAS = [
	{ id: "dino", label: "Dino game", preview: "Jump the cacti. Space or tap", allowedSizes: ["wide", "big"], defaultSize: "wide", defaultPage: "more", testId: "widget-dino" },
	{ id: "notes", label: "Notes", preview: "A scratchpad saved on this device", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-notes" },
	{ id: "rain", label: "Rain · this week", preview: "Rain intensity from this week's tasks", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "more", testId: "widget-rain" },
] as const;

function idsOf(state: WidgetLayoutState): WidgetId[] {
	return [...state.pages.study, ...state.pages.more, ...state.hidden];
}

/** study, more and hidden are pairwise disjoint and cover the whole registry. */
function assertInvariant(state: WidgetLayoutState): void {
	const ids = idsOf(state);
	assert.equal(ids.length, WIDGET_REGISTRY.length);
	assert.equal(new Set(ids).size, WIDGET_REGISTRY.length);
	assert.deepEqual([...ids].sort(), [...ALL_IDS].sort());
	assert.equal(new Set(state.pages.study).size, state.pages.study.length);
	assert.equal(new Set(state.pages.more).size, state.pages.more.length);
	assert.equal(new Set(state.hidden).size, state.hidden.length);
	for (const id of state.pages.study) {
		assert.equal(state.pages.more.includes(id), false);
		assert.equal(state.hidden.includes(id), false);
	}
	for (const id of state.pages.more) assert.equal(state.hidden.includes(id), false);
}

describe("rainIntensity", () => {
	it("maps counts onto 0..1 with a hard ceiling at five", () => {
		assert.equal(rainIntensity(0), 0);
		assert.equal(rainIntensity(3), 0.6);
		assert.equal(rainIntensity(5), 1);
		assert.equal(rainIntensity(99), 1);
		assert.equal(rainIntensity(-1), 0);
		assert.equal(rainIntensity(Number.NaN), 0);
	});
});

describe("weekdayRainCounts", () => {
	it("returns the ISO week Mon→Sun with a mid-week date", () => {
		// 2026-11-25 is a Wednesday; its week runs 23 Nov … 29 Nov.
		const days = weekdayRainCounts("2026-11-25", {
			"2026-11-23": 2,
			"2026-11-25": 5,
			"2026-11-29": 7,
			"2026-11-30": 9, // outside the week
		});
		assert.deepEqual(days.map((entry) => entry.label), ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);
		assert.deepEqual(days.map((entry) => entry.count), [2, 0, 5, 0, 0, 0, 7]);
		assert.deepEqual(days.map((entry) => entry.intensity), [0.4, 0, 1, 0, 0, 0, 1]);
	});

	it("treats Sunday as day seven and never throws on an invalid date", () => {
		const sunday = weekdayRainCounts("2026-11-29", { "2026-11-23": 1, "2026-11-29": 3 });
		assert.deepEqual(sunday.map((entry) => entry.count), [1, 0, 0, 0, 0, 0, 3]);
		assert.equal(sunday.length, 7);

		for (const bad of ["not a date", "", "2026-02-30", "2026-13-01"]) {
			assert.deepEqual(weekdayRainCounts(bad, { "2026-11-25": 5 }), [
				{ label: "MON", count: 0, intensity: 0 },
				{ label: "TUE", count: 0, intensity: 0 },
				{ label: "WED", count: 0, intensity: 0 },
				{ label: "THU", count: 0, intensity: 0 },
				{ label: "FRI", count: 0, intensity: 0 },
				{ label: "SAT", count: 0, intensity: 0 },
				{ label: "SUN", count: 0, intensity: 0 },
			], bad);
		}
	});
});

describe("play/jot registry", () => {
	it("appends the three metas last and keeps 14 ids on this branch", () => {
		// The spec's 17 assumes 14 pre-existing ids; this branch has 11 (8 + T116's 3).
		assert.equal(WIDGET_REGISTRY.length, 14);
		assert.deepEqual(ALL_IDS.slice(0, 14), [
			"readiness", "flashcards", "nextExam", "map", "continue", "leastRead", "date", "focus",
			"pond", "swirl", "clouds", "dino", "notes", "rain",
		].slice(0, 14));
		assert.deepEqual(ALL_IDS.slice(-3), ["dino", "notes", "rain"]);
		for (const expected of NEW_METAS) {
			const meta = WIDGET_REGISTRY.find((entry) => entry.id === expected.id);
			assert.ok(meta, expected.id);
			assert.deepEqual(meta, { ...expected });
		}
	});

	it("hides the three by default and repairs duplicates into a strict invariant", () => {
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.hidden, ["pond", "swirl", "clouds", "dino", "notes", "rain"]);
		assertInvariant(DEFAULT_WIDGET_LAYOUT);
		assertInvariant(readWidgetLayout(null));

		const repaired = readWidgetLayout(JSON.stringify({
			page: 0,
			pages: {
				study: ["readiness", "readiness", "dino", "notes", "bogus"],
				more: ["rain", "rain", "date"],
			},
			hidden: ["dino", "pond", "focus", "focus"],
			sizes: { dino: "big", notes: "huge" },
		}));
		assert.deepEqual(repaired.pages.study, ["readiness", "dino", "notes"]);
		assert.deepEqual(repaired.pages.more, ["rain", "date"]);
		assert.deepEqual(repaired.sizes, { dino: "big", notes: "wide" });
		assertInvariant(repaired);

		const hidden = widgetLayoutReducer(repaired, { type: "toggle", id: "rain" });
		assert.ok(hidden.hidden.includes("rain"));
		assertInvariant(hidden);
		const back = widgetLayoutReducer(hidden, { type: "toggle", id: "rain" });
		assert.equal(back.pages.more.at(-1), "rain");
		assertInvariant(back);
	});

	it("packs every id and the unchanged visible default set", () => {
		assert.deepEqual(packWidgetLayout(ALL_IDS, {}).map((entry) => [entry.row, entry.col]), [
			[0, 0], [1, 0], [1, 1], [2, 0], [4, 0], [5, 0], [6, 0], [6, 1],
			[7, 0], [8, 0], [9, 0], [10, 0], [11, 0], [8, 1],
		]);
		const visible = [...DEFAULT_WIDGET_LAYOUT.pages.study, ...DEFAULT_WIDGET_LAYOUT.pages.more];
		assert.deepEqual(packWidgetLayout(visible, DEFAULT_WIDGET_LAYOUT.sizes).map((entry) => entry.id), visible);
	});
});

describe("rain label placement", () => {
	it("renders the label row inset by 12px with no CSS-module inset override", () => {
		// A real render (not just source text) proves the utilities land on the
		// label element; the CSS check proves unlayered rules cannot undo them.
		const html = renderToStaticMarkup(React.createElement(RainWidget, { date: "2026-11-25" }));
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		const labelRow = doc.querySelector('div[class*="rainLabel"]');
		assert.ok(labelRow, "the label row rendered");
		assert.ok((labelRow.textContent ?? "").includes("This week"), "the label row holds the heading");
		const classes = (labelRow.getAttribute("class") ?? "").split(/\s+/);
		for (const utility of ["absolute", "left-3", "right-3", "top-3"]) {
			assert.ok(classes.includes(utility), `rendered label keeps ${utility}`);
		}
		// Unlayered CSS-module rules beat Tailwind's @layer utilities, so the
		// module must not declare any positioning on .rainLabel at all.
		const block = css.match(/\.rainLabel\s*\{([^}]*)\}/)?.[1] ?? "";
		assert.ok(block, ".rainLabel is defined in the rail CSS");
		assert.equal(/\b(?:position|inset|top|left|right|bottom)\s*:/.test(block), false,
			".rainLabel leaves positioning to the rendered utilities");
	});
});

describe("play/jot source wiring", () => {
	it("imports and renders each new tile in the rail", () => {
		for (const [file, name] of [
			["dino-widget", "DinoWidget"],
			["notes-widget", "NotesWidget"],
			["rain-widget", "RainWidget"],
		] as const) {
			assert.ok(rail.includes(`./widgets/${file}`), `imports ${file}`);
			assert.ok(rail.includes(name), `renders ${name}`);
		}
		for (const id of ["dino", "notes", "rain"]) {
			assert.ok(rail.includes(`case "${id}"`), `renderBody case ${id}`);
		}
		assert.ok(rail.includes("<RainWidget date={date} />"), "rain receives the rail date");
	});

	it("keeps every widget's styling in the rail CSS module", () => {
		for (const snippet of [".notesArea", ".dinoCanvas", ".rainCanvas", ".rainLabel", "prefers-reduced-motion"]) {
			assert.ok(css.includes(snippet), `rail CSS contains ${snippet}`);
		}
	});

	it("uses the device-local storage keys, key names and debounce from the spec", () => {
		assert.ok(dinoSource.includes("ArrowUp"), "dino handles ArrowUp");
		assert.ok(dinoSource.includes("lh.widget.dino.best"), "dino best score key");
		assert.ok(notesSource.includes("lh.widget.notes"), "notes storage key");
		assert.ok(notesSource.includes("400"), "notes 400ms debounce");
		assert.ok(!dinoSource.includes("lc.") && !notesSource.includes("lc.") && !rainSource.includes("lc."), "no LetCode keys");
		assert.ok(rainSource.includes("/api/today"), "rain reads the existing API");
		assert.ok(rainSource.includes("300000"), "rain refreshes every five minutes");
	});
});
