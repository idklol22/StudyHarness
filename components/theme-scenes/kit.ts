/**
 * Shared, pure scene kit ported from LetCode's web/sky.js + web/scenes.js.
 * No DOM access at module scope: the only browser touch is `canvas()` and
 * `monoFont()` when a painter is actually built in the client effect.
 *
 * Colour always comes from the theme roles: `mixRgb(bg, ink, alpha)` walks
 * the background → scenePeak ramp, and `accent` (colors.accent) tints the
 * neon details. Nothing here names a hex or a source RGB triple.
 */
export type Rgb = readonly [number, number, number];

export interface Painter {
	frame(tMs: number): void;
	resize(w: number, h: number): void;
}

/** Deterministic LCG, identical to LetCode's `seeded(q)`. */
export function seeded(seed: number): () => number {
	let q = seed >>> 0;
	return () => ((q = (Math.imul(q, 1664525) + 1013904223) >>> 0) / 4294967296);
}

const clamp01 = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u);

/** Smoothstep, clamped to [0, 1]. */
export function sm(t: number): number {
	const v = clamp01(t);
	return v * v * (3 - 2 * v);
}

/** Integer hash of a lattice point; `seed` folds into the hash so scenes can
 *  use different noise fields without sharing a table. */
function hash(x: number, y: number, seed: number): number {
	let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed | 0, 1442695041)) >>> 0;
	n = Math.imul(n ^ (n >>> 13), 1274126177) >>> 0;
	return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Bilinear value noise in [0, 1], with smoothstep interpolation. */
export function noise(x: number, y: number, seed: number): number {
	const xi = Math.floor(x), yi = Math.floor(y), xf = sm(x - xi), yf = sm(y - yi);
	const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed);
	const c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
	return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}

/** 8×8 Bayer threshold in [0, 1), ordered exactly like LetCode's matrix. */
const BAYER = [
	0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
	12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
	3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
	15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64);

export function bayer(x: number, y: number): number {
	return BAYER[(x & 7) + ((y & 7) << 3)]!;
}

/** An offscreen canvas. Called from a painter's resize(), never at import. */
export function canvas(w: number, h: number): HTMLCanvasElement {
	const c = document.createElement("canvas");
	c.width = Math.max(1, w);
	c.height = Math.max(1, h);
	return c;
}

/** Crisp one-dot line, no antialiasing. */
export function line(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
	const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
	for (let i = 0; i <= n; i++) {
		g.fillRect(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), 1, 1);
	}
}

/** An opaque picture where level(x, y) gives [colour, v] (v's fraction is
 *  Bayer-dithered) or null for transparent. Built once per resize. */
export function dither(
	w: number,
	h: number,
	level: (x: number, y: number) => readonly [readonly Rgb[], number] | null,
): HTMLCanvasElement {
	const cv = canvas(w, h), g = cv.getContext("2d")!;
	const img = g.createImageData(w, h), d = img.data;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const r = level(x, y);
		if (!r) continue;
		const [ramp, raw] = r;
		const v = Math.max(0, Math.min(ramp.length - 1.001, raw));
		const lo = Math.floor(v);
		const c = ramp[v - lo > bayer(x, y) ? lo + 1 : lo]!;
		const o = (y * w + x) * 4;
		d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
	}
	g.putImageData(img, 0, 0);
	return cv;
}

/** The one colour ramp every painter uses: 0 = bg, 1 = scenePeak (ink). */
export function mixRgb(bg: Rgb, ink: Rgb, alpha: number): Rgb {
	const a = clamp01(alpha);
	return [
		Math.round(bg[0] + (ink[0] - bg[0]) * a),
		Math.round(bg[1] + (ink[1] - bg[1]) * a),
		Math.round(bg[2] + (ink[2] - bg[2]) * a),
	];
}

/** A length-n background → ink ramp (or background → accent when `to` is
 *  the accent token). Shared by the pixel painters. */
export function ramp(bg: Rgb, to: Rgb, n: number): Rgb[] {
	return Array.from({ length: n }, (_, i) => mixRgb(bg, to, n === 1 ? 1 : i / (n - 1)));
}

/** Canvas CSS colour from a token-derived Rgb. */
export function rgbCss(c: Rgb, alpha = 1): string {
	return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${alpha})`;
}

/** Resolve the app's --font-mono token for a canvas font shorthand. Canvas
 *  cannot parse `var(...)`, so nested loading-face vars are substituted and
 *  anything unresolved falls back to the generic monospace face. */
export function monoFont(): string {
	if (typeof window === "undefined") return "monospace";
	const cs = window.getComputedStyle(document.documentElement);
	const token = cs.getPropertyValue("--font-mono").trim() || "monospace";
	const face = cs.getPropertyValue("--font-plex-mono").trim() || "ui-monospace";
	return token.replace(/var\(--font-plex-mono\)/g, face).replace(/var\([^)]*\)/g, "monospace").trim() || "monospace";
}

/** A periodic gust: flat calm at t=0, rising, holding, then dying away. */
export function gust(tMs: number): number {
	const p = ((tMs % 9000) + 9000) % 9000 / 9000;
	return sm((p - 0.08) / 0.18) * (1 - sm((p - 0.48) / 0.3));
}
