/**
 * Neon Drive: striped sunset, jagged mountains, a perspective road and palms
 * rushing past, with the car in the foreground (web/scenes.js 137–224).
 * Every colour is a ramp between the theme's `bg` and `scenePeak` (`ink`),
 * with `accent` for the neon. The backdrop and the palm sprite are built once
 * per resize; frames only draw them and the moving parts.
 */
import {
	bayer, canvas, dither, line, mixRgb, rgbCss, seeded, sm,
	type Painter, type Rgb,
} from "./kit.ts";

export type { Painter, Rgb } from "./kit.ts";

const poly = (g: CanvasRenderingContext2D, pts: ReadonlyArray<readonly [number, number]>) => {
	g.beginPath();
	pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
	g.closePath();
	g.fill();
};

export function makeDrivePainter(
	g: CanvasRenderingContext2D, ink: Rgb, bg: Rgb, accent: Rgb,
): Painter {
	// Sunset and sun ramps: darkest = bg, brightest = ink, the sun tinted with accent.
	const SKY = Array.from({ length: 6 }, (_, i) => mixRgb(bg, ink, i / 5));
	const SUN = Array.from({ length: 5 }, (_, i) => mixRgb(mixRgb(bg, accent, 0.55), ink, i / 4));
	const GROUND = Array.from({ length: 3 }, (_, i) => mixRgb(bg, accent, 0.12 + i * 0.16));
	const MOUNTAIN = mixRgb(bg, accent, 0.22);
	const WIRE = mixRgb(bg, ink, 0.85);
	const NEON = mixRgb(bg, accent, 0.9);
	const DASH = mixRgb(bg, ink, 0.7);
	const DARK = mixRgb(bg, ink, 0.04);
	const GLASS = mixRgb(bg, ink, 0.55);
	const BODY = mixRgb(bg, accent, 0.35);
	const TAIL = mixRgb(bg, accent, 0.75);
	const trim = rgbCss(accent, 0.55);
	const dashCss = rgbCss(DASH);
	const darkCss = rgbCss(DARK);
	const bodyCss = rgbCss(BODY);
	const shadowCss = rgbCss(accent, 0.22);
	const glassCss = rgbCss(mixRgb(bg, accent, 0.5));
	const wireCss = rgbCss(WIRE);
	const tailCss = rgbCss(TAIL);
	const inkCss = rgbCss(ink);

	let W = 1, H = 1;
	let back: HTMLCanvasElement | null = null;
	let palm: HTMLCanvasElement | null = null;
	let palms: Array<{ z: number; side: number }> = [];
	let palmOrder: number[] = [];
	let dist = 0;

	const resize = (w: number, h: number) => {
		W = Math.max(1, w); H = Math.max(1, h);
		dist = 0;
		const hz = Math.round(H * 0.56), cx = W / 2, deep = H - hz;
		const sunR = H * 0.24, sunY = hz - sunR * 0.5;
		back = dither(W, H, (x, y) => {
			if (y >= hz) return [GROUND, 1.7 - ((y - hz) / deep) * 3.2] as const;
			const d = Math.hypot(x - cx, y - sunY);
			if (d < sunR) {
				const low = (y - (sunY - sunR)) / (hz - sunY + sunR);
				const gap = low > 0.45 && (y % 9) < (low - 0.45) * 13;
				if (!gap) return [SUN, 4 - low * 3.8] as const;
			}
			return [SKY, Math.pow(y / hz, 1.7) * 4.7 + Math.max(0, 1 - (d - sunR) / (sunR * 1.2)) * 0.8] as const;
		});
		const b = back.getContext("2d")!;
		const rnd = seeded(131);
		for (let i = 0; i < 160; i++) {
			const x = (rnd() * W) | 0, y = (rnd() * hz * 0.55) | 0;
			b.fillStyle = rgbCss(ink, 0.25 + rnd() * 0.6);
			b.fillRect(x, y, 1, 1);
		}
		const range = (from: number, to: number, peak: number) => {
			const pts: Array<readonly [number, number]> = [[from, hz]];
			for (let i = 1; i < 12; i++) {
				const k = i / 12;
				pts.push([from + (to - from) * k, hz - Math.sin(Math.PI * k) * peak * (0.45 + rnd() * 0.75)]);
			}
			pts.push([to, hz]);
			b.fillStyle = rgbCss(MOUNTAIN);
			poly(b, pts);
			for (let i = 1; i < pts.length; i++) {
				b.fillStyle = rgbCss(accent, 0.45);
				line(b, pts[i]![0], pts[i]![1], (pts[i]![0] + pts[i - 1]![0]) / 2 + (rnd() - 0.5) * 20, hz);
				b.fillStyle = rgbCss(WIRE);
				line(b, pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]);
			}
		};
		range(-W * 0.08, W * 0.36, H * 0.2);
		range(W * 0.64, W * 1.08, H * 0.23);
		b.fillStyle = trim;
		for (let i = -16; i <= 16; i++) if (Math.abs(i) > 3) line(b, cx + i * 2, hz, cx + i * W * 0.17, H);
		b.fillStyle = rgbCss(DARK);
		poly(b, [[cx - 4, hz], [cx + 4, hz], [cx + W * 0.4, H], [cx - W * 0.4, H]]);
		b.fillStyle = rgbCss(WIRE);
		line(b, cx - 4, hz, cx - W * 0.4, H);
		line(b, cx + 4, hz, cx + W * 0.4, H);
		b.fillStyle = rgbCss(accent, 0.65);
		b.fillRect(0, hz, W, 1);

		// The palm sprite is a small offscreen canvas, rebuilt only on resize.
		palm = canvas(90, 130);
		const s = palm.getContext("2d")!;
		const r = seeded(7);
		s.fillStyle = rgbCss(DARK);
		for (let y = 34; y < palm.height; y++) {
			const k = (y - 34) / (palm.height - 34), tw = Math.round(3 + k * 4);
			s.fillRect(Math.round(45 + Math.sin(k * 2.2) * 8 - tw / 2), y, tw, 1);
		}
		for (const a of [-3.05, -2.55, -2.0, -1.35, -0.85, -0.35, 0.05]) {
			let x = 45, y = 36, dir = a;
			for (let i = 0; i < 40; i++) {
				x += Math.cos(dir); y += Math.sin(dir); dir += (Math.cos(a) < 0 ? -1 : 1) * 0.035;
				const leaf = Math.round((1 - i / 40) * 9 * (0.6 + r() * 0.5));
				s.fillRect(Math.round(x), Math.round(y), 2, 2);
				if (i % 2 === 0) s.fillRect(Math.round(x), Math.round(y), 1, leaf);
			}
		}
		palms = Array.from({ length: 10 }, (_, i) => ({ z: 1 + (i >> 1) * 2.4, side: i % 2 ? 1 : -1 }));
		palmOrder = palms.map((_, i) => i);
	};

	const frame = (tMs: number) => {
		if (!back || !palm) return;
		const t = tMs / 1000, hz = Math.round(H * 0.56), cx = W / 2, deep = H - hz;
		const speed = 1.6; // no wind input in the harness: cruise at a steady pace
		dist += speed * 0.05;
		g.drawImage(back, 0, 0);
		for (let i = 0; i < 18; i++) {
			const z = ((i - dist * 1.4) % 18 + 18) % 18 + 0.9, y = Math.round(hz + deep / z);
			if (y >= H) continue;
			const half = (W * 0.4) * (y - hz) / deep + 4;
			g.fillStyle = trim;
			g.fillRect(0, y, Math.max(0, Math.round(cx - half)), 1);
			g.fillRect(Math.round(cx + half), y, W, 1);
		}
		for (let i = 0; i < 14; i++) {
			const z = ((i - dist * 1.4) % 14 + 14) % 14 + 0.9;
			const y0 = hz + deep / (z + 0.45), y1 = Math.min(H, hz + deep / z), w = Math.max(1, Math.round(5 / z));
			g.fillStyle = dashCss;
			g.fillRect(Math.round(cx - w / 2), Math.round(y0), w, Math.max(0, Math.round(y1 - y0)));
		}
		for (const p of palms) { p.z -= speed * 0.05; if (p.z < 0.75) p.z += 13 - 1; }
		// Sort indices in the preallocated array: no per-frame array clone.
		palmOrder.sort((a, b) => palms[b]!.z - palms[a]!.z);
		for (const index of palmOrder) {
			const p = palms[index]!;
			const sc = Math.min(3.4, 2.3 / p.z * (H / 430));
			const w = Math.round(palm.width * sc), h = Math.round(palm.height * sc);
			const x = cx + p.side * W * 0.55 / p.z, y = hz + deep * 0.9 / p.z;
			g.globalAlpha = Math.min(1, (13 - p.z) / 3);
			g.save();
			g.translate(Math.round(x), Math.round(y));
			g.scale(p.side, 1);
			g.drawImage(palm, Math.round(-w / 2), -h, w, h);
			g.restore();
			g.globalAlpha = 1;
		}
		// Car: body, windshield, wheels, tail lights and the little sway.
		const cw = Math.round(W * 0.085), chh = Math.round(H * 0.075);
		const x = Math.round(cx - cw / 2 + Math.sin(t * 0.6) * W * 0.012);
		const y = Math.round(H * 0.86 + (Math.sin(t * 14) > 0.6 ? 1 : 0));
		g.fillStyle = shadowCss;
		g.fillRect(x - 4, y + chh - 2, cw + 8, 5);
		g.fillStyle = darkCss;
		g.fillRect(x + 2, y + chh - 6, 11, 9);
		g.fillRect(x + cw - 13, y + chh - 6, 11, 9);
		g.fillStyle = bodyCss;
		poly(g, [[x + cw * 0.22, y], [x + cw * 0.78, y], [x + cw * 0.9, y + chh * 0.42], [x + cw * 0.1, y + chh * 0.42]]);
		g.fillStyle = glassCss;
		poly(g, [[x + cw * 0.27, y + chh * 0.08], [x + cw * 0.73, y + chh * 0.08], [x + cw * 0.8, y + chh * 0.36], [x + cw * 0.2, y + chh * 0.36]]);
		g.fillStyle = bodyCss;
		g.fillRect(x, Math.round(y + chh * 0.4), cw, Math.round(chh * 0.5));
		g.fillStyle = wireCss;
		g.fillRect(x, Math.round(y + chh * 0.4), cw, 1);
		g.fillStyle = tailCss;
		g.fillRect(x + 3, Math.round(y + chh * 0.56), Math.round(cw * 0.27), 3);
		g.fillRect(x + cw - 3 - Math.round(cw * 0.27), Math.round(y + chh * 0.56), Math.round(cw * 0.27), 3);
		g.fillStyle = inkCss;
		g.fillRect(Math.round(x + cw * 0.4), Math.round(y + chh * 0.66), Math.round(cw * 0.2), 4);
	};

	return { frame, resize };
}
