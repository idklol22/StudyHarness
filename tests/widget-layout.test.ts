/**
 * T75 — the widget editor's decisions are pure and live in widget-layout.ts.
 * Component wiring and styling are checked from source text so a regression
 * cannot quietly drop a badge, a drag threshold or the dense grid flow.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_REGISTRY,
	activeWidgetPages,
	packWidgetLayout,
	readWidgetLayout,
	registerPictureWidgets,
	widgetLayoutReducer,
	widgetMetas,
	widgetSize,
	writeWidgetLayout,
	type WidgetId,
	type WidgetLayoutState,
	type WidgetSize,
} from "../src/core/today/widget-layout.ts";

const component = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const railCss = readFileSync(new URL("../components/today/widget-rail.module.css", import.meta.url), "utf8");
const ALL_IDS = WIDGET_REGISTRY.map((meta) => meta.id);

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

describe("widgetLayoutReducer", () => {
	it("toggles a widget off to hidden and back on to its default page", () => {
		const off = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "toggle", id: "date" });
		assert.equal(off.pages.more.includes("date"), false);
		assert.equal(off.hidden.at(-1), "date");
		assertInvariant(off);

		const on = widgetLayoutReducer(off, { type: "toggle", id: "date" });
		assert.equal(on.hidden.includes("date"), false);
		assert.equal(on.pages.more.at(-1), "date");
		assertInvariant(on);

		const override = widgetLayoutReducer(off, { type: "toggle", id: "date", page: "study" });
		assert.equal(override.pages.study.at(-1), "date");
		assert.equal(override.pages.more.includes("date"), false);
		assertInvariant(override);
	});

	it("cycles only through allowed sizes and repairs invalid stored sizes", () => {
		let state: WidgetLayoutState = DEFAULT_WIDGET_LAYOUT;
		const flashcards = WIDGET_REGISTRY.find((meta) => meta.id === "flashcards")!;
		for (const expected of [...flashcards.allowedSizes.slice(1), flashcards.allowedSizes[0]]) {
			state = widgetLayoutReducer(state, { type: "cycleSize", id: "flashcards" });
			assert.equal(widgetSize("flashcards", state.sizes), expected);
			assert.ok(flashcards.allowedSizes.includes(widgetSize("flashcards", state.sizes)));
		}
		// Date has no big tile; its two-size cycle wraps back to sq.
		const once = widgetLayoutReducer(state, { type: "cycleSize", id: "date" });
		assert.equal(widgetSize("date", once.sizes), "wide");
		const twice = widgetLayoutReducer(once, { type: "cycleSize", id: "date" });
		assert.equal(widgetSize("date", twice.sizes), "sq");

		assert.equal(widgetSize("date", { date: "big" }), "sq", "an impossible size falls back");
		assert.equal(widgetSize("date", { date: "huge" as WidgetSize }), "sq");
		assert.equal(widgetSize("readiness", { readiness: "big" }), "big");
		const invalid = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "resize", id: "date", size: "big" });
		assert.equal(widgetSize("date", invalid.sizes), "sq");
		const valid = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "resize", id: "date", size: "wide" });
		assert.equal(widgetSize("date", valid.sizes), "wide");
	});

	it("reorder and movePage are atomic even from a duplicated state", () => {
		const duplicated: WidgetLayoutState = {
			page: 0,
			pages: {
				study: ["readiness", "map", "readiness", "flashcards", "map"],
				more: ["nextExam", "date", "nextExam"],
			},
			hidden: ["focus", "focus", "continue"],
			sizes: {},
		};
		const reordered = widgetLayoutReducer(duplicated, { type: "reorder", id: "flashcards", page: "study", before: "map" });
		assert.deepEqual(reordered.pages.study, ["readiness", "flashcards", "map"]);
		assertInvariant(reordered);

		const moved = widgetLayoutReducer(duplicated, { type: "movePage", id: "focus", page: "more", before: "date" });
		assert.deepEqual(moved.pages.more, ["nextExam", "focus", "date"]);
		assert.equal(moved.hidden.includes("focus"), false);
		assertInvariant(moved);

		const appended = widgetLayoutReducer(duplicated, { type: "movePage", id: "map", page: "more", before: null });
		assert.equal(appended.pages.study.includes("map"), false);
		assert.equal(appended.pages.more.at(-1), "map");
		assertInvariant(appended);

		const missing = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "reorder", id: "map", page: "more", before: "bogus" as WidgetId });
		assert.equal(missing.pages.study.includes("map"), false);
		assert.equal(missing.pages.more.at(-1), "map");
		assertInvariant(missing);

		const ontoSelf = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "reorder", id: "map", page: "study", before: "map" });
		assert.deepEqual(ontoSelf.pages.study, DEFAULT_WIDGET_LAYOUT.pages.study);
		assertInvariant(ontoSelf);
	});

	it("clamps setPage into 0..1", () => {
		assert.equal(widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "setPage", page: 1 }).page, 1);
		assert.equal(widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "setPage", page: 9 as 0 | 1 }).page, 1);
		assert.equal(widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "setPage", page: -3 as 0 | 1 }).page, 0);
		assert.equal(widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "setPage", page: NaN as 0 | 1 }).page, 0);
	});
});

describe("packWidgetLayout", () => {
	it("backs a hole with a later square tile: [wide, sq, big, sq]", () => {
		const ids: WidgetId[] = ["readiness", "flashcards", "map", "nextExam"];
		const sizes: Partial<Record<WidgetId, WidgetSize>> = { readiness: "wide", flashcards: "sq", map: "big", nextExam: "sq" };
		assert.deepEqual(packWidgetLayout(ids, sizes), [
			{ id: "readiness", size: "wide", row: 0, col: 0 },
			{ id: "flashcards", size: "sq", row: 1, col: 0 },
			{ id: "map", size: "big", row: 2, col: 0 },
			{ id: "nextExam", size: "sq", row: 1, col: 1 },
		]);
	});

	it("packs every registered widget with no overlaps", () => {
		const placed = packWidgetLayout(ALL_IDS, {});
		assert.equal(placed.length, WIDGET_REGISTRY.length);
		assert.deepEqual(placed.map((entry) => [entry.row, entry.col]), [
			[0, 0], [1, 0], [1, 1], [2, 0], [4, 0], [5, 0], [6, 0], [6, 1], [7, 0], [8, 0], [9, 0],
			[10, 0], [11, 0], [8, 1],
		]);
		const cells = new Set<string>();
		for (const entry of placed) {
			const width = entry.size === "sq" ? 1 : 2;
			const height = entry.size === "big" ? 2 : 1;
			for (let row = entry.row; row < entry.row + height; row += 1) {
				for (let col = entry.col; col < entry.col + width; col += 1) {
					const key = `${row}:${col}`;
					assert.equal(cells.has(key), false, `${entry.id} overlaps at ${key}`);
					cells.add(key);
				}
			}
		}
	});
});

describe("activeWidgetPages", () => {
	it("shows both pages while editing, otherwise only non-empty ones", () => {
		assert.deepEqual(activeWidgetPages(DEFAULT_WIDGET_LAYOUT, false), ["study", "more"]);
		assert.deepEqual(activeWidgetPages(DEFAULT_WIDGET_LAYOUT, true), ["study", "more"]);

		const emptyMore: WidgetLayoutState = {
			...DEFAULT_WIDGET_LAYOUT,
			pages: { study: [...DEFAULT_WIDGET_LAYOUT.pages.study], more: [] },
			hidden: [...DEFAULT_WIDGET_LAYOUT.hidden, "leastRead", "date", "focus"],
		};
		assert.deepEqual(activeWidgetPages(emptyMore, false), ["study"]);
		assert.deepEqual(activeWidgetPages(emptyMore, true), ["study", "more"]);

		const emptyStudy: WidgetLayoutState = {
			...DEFAULT_WIDGET_LAYOUT,
			pages: { study: [], more: [...DEFAULT_WIDGET_LAYOUT.pages.more] },
			hidden: [...DEFAULT_WIDGET_LAYOUT.hidden, "readiness", "flashcards", "nextExam", "map", "continue"],
		};
		assert.deepEqual(activeWidgetPages(emptyStudy, false), ["more"]);
		assert.deepEqual(activeWidgetPages(emptyStudy, true), ["study", "more"]);

		const emptyBoth: WidgetLayoutState = {
			...DEFAULT_WIDGET_LAYOUT,
			pages: { study: [], more: [] },
			hidden: [...ALL_IDS],
		};
		assert.deepEqual(activeWidgetPages(emptyBoth, false), []);
	});
});

describe("persistence", () => {
	it("round-trips a real edited layout through write/read", () => {
		const edited = widgetLayoutReducer(
			widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "toggle", id: "focus" }),
			{ type: "cycleSize", id: "date" },
		);
		const raw = writeWidgetLayout(edited);
		assert.deepEqual(readWidgetLayout(raw), edited);
		assertInvariant(readWidgetLayout(raw));
	});
});

describe("picture ids in the layout", () => {
	const PIC = "pic:photo.png" as WidgetId;

	it("accepts dynamic picture ids through toggle, reorder, resize and cycleSize", () => {
		const PIC = "pic:photo.png" as WidgetId;
		// The rail registers metas first; canonicalLayout then hides the new id,
		// so a toggle shows it (matching the real mount flow).
		registerPictureWidgets([{
			id: PIC,
			label: "Photo",
			preview: "Picture: photo.png",
			allowedSizes: ["sq", "wide", "big"],
			defaultSize: "sq",
			defaultPage: "more",
			testId: "widget-pic:photo.png",
		}]);
		const seeded = widgetLayoutReducer(DEFAULT_WIDGET_LAYOUT, { type: "setPage", page: 0 });
		assert.equal(seeded.hidden.includes(PIC), true);
		const on = widgetLayoutReducer(seeded, { type: "toggle", id: PIC, page: "more" });
		assert.equal(on.pages.more.includes(PIC), true);
		assert.equal(widgetSize(PIC, {}), "sq", "unregistered picture falls back to square");

		const resized = widgetLayoutReducer(on, { type: "resize", id: PIC, size: "wide" });
		assert.equal(widgetSize(PIC, resized.sizes), "wide");
		const reordered = widgetLayoutReducer(resized, { type: "reorder", id: PIC, page: "more", before: "date" });
		assert.equal(reordered.pages.more[reordered.pages.more.indexOf("date") - 1], PIC, "inserted before date");
		const cycled = widgetLayoutReducer(reordered, { type: "cycleSize", id: PIC });
		assert.equal(widgetSize(PIC, cycled.sizes), "big");

		for (const state of [on, resized, reordered, cycled]) {
			const ids = idsOf(state);
			assert.equal(ids.length, WIDGET_REGISTRY.length + 1);
			assert.equal(new Set(ids).size, ids.length, "every id appears exactly once");
		}
	});

	it("registered picture metas join the picker and keep the exactly-once invariant", () => {
		registerPictureWidgets([{
			id: PIC,
			label: "Photo",
			preview: "Picture: photo.png",
			allowedSizes: ["sq", "wide", "big"],
			defaultSize: "wide",
			defaultPage: "more",
			testId: "widget-pic:photo.png",
		}]);
		assert.equal(widgetMetas().some((meta) => meta.id === PIC), true);
		assert.equal(widgetSize(PIC, {}), "wide", "registered default size wins");

		const state = readWidgetLayout(JSON.stringify({
			...DEFAULT_WIDGET_LAYOUT,
			pages: { study: [...DEFAULT_WIDGET_LAYOUT.pages.study], more: [PIC, ...DEFAULT_WIDGET_LAYOUT.pages.more] },
			hidden: [...DEFAULT_WIDGET_LAYOUT.hidden],
		}));
		const ids = idsOf(state);
		assert.equal(new Set(ids).size, ids.length);
		assert.equal(ids.filter((id) => id === PIC).length, 1);
		assert.equal(state.pages.more.at(0), PIC);
	});
});

describe("editor source wiring", () => {
	it("imports and uses the reducer, badges, picker and both gesture thresholds", () => {
		assert.match(component, /widgetLayoutReducer/);
		assert.match(component, /activeWidgetPages/);
		for (const snippet of [
			"data-widget-badge=\"remove\"",
			"data-widget-badge=\"size\"",
			"data-widget-badge=\"resize\"",
			"data-testid=\"widget-edit\"",
			"widget-add-study",
			"widget-add-more",
			"data-testid=\"widget-picker\"",
			"LONG_PRESS_MS = 550",
			"DRAG_THRESHOLD = 6",
			"RESIZE_COL_SPLIT = 1.3",
			"RESIZE_WIDE_MAX_ROWS = 1.45",
			"RESIZE_BIG_MAX_ROWS = 2.7",
		]) {
			assert.ok(component.includes(snippet), `component contains ${snippet}`);
		}
	});

	it("defines dense packing and all edit-mode classes in the rail CSS", () => {
		for (const snippet of [
			"grid-auto-flow:row dense",
			".editing",
			".editingTile",
			".badge",
			".badgeRemove",
			".badgeSize",
			".badgeResize",
			".addTile",
			".picker",
			".ghost",
			".dropTarget",
			"prefers-reduced-motion",
		]) {
			assert.ok(railCss.includes(snippet), `rail CSS contains ${snippet}`);
		}
	});
});
