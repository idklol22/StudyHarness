/** Pure viewport clamping shared by the strip, overview and workflow ghosts. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { clampDragLabel } from "../src/core/study-space/geometry.ts";

const size = { width: 240, height: 30 };
const viewport = { width: 1280, height: 800 };

it("a drag label near the right/bottom edge stays fully on screen", () => {
	assert.deepEqual(clampDragLabel({ x: 1275, y: 795 }, size, viewport), { x: 1032, y: 762 });
});

it("a drag label near the left/top edge keeps its margin", () => {
	assert.deepEqual(clampDragLabel({ x: 0, y: 0 }, size, viewport), { x: 12, y: 12 });
	assert.deepEqual(clampDragLabel({ x: -50, y: -50 }, size, viewport), { x: 8, y: 8 });
});

it("a mid-viewport pointer keeps the normal pointer offset", () => {
	assert.deepEqual(clampDragLabel({ x: 400, y: 300 }, size, viewport), { x: 412, y: 312 });
});

it("a missing viewport falls back to the raw offset and never emits NaN", () => {
	assert.deepEqual(clampDragLabel({ x: 10, y: 20 }, size, { width: 0, height: 0 }), { x: 22, y: 32 });
	assert.deepEqual(clampDragLabel({ x: Number.NaN, y: Number.NaN }, size, viewport), { x: 12, y: 12 });
});
