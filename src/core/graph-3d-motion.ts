/** Shared camera-glide maths for the 3D graph: one 700 ms easeInOutCubic tween for every glide.

 *  Pure (no three.js / DOM) so easing, interruption and edge-case behaviour is testable in node.
 *  An interruption starts from the camera values the caller reads at that moment, so a new glide
 *  continues from where the camera actually is instead of snapping back to an older start. */
export type Vec3 = readonly [number, number, number];

export const MOTION_MS = 700;

/** Clamp to [0,1]; non-finite values read as 0 progress (never NaN). */
const clamp01 = (value: number): number => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** easeInOutCubic, clamped first: 0→0, 0.5→0.5, 1→1. */
export function easeInOutCubic(t: number): number {
	const x = clamp01(t);
	return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Camera position/target at `elapsedMs` of a glide. Exact endpoints; clamped outside them. */
export function cameraAt(fromPos: Vec3, toPos: Vec3, fromTarget: Vec3, toTarget: Vec3, elapsedMs: number, durationMs = MOTION_MS): { position: Vec3; target: Vec3 } {
	// Zero/negative duration is a straight jump to the target. A finite elapsed at/after the end
	// also returns the exact target (a lerp with p=1 can round off for very large coordinates);
	// non-finite inputs clamp to 0 progress instead of leaking NaN.
	if (durationMs <= 0) {
		return { position: [...toPos], target: [...toTarget] };
	}
	const p = easeInOutCubic(clamp01(elapsedMs / durationMs));
	if (p >= 1) return { position: [...toPos], target: [...toTarget] };
	const lerp = (a: number, b: number): number => a + (b - a) * p;
	return {
		position: [lerp(fromPos[0], toPos[0]), lerp(fromPos[1], toPos[1]), lerp(fromPos[2], toPos[2])],
		target: [lerp(fromTarget[0], toTarget[0]), lerp(fromTarget[1], toTarget[1]), lerp(fromTarget[2], toTarget[2])],
	};
}

export interface GlideState {
	start: number;
	durationMs: number;
	fromPos: Vec3;
	fromTarget: Vec3;
	toPos: Vec3;
	toTarget: Vec3;
}

/** Capture a new glide. `current*` MUST be the live camera values at call time — also when an
 *  existing glide is interrupted — so the `from*` values are never those of the previous glide. */
export function startGlide(currentPos: Vec3, currentTarget: Vec3, toPos: Vec3, toTarget: Vec3, now: number, durationMs = MOTION_MS): GlideState {
	return {
		start: now,
		durationMs,
		fromPos: [...currentPos],
		fromTarget: [...currentTarget],
		toPos: [...toPos],
		toTarget: [...toTarget],
	};
}

/** Eased progress of a glide: 0 before the start, 1 at/after the end. */
export function glideProgress(glide: GlideState, now: number): number {
	if (glide.durationMs <= 0) return 1;
	return easeInOutCubic(clamp01((now - glide.start) / glide.durationMs));
}

/** True once the glide is over (including zero/negative durations). */
export function glideDone(glide: GlideState, now: number): boolean {
	if (glide.durationMs <= 0) return true;
	const finiteNow = Number.isFinite(now) ? now : 0;
	const finiteStart = Number.isFinite(glide.start) ? glide.start : 0;
	return finiteNow - finiteStart >= glide.durationMs;
}
