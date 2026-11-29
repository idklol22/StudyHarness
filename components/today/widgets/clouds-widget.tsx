"use client";

/**
 * T116 — halftone clouds, ported from LetCode's clouds.js. Deterministic puff
 * heaps drift over an opaque sky; every pixel is one of two theme colours,
 * chosen by a 4×4 Bayer dither over value noise. Click (or Enter/Space) sends
 * a gust; the shared hook owns the still-frame lifecycle.
 */

import { useRef } from "react";
import { useAnimatedCanvas } from "./shared";
import styles from "../widget-rail.module.css";

type Puff = { x: number; y: number; r: number; z: number };

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const LCG_A = 1664525;
const LCG_C = 1013904223;

function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => ((s = (s * LCG_A + LCG_C) >>> 0) / 4294967296);
}

const smooth = (u: number): number => u * u * (3 - 2 * u);

/** Deterministic 256×256 value-noise table, seeded once with 7. */
function makeNoise(): Float32Array {
	const random = rng(7);
	const table = new Float32Array(256 * 256);
	for (let i = 0; i < table.length; i += 1) table[i] = random();
	return table;
}
const NOISE = makeNoise();

function vnoise(x: number, y: number): number {
	const xi = Math.floor(x), yi = Math.floor(y);
	const xf = smooth(x - xi), yf = smooth(y - yi);
	const x0 = xi & 255, x1 = (xi + 1) & 255;
	const y0 = (yi & 255) << 8, y1 = ((yi + 1) & 255) << 8;
	const a = NOISE[y0 | x0] ?? 0, b = NOISE[y0 | x1] ?? 0;
	const c = NOISE[y1 | x0] ?? 0, d = NOISE[y1 | x1] ?? 0;
	return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}

/** A few cloud banks, each a heap of round puffs, back to front. */
function makePuffs(w: number, h: number): Puff[] {
	const random = rng(7);
	const puffs: Puff[] = [];
	const banks = Math.max(3, Math.round(w / 70));
	for (let b = 0; b < banks; b += 1) {
		const cx = (b + 0.2 + random() * 0.5) / banks * w * 1.4;
		const z = 0.35 + random() * 0.65;
		const baseY = h * (0.78 + 0.3 * z);
		const size = h * (0.13 + 0.17 * z);
		const n = 7 + Math.round(random() * 5);
		const tall = 0.8 + random() * 0.7;
		for (let i = 0; i < n; i += 1) {
			const k = n > 1 ? i / (n - 1) : 0.5;
			const s = Math.sin(Math.PI * k);
			const r = size * (0.32 + 0.4 * s) * (0.8 + random() * 0.4);
			puffs.push({
				x: cx + (k - 0.5) * size * 2.6 + (random() - 5) * size * 0.035,
				y: baseY - size * tall * 1.15 * s * (0.75 + random() * 0.3),
				r, z,
			});
		}
	}
	puffs.sort((p, q) => p.z - q.z || p.y - q.y);
	return puffs;
}

type Geo = { w: number; h: number; img: ImageData | null; val: Float32Array | null; puffs: Puff[] };

export function CloudsWidget() {
	const host = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const energy = useRef(0);
	const geometry = useRef<Geo>({ w: 0, h: 0, img: null, val: null, puffs: [] });
	const lastTime = useRef(0);
	const clock = useRef(7);

	const { requestFrame, ready } = useAnimatedCanvas(host, canvas, {
		fps: 12,
		scale: 1,
		energyRef: energy,
		paint: (g, w, h, tSeconds, colors, gustNow) => {
			const geo = geometry.current;
			if (geo.w !== w || geo.h !== h || !geo.img || !geo.val) {
				geo.w = w;
				geo.h = h;
				geo.img = g.createImageData(w, h);
				geo.val = new Float32Array(w * h);
				geo.puffs = makePuffs(w, h);
			}
			const img = geo.img;
			const val = geo.val;
			if (!img || !val) return;

			// ~12 fps: drift slowly, sped up by a decaying gust.
			const dt = lastTime.current ? Math.min(0.2, tSeconds - lastTime.current) : 0.08;
			lastTime.current = tSeconds;
			clock.current += dt * (0.25 + gustNow);
			energy.current *= 0.93;
			if (energy.current < 0.001) energy.current = 0;
			const t = clock.current;

			// Palette is the two theme colours ordered dark → light.
			const lum = (c: readonly [number, number, number]): number => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
			const dark = lum(colors.bg) <= lum(colors.fg) ? colors.bg : colors.fg;
			const light = dark === colors.bg ? colors.fg : colors.bg;

			const data = img.data;
			const span = w * 1.4;
			const sc = 3 / w;

			for (let y = 0; y < h; y += 1) {
				const fy = y / h;
				for (let x = 0; x < w; x += 1) {
					val[y * w + x] = fy * fy * 0.07 + (vnoise(x * 0.04 + t * 0.3, y * 0.04) - 0.5) * 0.05;
				}
			}
			for (const puff of geo.puffs) {
				const px = ((puff.x - t * w * 0.05 * (0.6 + puff.z)) % span + span) % span - w * 0.2;
				const r = puff.r;
				const r2 = r * r;
				const x0 = Math.max(0, Math.floor(px - r));
				const x1 = Math.min(w - 1, Math.ceil(px + r));
				const y0 = Math.max(0, Math.floor(puff.y - r));
				const y1 = Math.min(h - 1, Math.ceil(puff.y + r));
				for (let y = y0; y <= y1; y += 1) {
					const dy = y - puff.y;
					for (let x = x0; x <= x1; x += 1) {
						const dx = x - px;
						const q = (dx * dx + dy * dy) / r2;
						if (q >= 1) continue;
						const edge = Math.min(1, (1 - q) * 6);
						const down = (dy + r) / (2 * r);
						const fold = vnoise(x * sc * 5 + 40, y * sc * 5 + t * 0.2) * 0.6
							+ vnoise(x * sc * 11, y * sc * 11) * 0.4;
						const lit = Math.min(1, (1.08 - Math.pow(down, 1.2) * 0.95) * (0.42 + 0.58 * puff.z) + (fold - 0.5) * 0.28);
						const i = y * w + x;
						val[i] = (val[i] ?? 0) + (lit - (val[i] ?? 0)) * edge;
					}
				}
			}
			for (let y = 0; y < h; y += 1) {
				for (let x = 0; x < w; x += 1) {
					const i = y * w + x;
					const on = (val[i] ?? 0) > (BAYER[(x & 3) + ((y & 3) << 2)] ?? 1);
					const c = on ? light : dark;
					const o = i * 4;
					data[o] = c[0];
					data[o + 1] = c[1];
					data[o + 2] = c[2];
					data[o + 3] = 255;
				}
			}
			g.putImageData(img, 0, 0);
		},
	});

	/** A gust advances the drift a little even when only one still frame is drawn. */
	const gust = (): void => {
		energy.current = Math.min(1.2, energy.current + 0.6);
		if (energy.current <= 0.6) clock.current += 0.3;
		requestFrame();
	};

	return (
		<div
			ref={host}
			tabIndex={0}
			role="button"
			aria-label="Clouds: click or press Enter for a gust"
			className="absolute inset-0 min-h-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
			onPointerDown={gust}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					gust();
				}
			}}
		>
			<canvas ref={canvas} aria-hidden="true" className={`${styles.widgetCanvas ?? ""} absolute inset-0 block size-full`} />
			{!ready && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground">—</span>}
		</div>
	);
}
