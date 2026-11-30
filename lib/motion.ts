/**
 * T167 — the single motion contract for the UI.
 *
 * `globals.css` declares the same numbers as CSS custom properties for the
 * browser; this module declares them for TypeScript (and for tests that need
 * to reason about the policy without a DOM). Keep the two in sync: the values
 * below are the source of truth for the policy, the CSS variables are the
 * source of truth for the rendered animation.
 *
 * The app's own animation policy is deliberately small: there is no separate
 * user setting to invent. Reduced motion comes from the OS preference (mirrored
 * onto `html[data-lh-motion]` by the provider) and from any caller that turns
 * app animations off. In either case every motion collapses to 0ms with a
 * fade-only surface animation, so feedback stays legible and nothing slides.
 */

export const MOTION_DURATIONS = {
	fast: "120ms",
	base: "200ms",
	slow: "320ms",
} as const;

export const MOTION_EASINGS = {
	standard: "cubic-bezier(0.2, 0, 0.2, 1)",
	emphasizedOut: "cubic-bezier(0.16, 1, 0.3, 1)",
	spring: "linear(0, 0.9 45%, 1.04 72%, 1)",
} as const;

export type MotionDuration = keyof typeof MOTION_DURATIONS;
export type MotionEasing = keyof typeof MOTION_EASINGS;
export type MotionAttribute = "full" | "reduced";

export interface MotionPolicyInput {
	/** `prefers-reduced-motion: reduce`, from matchMedia or a test double. */
	reducedMotion?: boolean;
	/** App-level opt-out. Absent means animations are enabled. */
	animationsEnabled?: boolean;
}

export interface MotionPolicy {
	reduced: boolean;
	durations: Record<MotionDuration, string>;
	easings: Record<MotionEasing, string>;
	/** Reduced surfaces fade (at 0ms) instead of scaling or sliding. */
	surfaceAnimation: "full" | "fade";
}

const REDUCED_DURATIONS: Record<MotionDuration, string> = { fast: "0ms", base: "0ms", slow: "0ms" };
const REDUCED_EASINGS: Record<MotionEasing, string> = { standard: "linear", emphasizedOut: "linear", spring: "linear" };

/** Pure: resolves the durations/easings a surface should actually use. */
export function resolveMotionPolicy(input: MotionPolicyInput | boolean = {}): MotionPolicy {
	const reducedMotion = typeof input === "boolean" ? input : input.reducedMotion === true;
	const animationsEnabled = typeof input === "boolean" ? !input : input.animationsEnabled !== false;
	if (reducedMotion || !animationsEnabled) {
		return {
			reduced: true,
			durations: { ...REDUCED_DURATIONS },
			easings: { ...REDUCED_EASINGS },
			surfaceAnimation: "fade",
		};
	}
	return {
		reduced: false,
		durations: { ...MOTION_DURATIONS },
		easings: { ...MOTION_EASINGS },
		surfaceAnimation: "full",
	};
}

/** The value the provider writes to `html[data-lh-motion]`. */
export function motionAttribute(policy: MotionPolicy): MotionAttribute {
	return policy.reduced ? "reduced" : "full";
}
