/**
 * 01-T116 — the three opt-in ambient tiles. The pure seams (colour parsing and
 * the animation decision) are exercised directly; the canvas lifecycle itself
 * is verified from source text so a regression cannot quietly drop an import,
 * a render case or the pixelated/reduced-motion CSS.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseCssColor, type Rgb } from "../src/core/today/widgets.ts";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_REGISTRY,
	packWidgetLayout,
	readWidgetLayout,
	widgetLayoutReducer,
	type WidgetId,
	type WidgetLayoutState,
} from "../src/core/today/widget-layout.ts";
import { shouldAnimate } from "../components/today/widgets/shared.ts";

const rail = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../components/today/widget-rail.module.css", import.meta.url), "utf8");
const ALL_IDS = WIDGET_REGISTRY.map((meta) => meta.id);

const AMBIENT = [
	{ id: "pond", label: "Water clock", preview: "Live water with the time in glass", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-pond" },
	{ id: "swirl", label: "Swirl", preview: "A slow spiral", allowedSizes: ["sq", "wide", "big"], defaultSize: "sq", defaultPage: "more", testId: "widget-swirl" },
	{ id: "clouds", label: "Clouds", preview: "Halftone clouds drifting", allowedSizes: ["wide", "big", "sq"], defaultSize: "wide", defaultPage: "more", testId: "widget-clouds" },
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
	for (const id of state.pages.study) assert.equal(state.pages.more.includes(id), false);
	for (const id of state.pages.study) assert.equal(state.hidden.includes(id), false);
	for (const id of state.pages.more) assert.equal(state.hidden.includes(id), false);
}

describe("parseCssColor", () => {
	const fallback: Rgb = [9, 8, 7];

	it("parses #rrggbb in either case", () => {
		assert.deepEqual(parseCssColor("#1a2b3c", fallback), [26, 43, 60]);
		assert.deepEqual(parseCssColor("#AABBCC", fallback), [170, 187, 204]);
	});

	it("parses rgb() with whitespace and optional spaces", () => {
		assert.deepEqual(parseCssColor("rgb(1, 2, 3)", fallback), [1, 2, 3]);
		assert.deepEqual(parseCssColor("  rgb( 255 , 0 , 128 )  ", fallback), [255, 0, 128]);
		assert.deepEqual(parseCssColor("RGB(4,5,6)", fallback), [4, 5, 6]);
	});

	it("clamps channels into bytes", () => {
		assert.deepEqual(parseCssColor("rgb(300, -2, 12.8)", fallback), [255, 0, 13]);
	});

	it("falls back on malformed or empty values", () => {
		for (const value of ["", "   ", "not-a-colour", "#12345", "#1234567", "rgb(1,2)", "rgb(1,2,x)", "red", "rgba(1,2,3,0.5)"]) {
			assert.deepEqual(parseCssColor(value, fallback), fallback, value);
		}
	});
});

describe("shouldAnimate", () => {
	it("is true only when all four inputs allow motion", () => {
		for (let mask = 0; mask < 16; mask += 1) {
			const visible = (mask & 1) !== 0;
			const tabHidden = (mask & 2) !== 0;
			const reducedMotion = (mask & 4) !== 0;
			const lowPower = (mask & 8) !== 0;
			const expected = visible && !tabHidden && !reducedMotion && !lowPower;
			assert.equal(shouldAnimate({ visible, tabHidden, reducedMotion, lowPower }), expected, String(mask));
		}
	});
});

describe("ambient registry", () => {
	it("has the three new metas appended last to the existing registry", () => {
		assert.equal(WIDGET_REGISTRY.length, 14);
		assert.deepEqual(ALL_IDS, [
			"readiness", "flashcards", "nextExam", "map", "continue", "leastRead", "date", "focus",
			"pond", "swirl", "clouds", "dino", "notes", "rain",
		]);
		for (const expected of AMBIENT) {
			const meta = WIDGET_REGISTRY.find((entry) => entry.id === expected.id);
			assert.ok(meta, expected.id);
			assert.deepEqual(meta, { ...expected });
		}
	});

	it("hides all three by default and keeps the invariant through duplicates", () => {
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.hidden, ["pond", "swirl", "clouds", "dino", "notes", "rain"]);
		assertInvariant(DEFAULT_WIDGET_LAYOUT);
		assertInvariant(readWidgetLayout(null));

		const repaired = readWidgetLayout(JSON.stringify({
			page: 0,
			pages: {
				study: ["readiness", "readiness", "pond", "swirl", "bogus"],
				more: ["clouds", "clouds", "date"],
			},
			hidden: ["pond", "focus", "focus"],
			sizes: {},
		}));
		assert.deepEqual(repaired.pages.study, ["readiness", "pond", "swirl"]);
		assert.deepEqual(repaired.pages.more, ["clouds", "date"]);
		assertInvariant(repaired);

		const toggled = widgetLayoutReducer(repaired, { type: "toggle", id: "clouds" });
		assert.equal(toggled.hidden.includes("clouds"), true);
		assertInvariant(toggled);
		const restored = widgetLayoutReducer(toggled, { type: "toggle", id: "clouds", page: "more" });
		assert.equal(restored.pages.more.at(-1), "clouds");
		assertInvariant(restored);
	});

	it("packs every registered id and the unchanged visible default set", () => {
		const all = packWidgetLayout(ALL_IDS, {});
		assert.deepEqual(all.map((entry) => [entry.row, entry.col]), [
			[0, 0], [1, 0], [1, 1], [2, 0], [4, 0], [5, 0], [6, 0], [6, 1],
			[7, 0], [8, 0], [9, 0], [10, 0], [11, 0], [8, 1],
		]);
		const visible = [...DEFAULT_WIDGET_LAYOUT.pages.study, ...DEFAULT_WIDGET_LAYOUT.pages.more];
		assert.deepEqual(packWidgetLayout(visible, DEFAULT_WIDGET_LAYOUT.sizes).map((entry) => entry.id), visible);
	});
});

describe("ambient source wiring", () => {
	it("imports and renders all three tiles in the rail", () => {
		for (const [file, name] of [
			["pond-widget", "PondWidget"],
			["swirl-widget", "SwirlWidget"],
			["clouds-widget", "CloudsWidget"],
		] as const) {
			assert.ok(rail.includes(`./widgets/${file}`), `imports ${file}`);
			assert.ok(rail.includes(name), `renders ${name}`);
		}
		for (const id of ["pond", "swirl", "clouds"]) {
			assert.ok(rail.includes(`case "${id}"`), `renderBody case ${id}`);
		}
	});

	it("keeps the canvas CSS scoped to the rail module", () => {
		assert.ok(css.includes(".widgetCanvas"), "canvas fill class");
		assert.ok(css.includes("image-rendering:pixelated"), "crisp upscale");
		assert.ok(css.includes("prefers-reduced-motion"), "still-frame media query");
		assert.ok(css.includes(".pondGlass"), "pond glass text rules");
	});
});
