"use client";

/**
 * 01-T116 — the Swirl tile: concentric rings winding into a dark centre with
 * film grain and a faint colour fringe (letcode/web/swirl.js). Radius and angle
 * buffers are built once per resize; every colour comes from WidgetColors.
 */

import { useRef } from "react";
import styles from "../widget-rail.module.css";
import { useAnimatedCanvas, type WidgetColors } from "./shared";

const RINGS = 34;
const FPS = 24;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const smooth = (a: number, b: number, x: number): number => {
	const u = clamp01((x - a) / (b - a || 1));
	return u * u * (3 - 2 * u);
};
const byte = (value: number): number => Math.round(Math.min(255, Math.max(0, value)));

function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

type Buffers = {
	w: number;
	h: number;
	img: ImageData | null;
	rad: Float32Array;
	ang: Float32Array;
};

export function SwirlWidget() {
	const host = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const energy = useRef(0);
	const buffers = useRef<Buffers>({ w: 0, h: 0, img: null, rad: new Float32Array(1), ang: new Float32Array(1) });
	const clock = useRef(0);
	const lastTime = useRef(0);
	const random = useRef(rng(7));

	const { requestFrame, ready } = useAnimatedCanvas(host, canvas, {
		fps: FPS,
		scale: (_cssWidth) => Math.min(1.5, typeof window === "undefined" ? 1 : (window.devicePixelRatio || 1)),
		energyRef: energy,
		paint: (g, w, h, tSeconds, colors: WidgetColors) => {
			const b = buffers.current;
			if (b.w !== w || b.h !== h || !b.img) {
				b.w = w;
				b.h = h;
				b.img = g.createImageData(w, h);
				b.rad = new Float32Array(Math.max(1, w * h));
				b.ang = new Float32Array(Math.max(1, w * h));
				const radius = Math.hypot(w, h) / 2 || 1;
				for (let y = 0; y < h; y += 1) {
					for (let x = 0; x < w; x += 1) {
						const dx = x - w / 2;
						const dy = y - h / 2;
						const i = y * w + x;
						b.rad[i] = Math.sqrt(dx * dx + dy * dy) / radius;
						b.ang[i] = Math.atan2(dy, dx);
					}
				}
			}
			const dt = lastTime.current ? Math.min(0.1, Math.max(0, tSeconds - lastTime.current)) : 0.04;
			lastTime.current = tSeconds;
			const boost = energy.current;
			energy.current = boost * 0.94; // the click boost decays inside paint
			clock.current += dt * (0.55 + boost);

			const d = b.img!.data;
			const L = colors.fg;
			const D = colors.bg;
			const tintColor = colors.accent;
			const t = clock.current;
			for (let i = 0; i < w * h; i += 1) {
				const r = b.rad[i] ?? 0;
				const a = b.ang[i] ?? 0;
				const warp = 0.55 * Math.sin(a * 3 + t * 0.6 + r * 9) * r
					+ 0.25 * Math.sin(a * 5 - t * 0.9) * r * r;
				const p = Math.pow(r, 0.72) * RINGS + t * 2.2 + warp * 3 + a;
				const tunnel = smooth(0.02, 0.26, r);
				const fr = 0.05 * r;
				const grain = (random.current() - 0.5) * 70;
				const kR = smooth(0.05, 0.6, Math.sin(p + fr)) * tunnel;
				const kG = smooth(0.05, 0.6, Math.sin(p)) * tunnel;
				const kB = smooth(0.05, 0.6, Math.sin(p - fr)) * tunnel;
				const o = i * 4;
				d[o] = byte(D[0] + (L[0] - D[0]) * kR + (tintColor[0] - D[0]) * fr * 0.7 + grain);
				d[o + 1] = byte(D[1] + (L[1] - D[1]) * kG + (tintColor[1] - D[1]) * fr * 0.7 + grain);
				d[o + 2] = byte(D[2] + (L[2] - D[2]) * kB + (tintColor[2] - D[2]) * fr * 0.7 + grain);
				d[o + 3] = 255;
			}
			g.putImageData(b.img!, 0, 0);
		},
	});

	const boost = (): void => {
		energy.current = Math.min(4, energy.current + 2.2);
		requestFrame();
	};

	return (
		<div
			ref={host}
			role="button"
			tabIndex={0}
			aria-label="Swirl: press to spin faster"
			className="absolute inset-0 min-w-0 min-h-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
			onPointerDown={boost}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					boost();
				}
			}}
		>
			<canvas ref={canvas} aria-hidden="true" className={`${styles.widgetCanvas ?? ""} absolute inset-0 block size-full`} />
			{!ready && <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">—</span>}
		</div>
	);
}
