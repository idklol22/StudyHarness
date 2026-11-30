/** Grove — the still night sky, moon and two pine ridges, plus swaying
 * blossom/leaf clumps, bending grass and leaves blown across in gusts.
 * Ported from LetCode web/sky.js (grove, lines 156–281). All colour comes
 * from the three role tokens; numeric levels are positions in a ramp,
 * not colours. No DOM access at module scope. */
import { bayer, canvas, dither, gust, mixRgb, noise, rgbCss, seeded, sm } from "./kit.ts";
import type { Painter, Rgb } from "./kit.ts";

export type { Painter, Rgb } from "./kit.ts";

type Col = Rgb;
type Level = readonly [ramp: readonly Col[], value: number] | null;

function dots(w: number, h: number, level: (x: number, y: number) => Level): HTMLCanvasElement {
	const cv = canvas(w, h), g = cv.getContext("2d");
	if (!g) return cv;
	const img = g.createImageData(w, h), d = img.data;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const r = level(x, y);
		if (!r) continue;
		const ramp = r[0], v = Math.max(0, r[1]);
		const lo = Math.min(ramp.length - 2, Math.floor(v));
		const c = ramp[v - lo > bayer(x, y) ? lo + 1 : lo] ?? ramp[lo]!;
		const o = (y * w + x) * 4;
		d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
	}
	g.putImageData(img, 0, 0);
	return cv;
}

