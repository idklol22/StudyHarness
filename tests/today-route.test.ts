/**
 * T63: the `/` escape hatch — only the exact string `map` keeps the graph;
 * arrays use their first value; malformed, differently-cased and absent
 * values all fall back to Today.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { todayViewForParam } from "../src/core/today/route.ts";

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
