/**
 * Adaptive quality for the live background (T166).
 *
 * The loop measures its own frame cost and, after a sustained run of
 * over-budget frames, lowers the canvas backing resolution (a higher scale
 * divisor = fewer pixels to draw). When frames are comfortably under budget
 * again it walks back to full quality, so a fast machine always sees the
 * original visuals. Kept as a pure state machine so the policy is testable
 * without a browser frame clock.
 */
export interface SceneQualityOptions {
	/** Frame budget in ms; one display refresh at 60 Hz is 16.67 ms. */
	budgetMs?: number;
	/** Successive over-budget frames before stepping down. */
	dropAfter?: number;
	/** Successive under-budget frames before stepping back up. */
	restoreAfter?: number;
	/** Multipliers applied to the scene's base scale divisor. */
	levels?: readonly number[];
}

export interface SceneQuality {
	/** Current multiplier of the scene's base scale divisor. */
	readonly scale: number;
	/** Current index into `levels` (0 = full quality). */
	readonly level: number;
	/**
	 * Feed one frame time. Returns true when the level changed and the canvas
	 * needs to be resized.
	 */
	sample(frameMs: number): boolean;
	/** Forget accumulated history (e.g. after a resize or theme change). */
	reset(): void;
}

const DEFAULT_LEVELS = [1, 1.25, 1.5, 2, 2.5] as const;

export function createSceneQuality(options: SceneQualityOptions = {}): SceneQuality {
	const levels = options.levels?.length ? options.levels : DEFAULT_LEVELS;
	const budgetMs = options.budgetMs ?? 16.7;
	const dropAfter = options.dropAfter ?? 30;
	const restoreAfter = options.restoreAfter ?? 180;
	let index = 0;
	let over = 0;
	let under = 0;
	return {
		get scale() { return levels[index]!; },
		get level() { return index; },
		sample(frameMs) {
			if (!Number.isFinite(frameMs) || frameMs <= 0) return false;
			if (frameMs > budgetMs) {
				over += 1;
				under = 0;
				if (over >= dropAfter && index < levels.length - 1) {
					index += 1;
					over = 0;
					return true;
				}
			} else {
				under += 1;
				over = 0;
				if (under >= restoreAfter && index > 0) {
					index -= 1;
					under = 0;
					return true;
				}
			}
			return false;
		},
		reset() { index = 0; over = 0; under = 0; },
	};
}