export function makeGrovePainter(g: CanvasRenderingContext2D, ink: Rgb, bg: Rgb, accent: Rgb): Painter {
	let W = 1, H = 1;
	// darkest → brightest ramps, all derived from the role tokens.
	const SKY = Array.from({ length: 5 }, (_, i) => mixRgb(bg, ink, 0.03 + i * 0.22));
	const MOON = Array.from({ length: 4 }, (_, i) => mixRgb(bg, ink, 0.55 + i * 0.15));
	const FAR = Array.from({ length: 3 }, (_, i) => mixRgb(bg, ink, 0.08 + i * 0.1));
	const NEAR = Array.from({ length: 3 }, (_, i) => mixRgb(bg, ink, 0.01 + i * 0.05));
	const EMERALD = Array.from({ length: 4 }, (_, i) => mixRgb(bg, ink, 0.05 + i * 0.22));
	const TEAL = Array.from({ length: 4 }, (_, i) => mixRgb(bg, accent, 0.04 + i * 0.28));
	const MOSS = Array.from({ length: 4 }, (_, i) => mixRgb(bg, ink, 0.08 + i * 0.2));
	const SPRUCE = Array.from({ length: 4 }, (_, i) => mixRgb(bg, accent, 0.08 + i * 0.24));
	const PINK = Array.from({ length: 4 }, (_, i) => mixRgb(bg, ink, 0.22 + i * 0.26));
	const LEAVES = [EMERALD, TEAL, MOSS, SPRUCE, PINK];

	let back: HTMLCanvasElement | null = null;
	let clumps: Array<{ x: number; y: number; tone: number; ramp: readonly Col[]; spr: HTMLCanvasElement; amp: number; ph: number; tipColour: string; tips: Array<{ x: number; y: number; ph: number }> }> = [];
	let grass: Array<{ x: number; h: number; ph: number; colour: string; flower: string }> = [];
	let flying: Array<{ x: number; y: number; vx: number; vy: number; ph: number; colour: string }> = [];
	/** Previous frame's clock; a clamped delta drives the blown leaves. */
	let lastMs = 0;

	/** A clump of small pointed leaves; tone 0 is shadowed, 2 catches moonlight. */
	function clump(rnd: () => number, S: number, tone: number, ramp: readonly Col[]): HTMLCanvasElement {
		const D = Math.ceil(S * 2.6), val = new Float32Array(D * D).fill(-1), c = D / 2;
		for (let n = 0; n < 75; n++) {
			const a = rnd() * 6.283, r = Math.sqrt(rnd()) * S;
			const cx = c + Math.cos(a) * r, cy = c + Math.sin(a) * r * 0.8, rot = 0.5 + (rnd() - 0.5) * 1.6;
			const len = S * (0.17 + rnd() * 0.13), wid = len * 0.46, ux = Math.cos(rot), uy = Math.sin(rot);
			const light = 0.5 - ((cy - c) / S) * 0.55 - ((cx - c) / S) * 0.2 + (rnd() - 0.5) * 0.5;
			const base = (ramp === PINK ? [0.7, 1.25, 1.75] : [0.1, 0.8, 1.5])[tone]! + sm(light) * 1.4;
			for (let y = Math.floor(cy - len); y <= cy + len; y++) for (let x = Math.floor(cx - len); x <= cx + len; x++) {
				if (x < 0 || y < 0 || x >= D || y >= D) continue;
				const dx = x - cx, dy = y - cy, along = (dx * ux + dy * uy) / len, side = (dy * ux - dx * uy) / wid;
				if (Math.abs(along) + side * side > 1) continue;
				val[y * D + x] = Math.max(0, base - (side > 0.15 ? 0.45 : 0));
			}
		}
		return dots(D, D, (x, y) => (val[y * D + x]! < 0 ? null : [ramp, val[y * D + x]!]));
	}

	function build(w: number, h: number) {
		const rnd = seeded(41), S = Math.max(9, Math.round(h * 0.048));
		const ridge = (baseY: number, count: number, tall: number) => {
			const top = new Float32Array(w).fill(baseY);
			for (let i = 0; i < count; i++) {
				const cx = (i + rnd()) / count * w, ht = h * tall * (0.5 + rnd() * 0.7), half = ht * (0.22 + rnd() * 0.1), tier = 4 + rnd() * 4;
				for (let x = Math.max(0, Math.floor(cx - half)); x <= Math.min(w - 1, cx + half); x++) {
					const k = Math.abs(x - cx) / half, y = baseY - ht * (1 - k) + ((Math.abs(x - cx) % tier) / tier) * ht * 0.09;
					if (y < top[x]!) top[x] = y;
				}
			}
			return top;
		};
		const farR = ridge(h * 0.74, Math.round(w / 14), 0.17), nearR = ridge(h * 0.88, Math.round(w / 24), 0.22);
		const mx = w * 0.64, my = h * 0.22, mr = h * 0.072;
		back = dots(w, h, (x, y) => {
			if (y >= nearR[x]! + (x % 3)) return [NEAR, 1.1 - ((y - nearR[x]!) / h) * 8];
			if (y >= farR[x]!) return [FAR, 1.7 - sm((y - farR[x]!) / (h * 0.2)) * 1.1];
			const md = Math.hypot(x - mx, y - my);
			if (md < mr) {
				const sea = sm((noise(x * 0.075, y * 0.075, 256) - 0.45) * 3), side = sm(((x - mx) + (y - my)) / (mr * 1.7));
				return [MOON, 3 - sea * 1.35 - side * 0.9];
			}
			const sky = sm((y / h - 0.08) / 0.68) * 2.2;
			const mist = (noise(x * 0.012, y * 0.045, 256) - 0.5) * 1.1 * sm(y / h);
			return [SKY, Math.min(4, sky + mist + 2.3 * Math.pow(Math.max(0, 1 - (md - mr) / (mr * 3.6)), 2.4))];
		});
		const bg2d = back.getContext("2d");
		if (bg2d) for (let i = 0; i < 110; i++) {
			const x = (rnd() * w) | 0, y = (rnd() * h * 0.5) | 0, big = rnd() < 0.07;
			if (Math.hypot(x - mx, y - my) < mr * 3) continue;
			bg2d.fillStyle = rgbCss(MOON[big ? 2 : rnd() < 0.3 ? 1 : 0]!);
			bg2d.fillRect(x, y, 1, 1);
			if (big) { bg2d.fillRect(x - 1, y, 3, 1); bg2d.fillRect(x, y - 1, 1, 3); }
		}

		const limb = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, bow: number) => {
			const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
			for (let i = 0; i <= steps; i++) {
				const k = i / steps, ww = Math.max(1, Math.round(w0 + (w1 - w0) * k));
				bg2d?.fillRect(Math.round(x0 + (x1 - x0) * k + Math.sin(Math.PI * k) * bow - ww / 2), Math.round(y0 + (y1 - y0) * k), ww, ww > 2 ? 2 : 1);
			}
		};
		if (bg2d) bg2d.fillStyle = rgbCss(NEAR[0]!);
		const sprites = new Map(LEAVES.map((ramp) => [ramp, [0, 1, 2].map((tone) => [0, 1, 2, 3].map(() => clump(rnd, S, tone, ramp)))]));
		clumps = [];
		for (const [fx, fy, fw, fh, tw, bloom, greens] of [
			[0.2, 0.55, 0.14, 0.12, 0.022, 1, [TEAL]],
			[0.8, 0.58, 0.13, 0.11, 0.02, 1, [TEAL]],
			[0.03, 0.2, 0.36, 0.27, 0.075, 0.15, [MOSS, EMERALD, TEAL]],
			[0.97, 0.14, 0.4, 0.3, 0.085, 0.15, [SPRUCE, TEAL, EMERALD]],
		] as const) {
			const x = fx * w, y = fy * h, rw = fw * h, rh = fh * h, trunk = tw * h, foot = x + (fx < 0.5 ? -1 : 1) * trunk * 0.5;
			limb(foot, h, x, y, trunk, trunk * 0.35, (fx < 0.5 ? 1 : -1) * trunk * 0.5);
			limb(foot - trunk * 0.9, h, foot, h * 0.9, trunk * 0.25, trunk * 0.7, 0);
			limb(foot + trunk * 0.9, h, foot, h * 0.9, trunk * 0.25, trunk * 0.7, 0);
			for (let i = 0; i < 7; i++) {
				const k = 0.05 + rnd() * 0.5, bx = foot + (x - foot) * (1 - k), by = y + (h - y) * k;
				limb(bx, by, x + (rnd() - 0.5) * rw * 1.8, y + (rnd() - 0.6) * rh * 1.4, trunk * 0.28, 1, (rnd() - 0.5) * trunk);
			}
			const n = Math.round((rw * rh) / (S * S) * 3.4) + 6;
			for (let i = 0; i < n; i++) {
				const a = rnd() * 6.283, r = Math.sqrt(rnd()), ox = Math.cos(a) * r, oy = Math.sin(a) * r;
				const lit = -oy - ox * (fx < 0.5 ? -0.35 : 0.35) + (rnd() - 0.5) * 0.7;
				const tone = lit > 0.45 ? 2 : lit > -0.25 ? 1 : 0;
				const pink = rnd() < (bloom === 1 || tone === 2 ? bloom : bloom * 0.3);
				const cx = x + ox * rw, cy = y + oy * rh;
				const patch = Math.max(0, Math.min(0.999, (noise(cx * 0.028, cy * 0.028, 256) - 0.28) / 0.44));
				const ramp = pink ? PINK : greens[(patch * greens.length) | 0]!;
				clumps.push({
					x: cx, y: cy, tone, ramp, spr: sprites.get(ramp)![tone]![(rnd() * 4) | 0]!, amp: S * (0.1 + rnd() * 0.16), ph: rnd() * 6.283,
					tipColour: rgbCss(ramp[Math.min(ramp.length - 1, tone + 1)]!),
					tips: [0, 1, 2, 3].map(() => ({ x: (rnd() - 0.5) * S * 2.3, y: (rnd() - 0.5) * S * 1.9, ph: rnd() * 6.283 })),
				});
			}
		}
		clumps.sort((a, b) => a.tone - b.tone || a.y - b.y);
		grass = [];
		for (let x = 0; x < w; x += 2) {
			const tall = noise(x * 0.05, 3.5, 256);
			const ht = 3 + Math.round(h * 0.05 * tall * (0.4 + rnd())), pick = rnd(), ph = rnd() * 6.283, bloom = rnd();
			const colour = pick < 0.1 ? EMERALD[3]! : pick < 0.35 ? TEAL[2]! : pick < 0.55 ? MOSS[2]! : pick < 0.78 ? EMERALD[1]! : SPRUCE[1]!;
			grass.push({ x: x + ((rnd() * 2) | 0), h: ht, ph, colour: rgbCss(colour), flower: bloom < 0.05 ? rgbCss(PINK[2]!) : bloom < 0.07 ? rgbCss(MOON[2]!) : "" });
		}
		flying = [];
	}

	return {
		resize(w, h) { W = Math.max(1, w); H = Math.max(1, h); build(W, H); },
		frame(tMs) {
			if (!back) build(W, H);
			if (!back) return;
			const wind = gust(tMs), time = tMs / 1000;
			// A real frame delta: with dt pinned to zero the spawn condition
			// (dt > 0) never held and the flying-leaf loop was dead code.
			const dt = lastMs ? Math.min(0.05, Math.max(0, (tMs - lastMs) / 1000)) : 0;
			lastMs = tMs;
			g.drawImage(back, 0, 0);
			for (const c of clumps) {
				const pass = wind * (0.75 + 0.25 * Math.sin(time * 1.7 - c.x * 0.025));
				const dx = Math.round(pass * c.amp * (0.9 + 0.7 * Math.sin(time * 3.6 + c.ph))), dy = Math.round(pass * c.amp * 0.45 * Math.sin(time * 4.9 + c.ph * 1.7));
				g.drawImage(c.spr, Math.round(c.x - c.spr.width / 2) + dx, Math.round(c.y - c.spr.height / 2) + dy);
				g.fillStyle = c.tipColour;
				for (const l of c.tips) {
					const fx = Math.round(pass * 3 * Math.sin(time * 11 + l.ph)), fy = Math.round(pass * 2 * Math.cos(time * 9 + l.ph));
					const px = Math.round(c.x + l.x) + dx + fx, py = Math.round(c.y + l.y) + dy + fy;
					g.fillRect(px, py, 3, 1); g.fillRect(px + 1, py + 1, 3, 1);
				}
			}
			for (const b of grass) {
				const bend = wind * b.h * (0.45 + 0.25 * Math.sin(time * 5 - b.x * 0.06 + b.ph * 0.3));
				g.fillStyle = b.colour;
				for (let k = 0; k < b.h; k++) { const u = k / b.h; g.fillRect(b.x + Math.round(bend * u * u), H - 1 - k, 1, 1); }
				if (b.flower) { g.fillStyle = b.flower; g.fillRect(b.x + Math.round(bend) - 1, H - 1 - b.h, 3, 2); }
			}
			if (wind > 0.4 && flying.length < 40 && dt > 0 && Math.random() < wind * dt * 7) {
				const c = clumps[(Math.random() * clumps.length) | 0]!;
				flying.push({ x: c.x, y: c.y, vx: 25 + Math.random() * 45, vy: 4 + Math.random() * 14, ph: Math.random() * 6.283, colour: rgbCss(c.ramp[Math.random() < 0.4 ? 3 : 2]!) });
			}
			// In-place compaction: no fresh array per frame.
			let kept = 0;
			for (const l of flying) {
				l.vx += (12 + wind * 60 - l.vx) * Math.min(1, dt * 1.2);
				l.x += l.vx * dt; l.y += (l.vy + 14 * (1 - Math.min(1, wind)) + Math.sin(time * 5 + l.ph) * 14) * dt;
				const flat = Math.sin(time * 8 + l.ph) > 0;
				g.fillStyle = l.colour;
				g.fillRect(Math.round(l.x), Math.round(l.y), flat ? 3 : 2, flat ? 1 : 2);
				if (l.x < W + 4 && l.y < H + 4) flying[kept++] = l;
			}
			flying.length = kept;
		},
	};
}
