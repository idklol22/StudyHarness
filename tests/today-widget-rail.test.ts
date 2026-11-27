/**
 * T74 — the widget rail's geometry and persisted layout are pure; the styling
 * and component wiring are verified from source text so a regression cannot
 * quietly move the pages back to a gutter-less, non-snapping scroller.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_LAYOUT_STORAGE_KEY,
	WIDGET_PAGE_GUTTER,
	WIDGET_REGISTRY,
	readWidgetLayout,
	registerPictureWidgets,
	widgetPageAfterDrag,
	widgetPageFromOffset,
	widgetScrollOffset,
	writeWidgetLayout,
} from "../src/core/today/widget-layout.ts";

const component = readFileSync(new URL("../components/today/widget-rail.tsx", import.meta.url), "utf8");
const railCss = readFileSync(new URL("../components/today/widget-rail.module.css", import.meta.url), "utf8");
const todayCss = readFileSync(new URL("../components/today/today.module.css", import.meta.url), "utf8");

describe("widget page geometry", () => {
	it("uses a real 24px gutter and keeps every helper finite", () => {
		assert.equal(WIDGET_PAGE_GUTTER, 24);
		assert.equal(WIDGET_LAYOUT_STORAGE_KEY, "lh.today.widgets.v1");
	});

	it("derives the page at 0, stride, half-stride, clamped ends and a bad width", () => {
		assert.equal(widgetPageFromOffset(0, 320), 0);
		assert.equal(widgetPageFromOffset(344, 320), 1, "one stride lands on page 1");
		assert.equal(widgetPageFromOffset(688, 320), 1, "clamped beyond the last page");
		assert.equal(widgetPageFromOffset(171, 320), 0, "just under half a stride");
		assert.equal(widgetPageFromOffset(172, 320), 1, "half a stride rounds up");
		assert.equal(widgetPageFromOffset(-500, 320), 0, "clamped before page 0");
		assert.ok(Number.isFinite(widgetPageFromOffset(344, NaN)), "NaN width stays finite");
		assert.ok(Number.isFinite(widgetPageFromOffset(344, 0)), "zero width stays finite");
		assert.equal(widgetPageFromOffset(NaN, 320), 0);
		assert.equal(widgetPageFromOffset(500, 320, 3), 1, "honours a larger page count");
	});

	it("returns exact scroll offsets with the gutter included", () => {
		assert.equal(widgetScrollOffset(0, 320), 0);
		assert.equal(widgetScrollOffset(1, 320), 344);
		assert.equal(widgetScrollOffset(0, 100.5), 0);
		assert.equal(widgetScrollOffset(1, 100.5), 124.5);
		assert.equal(widgetScrollOffset(2, 320), 688);
		assert.ok(Number.isFinite(widgetScrollOffset(1, 0)));
		assert.ok(Number.isFinite(widgetScrollOffset(NaN, 320)));
	});

	it("flips one page only past the 40px drag threshold, clamped at both ends", () => {
		assert.equal(widgetPageAfterDrag(0, -39), 0);
		assert.equal(widgetPageAfterDrag(0, 39), 0);
		assert.equal(widgetPageAfterDrag(0, -40), 1);
		assert.equal(widgetPageAfterDrag(1, 40), 0);
		assert.equal(widgetPageAfterDrag(0, -120), 1, "clamped at the last page");
		assert.equal(widgetPageAfterDrag(1, 120), 0, "clamped at the first page");
		assert.equal(widgetPageAfterDrag(1, -120), 1);
		assert.equal(widgetPageAfterDrag(0, 120), 0);
		assert.equal(widgetPageAfterDrag(0, NaN), 0);
		assert.equal(widgetPageAfterDrag(0, -39, 2, 20), 1, "honours a custom threshold");
	});
});

describe("widget layout state", () => {
	it("registers the fourteen widgets and leaves the decorative tile out", () => {
		assert.deepEqual(WIDGET_REGISTRY.map((meta) => meta.id), [
			"readiness", "flashcards", "nextExam", "map", "continue", "leastRead", "date", "focus",
			"pond", "swirl", "clouds", "dino", "notes", "rain",
		]);
		assert.equal(WIDGET_REGISTRY.some((meta) => (meta.id as string) === "decorative"), false);
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.pages.study, ["readiness", "flashcards", "nextExam", "map", "continue"]);
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.pages.more, ["leastRead", "date", "focus"]);
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.hidden, ["pond", "swirl", "clouds", "dino", "notes", "rain"]);
		assert.deepEqual(DEFAULT_WIDGET_LAYOUT.sizes, {});
		assert.equal(DEFAULT_WIDGET_LAYOUT.page, 0);
		assert.deepEqual(WIDGET_REGISTRY.map((meta) => meta.defaultPage), [
			"study", "study", "study", "study", "study", "more", "more", "more", "more", "more", "more",
			"more", "more", "more",
		]);
	});

	it("falls back to defaults for absent or corrupt storage", () => {
		assert.deepEqual(readWidgetLayout(null), DEFAULT_WIDGET_LAYOUT);
		assert.deepEqual(readWidgetLayout("not json"), DEFAULT_WIDGET_LAYOUT);
		assert.deepEqual(readWidgetLayout("[]"), DEFAULT_WIDGET_LAYOUT);
	});

	it("drops unknown ids, keeps first duplicates and hides every unlisted id", () => {
		const state = readWidgetLayout(JSON.stringify({
			page: 1,
			pages: { study: ["readiness", "readiness", "bogus", "flashcards"], more: ["flashcards", "map"] },
			hidden: ["map", "date"],
			sizes: { flashcards: "huge", map: "wide", bogus: "sq" },
		}));
		assert.equal(state.page, 1);
		assert.deepEqual(state.pages.study, ["readiness", "flashcards"]);
		assert.deepEqual(state.pages.more, ["map"]);
		assert.deepEqual(state.hidden, ["date", "nextExam", "continue", "leastRead", "focus", "pond", "swirl", "clouds", "dino", "notes", "rain"]);
		const listed = [...state.pages.study, ...state.pages.more, ...state.hidden];
		assert.equal(listed.length, WIDGET_REGISTRY.length);
		assert.equal(new Set(listed).size, WIDGET_REGISTRY.length);
		assert.deepEqual(state.sizes, { flashcards: "sq", map: "wide" }, "invalid size repaired, valid size kept");
	});

	it("repairs invalid sizes against each widget's allowed sizes", () => {
		const state = readWidgetLayout(JSON.stringify({
			...DEFAULT_WIDGET_LAYOUT,
			sizes: { date: "big", focus: "wide", readiness: "nope" },
		}));
		assert.deepEqual(state.sizes, { date: "sq", focus: "wide", readiness: "wide" });
	});

	it("clamps a bad page into 0..1", () => {
		const withPage = (page: unknown): number => readWidgetLayout(JSON.stringify({ ...DEFAULT_WIDGET_LAYOUT, page })).page;
		assert.equal(withPage(9), 1);
		assert.equal(withPage(-3), 0);
		assert.equal(withPage(0.6), 1);
		assert.equal(withPage("1"), 0);
	});

	it("round-trips a valid state through serialisation", () => {
		const state = { ...DEFAULT_WIDGET_LAYOUT, page: 1 as const };
		assert.equal(writeWidgetLayout(state), JSON.stringify(state));
		assert.deepEqual(readWidgetLayout(writeWidgetLayout(state)), state);
	});
	it("keeps dynamic picture ids through a serialisation round-trip", () => {
		registerPictureWidgets([{
			id: "pic:my photo.png",
			label: "my photo",
			preview: "Picture: my photo.png",
			allowedSizes: ["sq", "wide", "big"],
			defaultSize: "sq",
			defaultPage: "more",
			testId: "widget-pic:my photo.png",
		}]);
		const withPic = readWidgetLayout(JSON.stringify({
			...DEFAULT_WIDGET_LAYOUT,
			pages: { study: [...DEFAULT_WIDGET_LAYOUT.pages.study], more: [...DEFAULT_WIDGET_LAYOUT.pages.more, "pic:my photo.png"] },
			hidden: DEFAULT_WIDGET_LAYOUT.hidden.filter((id) => id !== "rain"),
		}));
		assert.ok(withPic.pages.more.includes("pic:my photo.png"));
		const round = readWidgetLayout(writeWidgetLayout(withPic));
		assert.ok(round.pages.more.includes("pic:my photo.png"));
		assert.equal(new Set([...round.pages.study, ...round.pages.more, ...round.hidden]).size, WIDGET_REGISTRY.length + 1);
	});
});

describe("rail source wiring", () => {
	it("moves the snap rules into the rail-only CSS module", () => {
		for (const snippet of [
			"gap:24px",
			"scroll-snap-type:x mandatory",
			"scroll-snap-stop:always",
			"overscroll-behavior-x:contain",
		]) {
			assert.ok(railCss.includes(snippet), `rail CSS contains ${snippet}`);
		}
	});

	it("imports the new module and derives pages from the scroll offset", () => {
		assert.match(component, /from "\.\/widget-rail\.module\.css"/);
		assert.match(component, /widgetPageFromOffset/);
		assert.match(component, /widgetScrollOffset/);
	});

	it("removes only the seven rail-only rules from the shared module", () => {
		for (const name of ["railScroller", "widgetPage", "tileWide", "tileBig", "tileTall", "decorative", "miniMap"]) {
			assert.doesNotMatch(todayCss, new RegExp(`\\.${name}\\s*\\{`), `${name} moved out`);
		}
		for (const name of ["grid", "tasks", "calendar", "rail", "railBelow", "card", "tasksCard", "taskList", "weekdays", "calendarGrid", "comingUp"]) {
			assert.match(todayCss, new RegExp(`\\.${name}\\b`), `${name} still defined`);
		}
	});
});
