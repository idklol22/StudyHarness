import { test } from "node:test";
import assert from "node:assert/strict";
import { placeLinkedSubjects, rotateOnto } from "../components/graph-3d-layout";
import { linkEdgeVisible } from "../components/graph-3d";

const C: Array<[number, number, number]> = [[100, 0, 0], [-100, 0, 0], [0, 100, 0], [0, -100, 0]];
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

test("linked subjects end closer than unlinked ones, never overlapping", () => {
	const out = placeLinkedSubjects(C, new Map([["0|1", 3]]), 60);
	assert.ok(dist(out[0]!, out[1]!) < dist(C[0]!, C[1]!));
	assert.ok(dist(out[0]!, out[1]!) >= 59.9);
	assert.ok(dist(out[0]!, out[1]!) < dist(out[2]!, out[3]!));
	assert.deepEqual(out[2], C[2]); assert.deepEqual(out[3], C[3]);
});

test("rotateOnto turns a linked topic direction to face the other subject", () => {
	const r = rotateOnto([0, 0, 1], [0, 0, 1], [1, 0, 0]);
	assert.ok(Math.abs(r[0] - 1) < 1e-9 && Math.abs(r[2]) < 1e-9);
});

test("link edges hidden by default, shown for hovered or selected id", () => {
	const parent = [-1, 0, 0, 1];
	assert.equal(linkEdgeVisible(parent, 3, 2, [-1, -1]), false);
	assert.equal(linkEdgeVisible(parent, 3, 2, [3, -1]), true);
	assert.equal(linkEdgeVisible(parent, 3, 2, [-1, 1]), true);
	assert.equal(linkEdgeVisible(parent, 3, 2, [0, -1]), true);
});

import { pullDirections } from "../components/graph-3d-layout";
test("shell: linked subject directions tilt together, topics stay within the cluster radius, linked topics face each other", () => {
	const dirs: Array<[number, number, number]> = [[1, 0, 0], [0, 0, 1], [0, 1, 0]];
	const out = pullDirections(dirs, new Map([["0|1", 2]]), 0.5);
	const ang = (a: readonly number[], b: readonly number[]) => Math.acos(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!);
	assert.ok(ang(out[0]!, out[1]!) < ang(dirs[0]!, dirs[1]!));
	assert.ok(ang(out[0]!, out[1]!) >= 0.5 - 1e-9);
	assert.ok(Math.abs(Math.hypot(...out[0]!) - 1) < 1e-9);
	// facing: a linked topic's direction is rotated onto the direction to the other subject; it stays on the cluster sphere (radius unchanged).
	const toOther = [-1, 0, 0];
	const topic = rotateOnto([0, 0, 1], [0, 0, 1], toOther);
	assert.ok(topic[0] * toOther[0]! > 0.99);
	assert.ok(Math.abs(Math.hypot(...topic) - 1) < 1e-9);
});
