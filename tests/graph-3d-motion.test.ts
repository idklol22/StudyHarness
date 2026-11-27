import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MOTION_MS,
	cameraAt,
	easeInOutCubic,
	glideDone,
	glideProgress,
	startGlide,
	type Vec3,
} from "../src/core/graph-3d-motion.ts";

const near = (actual: number, expected: number, eps = 1e-9): void => {
	assert.ok(Math.abs(actual - expected) <= eps, `${actual} is not within ${eps} of ${expected}`);
};

describe("easeInOutCubic", () => {
	it("has exact boundaries and a 0.5 midpoint", () => {
		assert.equal(easeInOutCubic(0), 0);
		assert.equal(easeInOutCubic(0.5), 0.5);
		assert.equal(easeInOutCubic(1), 1);
	});

	it("is symmetric about the midpoint", () => {
		for (let i = 0; i <= 100; i++) {
			const t = i / 100;
			near(easeInOutCubic(t) + easeInOutCubic(1 - t), 1);
		}
	});

	it("is monotonic and clamped outside [0,1]", () => {
		assert.equal(easeInOutCubic(-1), 0);
		assert.equal(easeInOutCubic(2), 1);
		let previous = -1;
		for (let i = 0; i <= 100; i++) {
			const eased = easeInOutCubic(i / 100);
			assert.ok(eased >= previous, `not monotonic at ${i / 100}`);
			previous = eased;
		}
	});
});

describe("cameraAt", () => {
	const fromPos: Vec3 = [0, 0, 0];
	const toPos: Vec3 = [10, 20, 30];
	const fromTarget: Vec3 = [-5, 0, 5];
	const toTarget: Vec3 = [5, 10, 15];
	const at = (elapsed: number, duration = MOTION_MS) => cameraAt(fromPos, toPos, fromTarget, toTarget, elapsed, duration);

	it("returns exact start and end points", () => {
		assert.deepEqual(at(0).position, [0, 0, 0]);
		assert.deepEqual(at(0).target, [-5, 0, 5]);
		assert.deepEqual(at(MOTION_MS).position, [10, 20, 30]);
		assert.deepEqual(at(MOTION_MS).target, [5, 10, 15]);
	});

	it("is the plain average at the midpoint", () => {
		const mid = at(MOTION_MS / 2);
		assert.deepEqual(mid.position, [5, 10, 15]);
		assert.deepEqual(mid.target, [0, 5, 10]);
	});

	it("clamps before the start and after the end", () => {
		assert.deepEqual(at(-100).position, [0, 0, 0]);
		assert.deepEqual(at(-100).target, [-5, 0, 5]);
		assert.deepEqual(at(5 * MOTION_MS).position, [10, 20, 30]);
		assert.deepEqual(at(5 * MOTION_MS).target, [5, 10, 15]);
	});
});

describe("startGlide", () => {
	it("records the CURRENT camera on an interruption, not the previous glide's start", () => {
		const first = startGlide([0, 0, 0], [0, 0, 0], [100, 0, 0], [0, 0, 0], 1_000);
		const midway = cameraAt(first.fromPos, first.toPos, first.fromTarget, first.toTarget, 350);
		const currentPos: Vec3 = [midway.position[0], midway.position[1], midway.position[2]];
		const currentTarget: Vec3 = [midway.target[0], midway.target[1], midway.target[2]];
		const second = startGlide(currentPos, currentTarget, [200, 0, 0], [0, 0, 0], 1_350);

		assert.deepEqual(second.fromPos, [50, 0, 0]);
		assert.deepEqual(second.fromPos, currentPos);
		assert.notDeepEqual(second.fromPos, first.fromPos);
		assert.deepEqual(second.toPos, [200, 0, 0]);

		// The recovered glide ends exactly at the second target.
		const end = cameraAt(second.fromPos, second.toPos, second.fromTarget, second.toTarget, MOTION_MS);
		assert.deepEqual(end.position, [200, 0, 0]);
		assert.deepEqual(end.target, [0, 0, 0]);
	});

	it("copies all inputs instead of mutating them", () => {
		const currentPos: [number, number, number] = [1, 2, 3];
		const currentTarget: [number, number, number] = [4, 5, 6];
		const toPos: [number, number, number] = [7, 8, 9];
		const toTarget: [number, number, number] = [10, 11, 12];
		const glide = startGlide(currentPos, currentTarget, toPos, toTarget, 5);
		currentPos[0] = 99; currentTarget[1] = 99; toPos[2] = 99; toTarget[0] = 99;

		assert.equal(glide.start, 5);
		assert.equal(glide.durationMs, MOTION_MS);
		assert.deepEqual(glide.fromPos, [1, 2, 3]);
		assert.deepEqual(glide.fromTarget, [4, 5, 6]);
		assert.deepEqual(glide.toPos, [7, 8, 9]);
		assert.deepEqual(glide.toTarget, [10, 11, 12]);
	});

	it("leaves unit vectors and points unchanged", () => {
		const unit: Vec3 = [1, 0, 0];
		const glide = startGlide(unit, unit, unit, unit, 0);
		assert.deepEqual(glide.fromPos, [1, 0, 0]);
		assert.deepEqual(glide.toTarget, [1, 0, 0]);
		const mid = cameraAt(unit, unit, unit, unit, MOTION_MS / 2);
		assert.deepEqual(mid.position, [1, 0, 0]);
		assert.deepEqual(mid.target, [1, 0, 0]);
	});
});

