"use client";

/**
 * 01-T116 — one lifecycle for the three ambient canvas tiles. The LetCode
 * painters (pond.js, swirl.js, clouds.js) supply the pixels; this module owns
 * the theme colours, the observers, and the single rAF loop. No new deps.
 */
import { useEffect, useRef, useState } from "react";
import type { MutableRefObject, RefObject } from "react";
import { parseCssColor, type Rgb } from "@/src/core";

export { parseCssColor };
export type { Rgb };

export type WidgetColors = { bg: Rgb; fg: Rgb; accent: Rgb; muted: Rgb };

/** Canvas cannot resolve `var(...)`, so read the live theme token with a safe fallback. */
export function cssVar(name: string, fallback: string): string {
	if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return fallback;
	return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** One colour read, once per theme change. Every canvas colour goes through here. */
function readColors(): WidgetColors {
	return {
		bg: parseCssColor(cssVar("--background", "#050505"), [5, 5, 5]),
		fg: parseCssColor(cssVar("--foreground", "#f2f2f2"), [242, 242, 242]),
		accent: parseCssColor(cssVar("--lh-accent", "#d4d4d4"), [212, 212, 212]),
		muted: parseCssColor(cssVar("--muted-foreground", "#8f8f8f"), [143, 143, 143]),
	};
}

export type AnimateState = {
	visible: boolean;
	tabHidden: boolean;
	reducedMotion: boolean;
	lowPower: boolean;
};

/** Pure: animate only when the tile is on screen and the device allows motion. */
export function shouldAnimate({ visible, tabHidden, reducedMotion, lowPower }: AnimateState): boolean {
	return visible && !tabHidden && !reducedMotion && !lowPower;
}

export type AnimatedCanvasOptions = {
	fps: number;
	/** Buffer pixels per CSS pixel. A function lets the pond pick 1 or 2 by width. */
	scale: number | ((cssWidth: number) => number);
	paint: (g: CanvasRenderingContext2D, w: number, h: number, tSeconds: number, colors: WidgetColors, energy: number) => void;
	energyRef: MutableRefObject<number>;
	/** Pond only: stop the loop once the ripples have settled. */
	settle?: boolean;
};

export type AnimatedCanvas = {
	/** A click / keypress / re-entry / theme refresh calls this; never starts two loops. */
	requestFrame: () => void;
	/** False only when the 2d context is unavailable, so the tile can show `—`. */
	ready: boolean;
	/** Mirrors `shouldAnimate` for widgets gating idle timers. */
	canAnimate: boolean;
};

/** Pure hardware gate, shared with the dino game so a tile can never start a
 *  loop it refuses to animate (a frozen "running" state). */
export function isLowPower(nav: { hardwareConcurrency?: number; deviceMemory?: number } | null | undefined): boolean {
	if (!nav) return false;
	return (nav.hardwareConcurrency ?? 8) <= 2 || (nav.deviceMemory ?? 8) <= 2;
}

const lowPowerNow = (): boolean =>
	isLowPower(typeof navigator === "undefined" ? null : navigator as Navigator & { deviceMemory?: number });

export function useAnimatedCanvas(
	hostRef: RefObject<HTMLElement | null>,
	canvasRef: RefObject<HTMLCanvasElement | null>,
	options: AnimatedCanvasOptions,
): AnimatedCanvas {
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const [ready, setReady] = useState(false);
	const [canAnimate, setCanAnimate] = useState(false);
	const colorsRef = useRef<WidgetColors | null>(null);
	const rafRef = useRef(0);
	const lastRef = useRef(0);
	const sizeRef = useRef({ w: 1, h: 1 });
	const aliveRef = useRef(true);
	// Observers live in refs so `requestFrame` can nudge the loop from an event
	// handler without re-subscribing or depending on render state.
	const stateRef = useRef<AnimateState>({
		// Without IntersectionObserver there is no visibility callback. Assume
		// visible (the same seam the dino widget uses), or the ambient canvas
		// would never start its loop and clicks would only paint still frames.
		visible: typeof IntersectionObserver === "undefined",
		tabHidden: typeof document !== "undefined" && document.hidden,
		reducedMotion: false,
		lowPower: lowPowerNow(),
	});
	const requestFrameRef = useRef<() => void>(() => {});

	useEffect(() => {
		aliveRef.current = true;
		const host = hostRef.current;
		const canvas = canvasRef.current;
		if (!host || !canvas) return;
		const g = canvas.getContext("2d", { alpha: false });
		if (!g) {
			setReady(false);
			setCanAnimate(false);
			return;
		}
		setReady(true);
		colorsRef.current = readColors();

		const colors = (): WidgetColors => colorsRef.current ?? (colorsRef.current = readColors());
		const paintOnce = (): void => {
			if (!aliveRef.current) return;
			const { w, h } = sizeRef.current;
			if (w < 1 || h < 1) return;
			try {
				optionsRef.current.paint(g, w, h, performance.now() / 1000, colors(), optionsRef.current.energyRef.current);
			} catch {
				// A half-resized buffer must never crash the rail.
			}
		};
		const resize = (): void => {
			if (!aliveRef.current) return;
			const rect = typeof host.getBoundingClientRect === "function" ? host.getBoundingClientRect() : null;
			const cssWidth = rect ? rect.width : host.clientWidth;
			const cssHeight = rect ? rect.height : host.clientHeight;
			if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth < 1 || cssHeight < 1) return;
			const rawScale = optionsRef.current.scale;
			const k = typeof rawScale === "function" ? rawScale(cssWidth) : rawScale;
			const scale = Number.isFinite(k) && k > 0 ? k : 1;
			const w = Math.max(1, Math.round(cssWidth * scale));
			const h = Math.max(1, Math.round(cssHeight * scale));
			if (w === sizeRef.current.w && h === sizeRef.current.h && canvas.width === w && canvas.height === h) return;
			// Grow/shrink together: putImageData is only ever called with the
			// exact buffer size the painter allocated for these dimensions.
			canvas.width = w;
			canvas.height = h;
			sizeRef.current = { w, h };
		};

		const stop = (): void => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
		};
		const loop = (now: number): void => {
			rafRef.current = 0;
			if (!aliveRef.current || !shouldAnimate(stateRef.current)) return;
			const gap = 1000 / Math.max(1, optionsRef.current.fps);
			if (now - lastRef.current >= gap) {
				lastRef.current = now;
				paintOnce();
				// The pond decays energy inside paint; once calm it stops until
				// the next drop. Swirl and clouds leave `settle` off.
				if (optionsRef.current.settle && optionsRef.current.energyRef.current < 0.01) return;
			}
			rafRef.current = requestAnimationFrame(loop);
		};
		// One entry point for every event. `apply(true)` redraws once before
		// (re)starting the loop; `apply(false)` from a click only guarantees a
		// still frame when motion is off — never two paints for one event.
		const apply = (repaint: boolean): void => {
			if (!aliveRef.current) return;
			setCanAnimate(shouldAnimate(stateRef.current));
			if (shouldAnimate(stateRef.current)) {
				if (repaint) paintOnce();
				if (!rafRef.current) {
					lastRef.current = 0;
					rafRef.current = requestAnimationFrame(loop);
				}
			} else {
				// Reduced motion / hidden tab / offscreen / low power: one still
				// frame, no rAF. Still reacts to clicks and theme changes.
				stop();
				paintOnce();
			}
		};
		requestFrameRef.current = () => apply(false);

		const sync = (): void => apply(true);
		const onVisibility = (): void => {
			stateRef.current.tabHidden = document.hidden;
			sync();
		};
		const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-reduced-motion: reduce)")
			: null;
		const onMotion = (): void => {
			stateRef.current.reducedMotion = !!media?.matches;
			sync();
		};
		stateRef.current.reducedMotion = !!media?.matches;

		resize();
		onMotion(); // sets reducedMotion, paints one frame and starts/stops the loop

		const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { resize(); sync(); });
		ro?.observe(host);
		const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
			const entry = entries[0];
			stateRef.current.visible = !!entry?.isIntersecting;
			sync();
		});
		io?.observe(host);
		document.addEventListener("visibilitychange", onVisibility);
		media?.addEventListener?.("change", onMotion);

		let mo: MutationObserver | null = null;
		if (typeof MutationObserver !== "undefined") {
			mo = new MutationObserver(() => {
				colorsRef.current = readColors();
				sync();
			});
			mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
		}

		return () => {
			aliveRef.current = false;
			stop();
			requestFrameRef.current = () => {};
			ro?.disconnect();
			io?.disconnect();
			mo?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
			media?.removeEventListener?.("change", onMotion);
		};
	}, [canvasRef, hostRef]);

	const requestFrame = (): void => requestFrameRef.current();
	return { requestFrame, ready, canAnimate };
}
