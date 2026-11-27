/**
 * T144: the idle auto-rotation state machine.
 *
 * Rotation keeps running through hover, pointer moves, wheel zoom and focus changes. It pauses
 * ONLY for a real drag (rotate or pan, mouse or touch), then resumes after a delay with an eased
 * speed ramp. Locks, battery power and reduced motion block it outright.
 *
 * Pure: no three.js, no DOM, no timers — reducers never mutate their input.
 */
import { easeInOutCubic } from "./graph-3d-motion.ts";

/** 0.55 + 5%. */
export const AUTO_ROTATE_SPEED = 0.55 * 1.05;
/** Pause after a drag (or an unlock / return to AC) before resuming. */
export const AUTO_ROTATE_RESUME_MS = 3000;
/** Eased speed ramp from 0 to full after the pause. */
export const AUTO_ROTATE_RAMP_MS = 600;

export type RotationEvent =
	| { type: "drag-start" }
	| { type: "drag-end" }
	| { type: "hover" }
	| { type: "wheel" }
	| { type: "focus" }
	| { type: "lock"; locked: boolean }
	| { type: "power"; battery: boolean }
	| { type: "reduced-motion"; reduced: boolean }
	| { type: "tick" };

export interface RotationState {
	dragging: boolean;
	dragEndedAt: number | null;
	locked: boolean;
	battery: boolean;
	reducedMotion: boolean;
}

export interface RotationOutput {
	autoRotate: boolean;
	speed: number;
	resumeAt: number | null;
}

const finite = (now: number): number => Number.isFinite(now) ? now : 0;
const clamp01 = (value: number): number => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** Nothing has blocked rotation and no pause has been armed. */
export function initialRotationState(): RotationState {
	return { dragging: false, dragEndedAt: null, locked: false, battery: false, reducedMotion: false };
}

/** Every transition returns a new state; explicitly ignored events return the SAME object. */
export function rotationReducer(state: RotationState, event: RotationEvent, now: number): RotationState {
	const t = finite(now);
	switch (event.type) {
		case "drag-start":
			return state.dragging ? state : { ...state, dragging: true };
		case "drag-end":
			return state.dragging ? { ...state, dragging: false, dragEndedAt: t } : state;
		case "hover":
		case "wheel":
		case "focus":
		case "tick":
			// These never stop rotation and never touch the pause timer.
			return state;
		case "lock":
			// Unlocking (a transition, not every `false` event) re-arms the delay.
			return { ...state, locked: event.locked, dragEndedAt: !event.locked && state.locked ? t : state.dragEndedAt };
		case "power":
			return { ...state, battery: event.battery, dragEndedAt: !event.battery && state.battery ? t : state.dragEndedAt };
		case "reduced-motion":
			return { ...state, reducedMotion: event.reduced, dragEndedAt: !event.reduced && state.reducedMotion ? t : state.dragEndedAt };
	}
}

/** What the renderer should apply on this frame: rotation flag, speed and pending resume time. */
export function rotationOutput(state: RotationState, now: number): RotationOutput {
	const t = finite(now);
	const blocked = state.locked || state.battery || state.reducedMotion || state.dragging;
	const resumeAt = state.dragEndedAt === null ? null : finite(state.dragEndedAt) + AUTO_ROTATE_RESUME_MS;
	const autoRotate = !blocked && (resumeAt === null || t >= resumeAt);
	const speed = autoRotate
		? resumeAt === null
			? AUTO_ROTATE_SPEED
			: AUTO_ROTATE_SPEED * easeInOutCubic(clamp01((t - resumeAt) / AUTO_ROTATE_RAMP_MS))
		: 0;
	return { autoRotate, speed, resumeAt };
}
