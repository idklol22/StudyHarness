/**
 * Cyberpunk: a dithered neon city — lit windows, signs, beacons, passing
 * cars, slanted rain and wet-street reflections. Ported from LetCode's
 * web/scenes.js (cyber), with every colour ramp derived from the theme's
 * scenePeak, background and accent tokens.
 */
import {
	bayer,
	canvas,
	dither,
	line,
	mixRgb,
	noise,
	rgbCss,
	seeded,
	sm,
	type Painter,
	type Rgb,
} from "./kit.ts";

export type { Rgb, Painter } from "./kit.ts";

interface Beacon { x: number; y: number; p: number }
interface Pane { x: number; y: number; c: Rgb; body: Rgb; dark: boolean }
interface Sign { cv: HTMLCanvasElement; c: Rgb; x: number; y: number; off: number; reflectOn: string[]; reflectOff: string[] }
interface Drop { x: number; y: number; v: number; near: boolean }
interface Car { x: number; y: number; v: number; c: Rgb; trail: string[] }

export function makeCyberPainter(g: CanvasRenderingContext2D, ink: Rgb, bg: Rgb, accent: Rgb): Painter {
	let W = 1, H = 1, ground = 1;
	let back: HTMLCanvasElement | null = null, b: CanvasRenderingContext2D | null = null;
	const beacons: Beacon[] = [], panes: Pane[] = [], signs: Sign[] = [];
	let rain: Drop[] = [], cars: Car[] = [];
	// Frame loops only assign pre-built CSS strings; no per-drop/per-car
	// mixRgb() or rgba() allocation on the hot path (T166).
	const nearRainCss = rgbCss(mixRgb(bg, ink, 0.8), 0.42);
	const farRainCss = rgbCss(mixRgb(bg, accent, 0.6), 0.2);
	const carBodyCss = rgbCss(mixRgb(bg, ink, 0.12));
	const horizonCss = rgbCss(mixRgb(bg, accent, 0.4), 0.6);

	/* Dark → bright ramps, all token-derived. */
	const SKY = Array.from({ length: 5 }, (_, i) => mixRgb(bg, ink, i / 4));
	const BODIES = [
		Array.from({ length: 3 }, (_, i) => mixRgb(bg, ink, 0.08 + i * 0.08)),
		Array.from({ length: 3 }, (_, i) => mixRgb(bg, ink, 0.04 + i * 0.07)),
		Array.from({ length: 3 }, (_, i) => mixRgb(bg, ink, i * 0.035)),
	];
	const EDGES = [
		mixRgb(bg, ink, 0.4), mixRgb(bg, ink, 0.32), mixRgb(bg, ink, 0.2),
	];
	const NEON: Rgb[] = [
		mixRgb(bg, accent, 1),
		mixRgb(bg, accent, 0.72),
		ink,
		mixRgb(accent, ink, 0.45),
		mixRgb(bg, accent, 1),
		mixRgb(bg, accent, 0.72),
	];
	const RED = mixRgb(accent, ink, 0.6);
	const redCss = rgbCss(RED);
	const WARM = mixRgb(accent, ink, 0.85);
	const STREET = mixRgb(bg, ink, 0.03);

	function makeSign(chars: number, vertical: boolean, c: Rgb): HTMLCanvasElement {
		const gw = 11, gh = 13, pad = 4, glow = 9;
		const iw = (vertical ? gw : gw * chars) + pad * 2, ih = (vertical ? gh * chars : gh) + pad * 2;
		const cv = canvas(iw + glow * 2, ih + glow * 2), s = cv.getContext("2d");
		if (!s) return cv;
		const rnd = seeded(31 + chars + (vertical ? 7 : 0));
		for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
			const d = Math.hypot(Math.max(glow - x, 0, x - glow - iw), Math.max(glow - y, 0, y - glow - ih));
			if (d > 0 && d < glow && (1 - d / glow) * 0.75 > bayer(x, y)) {
				s.fillStyle = rgbCss(c, 0.5); s.fillRect(x, y, 1, 1);
			}
		}
		s.fillStyle = rgbCss(mixRgb(bg, ink, 0.06)); s.fillRect(glow, glow, iw, ih);
		s.fillStyle = rgbCss(c);
		s.fillRect(glow, glow, iw, 1); s.fillRect(glow, glow + ih - 1, iw, 1);
		s.fillRect(glow, glow, 1, ih); s.fillRect(glow + iw - 1, glow, 1, ih);
		for (let k = 0; k < chars; k++) {
			const ox = glow + pad + (vertical ? 0 : k * gw) + 1, oy = glow + pad + (vertical ? k * gh : 0) + 1;
			for (let st = 0; st < 6; st++) {
				const x = ox + ((rnd() * 3) | 0) * 2, y = oy + ((rnd() * 4) | 0) * 2 + 1;
				if (rnd() < 0.55) s.fillRect(x, y, 3 + ((rnd() * 5) | 0), 1);
				else s.fillRect(x, y, 1, 3 + ((rnd() * 6) | 0));
			}
		}
		return cv;
	}

	function cityLayer(ctx: CanvasRenderingContext2D, count: number, minH: number, maxH: number, body: Rgb[], edge: Rgb, litShare: number, litAlpha: number, rnd: () => number) {
		for (let i = 0; i < count; i++) {
			const w = Math.round((W / count) * (0.75 + rnd() * 0.7));
			const x = Math.round((i + rnd() * 0.5 - 0.25) * W / count);
			const h = Math.round(H * (minH + rnd() * (maxH - minH))), top = ground - h;
			ctx.fillStyle = rgbCss(body[1]!); ctx.fillRect(x, top, w, h);
			if (rnd() < 0.5) ctx.fillRect(x + (w >> 2), top - 6 - ((rnd() * 8) | 0), w >> 1, 16);
			ctx.fillStyle = rgbCss(edge); ctx.fillRect(x, top, 1, h); ctx.fillRect(x, top, w, 1);
			if (rnd() < 0.35) {
				const ax = x + (w >> 1), at = top - 14 - ((rnd() * 16) | 0);
				ctx.fillRect(ax, at, 1, top - at); beacons.push({ x: ax, y: at, p: rnd() * 6 });
			}
			const tint = NEON[(rnd() * 4) | 0]!;
			for (let wy = top + 5; wy < ground - 4; wy += 5) for (let wx = x + 3; wx < x + w - 3; wx += 4) {
				if (rnd() > litShare) continue;
				const c = rnd() < 0.7 ? tint : WARM;
				ctx.fillStyle = rgbCss(c, litAlpha * (0.5 + rnd() * 0.5)); ctx.fillRect(wx, wy, 2, 2);
				if (litAlpha > 0.6 && rnd() < 0.08) panes.push({ x: wx, y: wy, c, body: body[1]!, dark: false });
			}
		}
	}

	function buildBack() {
		const rnd = seeded(97);
		back = dither(W, H, (x, y) => {
			const t = y / ground, haze = (noise(x * 0.014, y * 0.05, 97) - 0.5) * 1.3 * t;
			const ring = Math.abs(Math.hypot(x - W * 0.3, y - H * 0.24) - H * 0.13);
			return [SKY, sm(t) * 3.1 + haze + (ring < 3 ? 1.3 * (1 - ring / 3) : 0)];
		});
		b = back.getContext("2d");
		if (!b) return;
		cityLayer(b, 22, 0.2, 0.52, BODIES[0]!, EDGES[0]!, 0.2, 0.45, rnd);
		cityLayer(b, 13, 0.14, 0.62, BODIES[1]!, EDGES[1]!, 0.26, 0.75, rnd);
		cityLayer(b, 9, 0.08, 0.3, BODIES[2]!, EDGES[2]!, 0.14, 0.9, rnd);
		b.fillStyle = rgbCss(STREET); b.fillRect(0, ground, W, H - ground);
	}

	return {
		resize(w, h) {
			W = Math.max(1, w); H = Math.max(1, h); ground = Math.round(H * 0.87);
			beacons.length = 0; panes.length = 0; signs.length = 0;
			const rnd = seeded(97);
			buildBack();
			for (const [fx, fy, n, v] of [
				[0.035, 0.34, 6, true], [0.15, 0.66, 5, false], [0.27, 0.45, 4, true], [0.46, 0.72, 6, false],
				[0.63, 0.36, 5, true], [0.76, 0.62, 4, false], [0.93, 0.27, 7, true], [0.86, 0.74, 3, false],
			] as const) {
				const i = signs.length, c = NEON[i % NEON.length]!;
				const cv = makeSign(n, v, c);
				const reflectOn = Array.from({ length: 14 }, (_, k) => rgbCss(c, 0.42 * (1 - k / 15)));
				const reflectOff = Array.from({ length: 14 }, (_, k) => rgbCss(c, 0.12 * (1 - k / 15)));
				signs.push({ cv, c, x: Math.round(fx * W - cv.width / 2), y: Math.round(fy * H - cv.height / 2), off: 0, reflectOn, reflectOff });
			}
			rain = Array.from({ length: Math.max(8, Math.round(W * H / 1100)) }, () => ({ x: rnd() * W, y: rnd() * H, v: 120 + rnd() * 160, near: rnd() < 0.25 }));
			cars = Array.from({ length: 5 }, (_, i) => {
				const c = NEON[i % 4]!;
				return { x: rnd() * W, y: H * (0.1 + 0.09 * i + rnd() * 0.04), v: (18 + rnd() * 40) * (i % 2 ? -1 : 1), c, trail: Array.from({ length: 22 }, (_, k) => rgbCss(c, 0.55 * (1 - k / 22))) };
			});
		},
		frame(tMs) {
			if (!back || !b) return;
			const t = tMs / 1000;
			for (const p of panes) {
				const blink = Math.sin(t * 3 + p.x + p.y) > 0.94;
				if (blink !== p.dark) {
					p.dark = blink;
					b.fillStyle = rgbCss(p.dark ? p.body : p.c); b.fillRect(p.x, p.y, 2, 2);
				}
			}
			g.drawImage(back, 0, 0);
			for (const c of cars) {
				c.x = ((c.x + c.v * 0.05 + 60) % (W + 120) + W + 120) % (W + 120) - 60;
				const x = Math.round(c.x), y = Math.round(c.y + Math.sin(t * 0.8 + c.y) * 2), behind = c.v > 0 ? -1 : 1;
				g.fillStyle = carBodyCss; g.fillRect(x - 5, y - 1, 11, 3);
				g.fillStyle = rgbCss(c.c); g.fillRect(x - behind * 4, y, 2, 1);
				for (let k = 1; k <= 22; k++) { g.fillStyle = c.trail[k - 1]!; g.fillRect(x + behind * (5 + k), y, 1, 1); }
			}
			for (const p of beacons) if (Math.sin(t * 2.2 + p.p) > 0.2) { g.fillStyle = redCss; g.fillRect(p.x - 1, p.y - 1, 3, 2); }
			for (const s of signs) {
				const on = Math.sin(t * 1.7 + s.x * 0.1) > -0.9;
				g.globalAlpha = on ? 1 : 0.28; g.drawImage(s.cv, s.x, s.y); g.globalAlpha = 1;
				for (let k = 0; k < 14; k++) {
					const y = ground + 3 + k * Math.max(2, (H - ground) / 15);
					const w = s.cv.width * (0.75 - k * 0.035) * (0.6 + 0.4 * Math.sin(k * 2.3 + t * 2 + s.x));
					if (w < 2) continue;
					g.fillStyle = (on ? s.reflectOn : s.reflectOff)[k]!;
					g.fillRect(Math.round(s.x + s.cv.width / 2 - w / 2 + Math.sin(t * 3 + k + s.y) * 3), Math.round(y), Math.round(w), 1);
				}
			}
			const slant = 0.12;
			for (const r of rain) {
				r.y += r.v * 0.05; r.x -= r.v * slant * 0.05;
				if (r.y > H || r.x < -8) { r.y = -8 - ((Math.sin(t + r.x) * 0.5 + 0.5) * 20); r.x = ((Math.sin(t * 3 + r.y) * 0.5 + 0.5) * W * 1.3); }
				g.fillStyle = r.near ? nearRainCss : farRainCss;
				const len = r.near ? 7 : 4;
				for (let k = 0; k < len; k++) g.fillRect(Math.round(r.x + k * slant), Math.round(r.y - k), 1, 1);
			}
			// A crisp horizon line: part of the streetscape, token-derived.
			g.fillStyle = horizonCss; line(g, 0, ground, W, ground);
		},
	};
}
