import assert from "node:assert/strict";
import { it } from "node:test";
import {
	addTileId,
	clampTileFractions,
	moveTileFocus,
	namespacedId,
	parseTileIds,
	swipeStep,
	tilesNeedTabs,
} from "../src/core/tiles.ts";

it("parseTileIds splits commas, trims, drops empties, dedupes first, caps at three", () => {
	assert.deepEqual(parseTileIds(undefined), []);
	assert.deepEqual(parseTileIds(""), []);
	assert.deepEqual(parseTileIds("  , , "), []);
	assert.deepEqual(parseTileIds(" a , b ,, c "), ["a", "b", "c"]);
	assert.deepEqual(parseTileIds("a,b,a,c"), ["a", "b", "c"]);
	assert.deepEqual(parseTileIds("a,b,c,d,e"), ["a", "b", "c"]);
	assert.deepEqual(parseTileIds(["a,b", " c ", "", "d"]), ["a", "b", "c"]);
	assert.deepEqual(parseTileIds(["a", "a", "b"]), ["a", "b"]);
});

it("addTileId appends, focuses an existing tile without moving it, and keeps recent most-recent-first", () => {
	assert.deepEqual(addTileId(["a"], ["a"], "b"), { ids: ["a", "b"], recent: ["b", "a"], focusedId: "b" });
	assert.deepEqual(addTileId(["a", "b"], ["b", "a"], "a"), { ids: ["a", "b"], recent: ["a", "b"], focusedId: "a" });
	assert.deepEqual(addTileId(["a", "b"], ["a", "b"], "b"), { ids: ["a", "b"], recent: ["b", "a"], focusedId: "b" });
	// The input arrays are never mutated.
	const ids = ["a", "b"];
	const recent = ["b", "a"];
	addTileId(ids, recent, "c");
	assert.deepEqual(ids, ["a", "b"]);
	assert.deepEqual(recent, ["b", "a"]);
});

it("addTileId's fourth add replaces the least-recently-focused tile at its own index", () => {
	const result = addTileId(["a", "b", "c"], ["b", "a", "c"], "d");
	assert.deepEqual(result, { ids: ["a", "b", "d"], recent: ["d", "b", "a"], focusedId: "d" });
	// A different LRU order changes the victim, still at that tile's index.
	const refocused = addTileId(["a", "b", "c"], ["c", "a", "b"], "d");
	assert.deepEqual(refocused, { ids: ["a", "d", "c"], recent: ["d", "c", "a"], focusedId: "d" });
});

it("moveTileFocus clamps at both ends and never wraps", () => {
	for (const [index, count, dir, expected] of [
		[0, 3, -1, 0], [2, 3, 1, 2], [0, 3, 1, 1], [2, 3, -1, 1], [1, 3, 1, 2], [1, 3, -1, 0],
	] as const) {
		assert.equal(moveTileFocus(index, count, dir), expected);
	}
});

it("clampTileFractions keeps the sum at one and respects the pixel minimum when possible", () => {
	const approx = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
	const sums = (values: number[]) => values.reduce((total, value) => total + value, 0);
	const even = clampTileFractions([0.5, 0.3, 0.2], 1200);
	approx(sums(even), 1);
	for (const value of even) assert.ok(value >= 360 / 1200 - 1e-9);

	// A hostile drag cannot starve either neighbour.
	const hostile = clampTileFractions([0.95, 0.03, 0.02], 1200);
	approx(hostile[0]!, 0.4);
	approx(hostile[1]!, 0.3);
	approx(hostile[2]!, 0.3);
	approx(sums(hostile), 1);

	const two = clampTileFractions([0.99, 0.01], 1080);
	approx(two[0]!, 2 / 3);
	approx(two[1]!, 1 / 3);
	approx(sums(two), 1);

	// Below the minimum's feasibility threshold: an even split, still sum 1.
	const impossible = clampTileFractions([0.9, 0.1], 700);
	approx(impossible[0]!, 0.5);
	approx(impossible[1]!, 0.5);
	approx(sums(impossible), 1);
	assert.deepEqual(clampTileFractions([], 1200), []);
});

it("tilesNeedTabs flips at exactly three minimum widths", () => {
	assert.equal(tilesNeedTabs(1079), true);
	assert.equal(tilesNeedTabs(1080), false);
	assert.equal(tilesNeedTabs(1200), false);
});

it("swipeStep ignores vertical motion, fires once per threshold crossing, and carries the sign", () => {
	assert.deepEqual(swipeStep(0, 100, 0, 60), { acc: 0, dir: 0, fired: false });
	assert.deepEqual(swipeStep(10, 100, 0, 60), { acc: 0, dir: 0, fired: false });
	assert.deepEqual(swipeStep(30, 0, 0, 60), { acc: 30, dir: 0, fired: false });
	assert.deepEqual(swipeStep(30, 0, 30, 60), { acc: 0, dir: 1, fired: true });
	assert.deepEqual(swipeStep(10, 0, 0, 60), { acc: 10, dir: 0, fired: false });
	assert.deepEqual(swipeStep(-60, 0, 0, 60), { acc: 0, dir: -1, fired: true });
	// No cooldown in the pure step — two gestures back-to-back both fire.
	assert.equal(swipeStep(60, 0, 0, 60).fired, true);
	assert.equal(swipeStep(-60, 0, 0, 60).fired, true);
});

it("namespacedId scopes an id only when a prefix is supplied", () => {
	assert.equal(namespacedId("tile-1-", "prompt-abc"), "tile-1-prompt-abc");
	assert.equal(namespacedId("", "message-abc"), "message-abc");
});
