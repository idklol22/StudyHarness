/**
 * Pure pixel-ratio maths for the mounted 3D knowledge graph (no DOM/window access here).
 *
 * The render resolution is an absolute drawing-buffer ratio persisted per device in the tuning
 * record. `defaultPixelRatio` resolves the first-run / reset value from the device ratio;
 * `clampPixelRatio` keeps any stored or future API value inside the slider's range.
 */

/** Slider range: half resolution (cheap) up to 2× (sharp on high-DPI displays). */
export const MIN_PIXEL_RATIO = 0.5;
export const MAX_PIXEL_RATIO = 2;
/** First run never renders above this, even on a 2×/3× display. */
export const DEFAULT_PIXEL_RATIO_CAP = 1.5;

/** Finite values clamp into [0.5, 2]; non-finite values fall back to 1. */
export function clampPixelRatio(v: number): number {
	if (!Number.isFinite(v)) return 1;
	return Math.min(MAX_PIXEL_RATIO, Math.max(MIN_PIXEL_RATIO, v));
}

/** Finite device ratios clamp into [0.5, 1.5]; non-finite values fall back to 1. */
export function defaultPixelRatio(devicePixelRatio: number): number {
	if (!Number.isFinite(devicePixelRatio)) return 1;
	return Math.min(DEFAULT_PIXEL_RATIO_CAP, Math.max(MIN_PIXEL_RATIO, devicePixelRatio));
}
