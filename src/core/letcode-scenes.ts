/**
 * T120: the five LetCode scenes added after Uzumaki (Grove, Cyberpunk,
 * Neon Drive, Game of Life and Cozy Room). Their resolution and frame pace
 * live here, next to the theme palettes — never in the React component that
 * owns the one shared canvas.
 */
export type ExtraScene = "grove" | "cyber" | "drive" | "life" | "room";

export interface ExtraSceneConfig {
	/** 1 / scale of the window is the backing-canvas resolution. */
	scale: number;
	/** Minimum ms between frames: all five run at <= 30 fps. */
	frameGapMs: number;
	/** Render with the crisp pixel-art upscale class. */
	pixel: boolean;
	/** The painter always paints every pixel of its canvas. */
	opaque: boolean;
}

export const SCENE_CONFIG: Readonly<Record<ExtraScene, ExtraSceneConfig>> = {
	grove: { scale: 4, frameGapMs: 80, pixel: true, opaque: true },
	cyber: { scale: 4, frameGapMs: 66, pixel: true, opaque: true },
	drive: { scale: 5, frameGapMs: 66, pixel: true, opaque: true },
	life: { scale: 5, frameGapMs: 170, pixel: true, opaque: true },
	room: { scale: 1, frameGapMs: 100, pixel: false, opaque: true },
};

export const EXTRA_SCENES = Object.keys(SCENE_CONFIG) as ExtraScene[];

/** A theme id from src/core/themes.ts names one of these scenes. */
export function isExtraScene(s: string): s is ExtraScene {
	return s in SCENE_CONFIG;
}
