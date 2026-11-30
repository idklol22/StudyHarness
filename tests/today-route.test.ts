/**
 * T63/T77: the `/` escape hatch — only the exact string `map` redirects;
 * arrays use their first value; malformed, differently-cased and absent
 * values all fall back to Today. T77 pins where that redirect points and
 * the two other entrances that followed the old graph home.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { todayViewForParam } from "../src/core/today/route.ts";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("todayViewForParam", () => {
	it("keeps the graph for view=map passed as a string", () => {
		assert.equal(todayViewForParam("map"), "map");
	});

	it("uses the first value when view repeats", () => {
		assert.equal(todayViewForParam(["map", "x"]), "map");
		assert.equal(todayViewForParam(["x", "map"]), "today");
	});

	it("falls back to Today for wrong case, malformed, absent and empty values", () => {
		assert.equal(todayViewForParam("Map"), "today");
		assert.equal(todayViewForParam("map[]"), "today");
		assert.equal(todayViewForParam(undefined), "today");
		assert.equal(todayViewForParam(""), "today");
		assert.equal(todayViewForParam([]), "today");
	});
});

describe("T77 map escape hatch and its other entrances", () => {
	it("navigates /?view=map to /subjects on the client before rendering Today", () => {
		const page = source("../app/page.tsx");
		assert.match(page, /<HomeScreen\b/);
		assert.doesNotMatch(page, /from "next\/navigation"/, "the page shell has no server redirect");
		assert.doesNotMatch(page, /<Home\b/, "the old graph home is gone");
		const screen = source("../components/static/screens.tsx");
		assert.match(screen, /todayViewForParam\(view\) === "map"/);
		// The static seam uses useReplaceRoute's replace (full navigation on
		// app://, router.replace on the dev/server build), not next/navigation.
		assert.match(screen, /replace\("\/subjects"\)/);
		assert.match(screen, /<TodayScreen\b/);
	});

	it("points the Today Map tile and review fallback at /subjects", () => {
		assert.match(source("../components/today/widget-rail.tsx"), /const MAP_HREF = "\/subjects";/);
	});

	it("routes mod+g (jump-graph) to /subjects", () => {
		const code = source("../components/keyboard-shortcuts.tsx");
		const start = code.indexOf('case "jump-graph":');
		assert.notEqual(start, -1);
		const body = code.slice(start, code.indexOf("\n\t\t\t\tcase ", start));
		assert.match(body, /router\.push\("\/subjects"\)/);
	});

	it("keeps the drawer logo on / without the jump-graph hint", () => {
		const code = source("../components/sidebar.tsx");
		const logo = code.slice(code.indexOf('aria-label="Home"') - 200, code.indexOf('aria-label="Home"') + 400);
		assert.match(logo, /href="\/"/);
		assert.doesNotMatch(logo, /jump-graph/);
	});

	it("keeps the rail's Home logo on / without the jump-graph hint", () => {
		const code = source("../components/app-rail.tsx");
		const at = code.indexOf('label="Home"');
		assert.notEqual(at, -1);
		const logo = code.slice(at, at + 200);
		assert.match(logo, /label="Home"/);
		assert.doesNotMatch(logo, /jump-graph/);
		assert.doesNotMatch(code, /<Hint label="Home" action="jump-graph"/);
	});
});