describe("glideProgress / glideDone", () => {
	const glide = startGlide([0, 0, 0], [0, 0, 0], [10, 0, 0], [0, 0, 0], 1_000);

	it("report 0, midpoint, end and past-end correctly", () => {
		assert.equal(glideProgress(glide, 999), 0); // before start
		assert.equal(glideProgress(glide, 1_000), 0);
		near(glideProgress(glide, 1_350), 0.5);
		assert.equal(glideProgress(glide, 1_700), 1);
		assert.equal(glideProgress(glide, 5_000), 1);

		assert.equal(glideDone(glide, 1_000), false);
		assert.equal(glideDone(glide, 1_350), false);
		assert.equal(glideDone(glide, 1_700), true);
		assert.equal(glideDone(glide, 5_000), true);
	});
});

describe("edge cases", () => {
	const from: Vec3 = [0, 0, 0];
	const to: Vec3 = [10, 20, 30];

	it("a zero (or negative) duration is a straight jump: done, progress 1, exact target", () => {
		for (const duration of [0, -1]) {
			const glide = startGlide(from, from, to, to, 100, duration);
			assert.equal(glideDone(glide, 100), true);
			assert.equal(glideProgress(glide, 100), 1);
			assert.deepEqual(cameraAt(from, to, from, to, 0, duration).position, [10, 20, 30]);
			assert.deepEqual(cameraAt(from, to, from, to, 0, duration).target, [10, 20, 30]);
		}
	});

	it("non-finite time clamps to 0 progress and never yields NaN", () => {
		assert.equal(easeInOutCubic(NaN), 0);
		assert.equal(easeInOutCubic(Infinity), 0);
		assert.equal(easeInOutCubic(-Infinity), 0);

		const infiniteElapsed = cameraAt(from, to, from, to, Infinity, MOTION_MS);
		assert.deepEqual(infiniteElapsed.position, [0, 0, 0]);
		assert.deepEqual(infiniteElapsed.target, [0, 0, 0]);

		const beforeStart = cameraAt(from, to, from, to, NaN, MOTION_MS);
		assert.deepEqual(beforeStart.position, [0, 0, 0]);
		assert.deepEqual(beforeStart.target, [0, 0, 0]);

		const badDuration = cameraAt(from, to, from, to, 350, NaN);
		assert.deepEqual(badDuration.position, [0, 0, 0]);
		assert.deepEqual(badDuration.target, [0, 0, 0]);

		const glide = startGlide(from, from, to, to, 1_000);
		assert.equal(glideProgress(glide, NaN), 0);
		assert.equal(glideDone(glide, NaN), false);
		for (const value of [infiniteElapsed.position, infiniteElapsed.target, beforeStart.position, beforeStart.target, badDuration.position, badDuration.target]) {
			for (const component of value) assert.ok(Number.isFinite(component));
		}
	});
});
