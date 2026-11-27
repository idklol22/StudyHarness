/** T144 — idle auto-rotation pauses ONLY on a real drag, then resumes with an eased ramp. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	AUTO_ROTATE_RAMP_MS,
	AUTO_ROTATE_RESUME_MS,
	AUTO_ROTATE_SPEED,
	initialRotationState,
	rotationOutput,
	rotationReducer,
	type RotationEvent,
	type RotationState,
} from "../src/core/graph-3d-rotation.ts";

const near = (actual: number, expected: number, eps = 1e-9): void => {
	assert.ok(Math.abs(actual - expected) <= eps, `${actual} is not within ${eps} of ${expected}`);
};
const send = (state: RotationState, event: RotationEvent, now = 0): RotationState => rotationReducer(state, event, now);
const sendAll = (state: RotationState, events: RotationEvent[], now = 0): RotationState => events.reduce((s, e) => send(s, e, now), state);

describe("rotation constants", () => {
	it("uses a 5% faster speed, a 3 s resume delay and a 600 ms ramp", () => {
		near(AUTO_ROTATE_SPEED, 0.55 * 1.05);
		near(AUTO_ROTATE_SPEED, 0.5775);
		assert.ok(AUTO_ROTATE_SPEED > 0.55, "faster than the old speed");
		near(AUTO_ROTATE_SPEED / 0.55, 1.05);
		assert.equal(AUTO_ROTATE_RESUME_MS, 3000);
		assert.equal(AUTO_ROTATE_RAMP_MS, 600);
	});
});

describe("rotation state machine", () => {
	it("starts idle at full speed with no resume pending", () => {
		const state = initialRotationState();
		assert.deepEqual(state, { dragging: false, dragEndedAt: null, locked: false, battery: false, reducedMotion: false });
		const out = rotationOutput(state, 1_000);
		assert.equal(out.autoRotate, true);
		assert.equal(out.resumeAt, null);
		assert.equal(out.speed, AUTO_ROTATE_SPEED);
	});

	it("a drag stops rotation; a drag end arms the 3 s delay and the eased ramp", () => {
		const t = 1_000;
		const dragging = send(initialRotationState(), { type: "drag-start" }, t);
		assert.equal(dragging.dragging, true);
		const paused = rotationOutput(dragging, t);
		assert.equal(paused.autoRotate, false);
		assert.equal(paused.speed, 0);

		const ended = send(dragging, { type: "drag-end" }, t);
		assert.equal(ended.dragging, false);
		assert.equal(ended.dragEndedAt, t);
		assert.equal(rotationOutput(ended, t).resumeAt, t + AUTO_ROTATE_RESUME_MS);

		assert.equal(rotationOutput(ended, t + 2_999).autoRotate, false);
		assert.equal(rotationOutput(ended, t + 2_999).speed, 0);

		const atResume = rotationOutput(ended, t + 3_000);
		assert.equal(atResume.autoRotate, true);
		assert.equal(atResume.speed, 0);

		const halfway = rotationOutput(ended, t + 3_300);
		assert.equal(halfway.autoRotate, true);
		near(halfway.speed, AUTO_ROTATE_SPEED * 0.5, 1e-9);

		const full = rotationOutput(ended, t + 3_600);
		assert.equal(full.autoRotate, true);
		near(full.speed, AUTO_ROTATE_SPEED, 1e-9);
		assert.equal(rotationOutput(ended, t + 10_000).speed, AUTO_ROTATE_SPEED);
	});

	it("repeated drag starts are idempotent and drag-end when not dragging is ignored", () => {
		const initial = initialRotationState();
		const started = send(initial, { type: "drag-start" }, 10);
		assert.strictEqual(send(started, { type: "drag-start" }, 20), started);
		assert.strictEqual(send(initial, { type: "drag-end" }, 30), initial);
	});

	it("hover, wheel, focus and tick are explicitly ignored at every phase", () => {
		const ignored: RotationEvent[] = [
			{ type: "hover" }, { type: "wheel" }, { type: "focus" }, { type: "tick" },
		];
		const phases: RotationState[] = [
			initialRotationState(),
			send(initialRotationState(), { type: "drag-start" }, 100),
			send(send(initialRotationState(), { type: "drag-start" }, 100), { type: "drag-end" }, 500),
		];
		for (const phase of phases) {
			const before = rotationOutput(phase, 5_000);
			for (const now of [0, 1_000, 5_000, Number.NaN]) {
				for (const event of ignored) {
					assert.strictEqual(send(phase, event, now), phase, `${event.type} changed state`);
				}
			}
			assert.deepEqual(rotationOutput(phase, 5_000), before, "ignored events never touch the timer");
		}
		// Having hovered/focused throughout the cooldown, rotation still resumes on time.
		const dragged = send(initialRotationState(), { type: "drag-start" }, 0);
		const ended = send(dragged, { type: "drag-end" }, 0);
		const hovered = sendAll(ended, ignored, 2_000);
		assert.equal(hovered.dragEndedAt, 0);
		assert.equal(rotationOutput(hovered, 2_999).autoRotate, false);
		assert.equal(rotationOutput(hovered, 3_000).autoRotate, true);
	});

	it("lock, battery and reduced motion stop rotation; disabling each re-arms 3 s", () => {
		const t = 500;
		const cases: Array<{ enable: RotationEvent; disable: RotationEvent; flag: keyof RotationState }> = [
			{ enable: { type: "lock", locked: true }, disable: { type: "lock", locked: false }, flag: "locked" },
			{ enable: { type: "power", battery: true }, disable: { type: "power", battery: false }, flag: "battery" },
			{ enable: { type: "reduced-motion", reduced: true }, disable: { type: "reduced-motion", reduced: false }, flag: "reducedMotion" },
		];
		for (const { enable, disable, flag } of cases) {
			const on = send(initialRotationState(), enable, t);
			assert.equal(on[flag], true);
			assert.equal(rotationOutput(on, t + 10_000).autoRotate, false);
			assert.equal(rotationOutput(on, t + 10_000).speed, 0);

			const off = send(on, disable, t + 1_000);
			assert.equal(off[flag], false);
			assert.equal(off.dragEndedAt, t + 1_000);
			assert.equal(rotationOutput(off, t + 3_999).autoRotate, false);
			assert.equal(rotationOutput(off, t + 4_000).autoRotate, true);
			assert.equal(rotationOutput(off, t + 4_000).speed, 0);
			near(rotationOutput(off, t + 4_600).speed, AUTO_ROTATE_SPEED);
		}
	});

	it("does not re-arm on a repeated enable, a false initial report or an already-clear flag", () => {
		for (const event of [
			{ type: "lock", locked: false },
			{ type: "power", battery: false },
			{ type: "reduced-motion", reduced: false },
		] as RotationEvent[]) {
			const state = send(initialRotationState(), event, 123);
			assert.equal(state.dragEndedAt, null, `${event.type} must not delay a fresh renderer`);
			assert.equal(rotationOutput(state, 124).autoRotate, true);
		}
	});

	it("a lock toggle during a drag, then a drag end, stays finite and deterministic", () => {
		const dragging = send(initialRotationState(), { type: "drag-start" }, 100);
		const locked = send(dragging, { type: "lock", locked: true }, 200);
		assert.equal(locked.dragging, true);
		assert.equal(locked.locked, true);
		assert.equal(rotationOutput(locked, 10_000).autoRotate, false);
		const ended = send(locked, { type: "drag-end" }, 300);
		assert.equal(ended.dragging, false);
		assert.equal(ended.dragEndedAt, 300);
		const unlocked = send(ended, { type: "lock", locked: false }, 400);
		assert.equal(unlocked.dragEndedAt, 400);
		assert.deepEqual(rotationOutput(unlocked, 3_400), { autoRotate: true, speed: 0, resumeAt: 3_400 });
	});

	it("non-finite times read as 0 and never leak NaN into the output", () => {
		for (const now of [Number.NaN, Infinity, -Infinity]) {
			const started = send(initialRotationState(), { type: "drag-start" }, now);
			const ended = send(started, { type: "drag-end" }, now);
			assert.equal(ended.dragEndedAt, 0);
			const out = rotationOutput(ended, now);
			assert.equal(out.resumeAt, AUTO_ROTATE_RESUME_MS);
			assert.equal(out.autoRotate, false);
			assert.equal(out.speed, 0);
			for (const value of [out.speed, out.resumeAt ?? 0]) assert.ok(Number.isFinite(value));
		}
		const idle = rotationOutput(initialRotationState(), Number.NaN);
		assert.equal(idle.autoRotate, true);
		assert.equal(idle.speed, AUTO_ROTATE_SPEED);
	});

	it("is pure: reduction never mutates the incoming state", () => {
		const state = initialRotationState();
		send(state, { type: "drag-start" }, 1);
		send(state, { type: "drag-end" }, 2);
		send(state, { type: "lock", locked: true }, 3);
		assert.deepEqual(state, initialRotationState());
	});
});

describe("renderer source wiring (T144 smoke)", () => {
	const source = readFileSync(new URL("../components/graph-3d.ts", import.meta.url), "utf8");

	it("uses the pure state and ramps controls.autoRotateSpeed every frame", () => {
		assert.match(source, /from "@\/src\/core\/graph-3d-rotation\.ts"/);
		assert.match(source, /initialRotationState\(\)/);
		assert.match(source, /rotationState\s*=\s*rotationReducer\(/);
		assert.match(source, /rotationOutput\(this\.rotationState,\s*now\)/);
		assert.match(source, /this\.controls\.autoRotate\s*=\s*out\.autoRotate\s*&&\s*!this\.tween/);
		assert.match(source, /this\.controls\.autoRotateSpeed\s*=\s*out\.speed/);
		assert.match(source, /AUTO_ROTATE_SPEED/);
	});

	it("has removed the old selected/hover/user-interacting idle gates and idle reset", () => {
		assert.doesNotMatch(source, /IDLE_RESUME_MS/);
		assert.doesNotMatch(source, /idleSince/);
		assert.doesNotMatch(source, /const canRotate/);
		assert.doesNotMatch(source, /this\.hoverIdx\s*<\s*0/);
		const move = source.slice(source.indexOf("private onPointerMove"), source.indexOf("private endDrag"));
		assert.doesNotMatch(move, /idleSince\s*=\s*performance\.now\(\)/);
	});

	it("tracks a 5 px drag and ends it on a window pointerup/cancel", () => {
		assert.match(source, /Math\.hypot\(x - d\.x, y - d\.y\)\s*>\s*5/);
		assert.match(source, /on\(canvas,\s*"pointercancel"/);
		assert.match(source, /window\.addEventListener\(\s*"(pointerup|pointercancel)"/);
		assert.match(source, /cleanup\.push\(\(\)\s*=>\s*\{\s*window\.removeEventListener\("pointerup"/);
		assert.match(source, /window\.removeEventListener\("pointercancel"/);
		assert.match(source, /if \(out\.autoRotate \|\| this\.dragging\) again = true/);
	});
});
