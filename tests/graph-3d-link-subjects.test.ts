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
