"use client";

/**
 * 02-T117 — the mini dino runner. The pixel bitmaps follow the classic
 * LetCode/Chrome dino sprite set (DINO, RUN×2, STAND, CACTI×2, CLOUD). Every
 * colour comes from the theme tokens through T116's cssVar / parseCssColor,
 * and one rAF loop drives the game only while it is running and on screen.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "../widget-rail.module.css";
import { cssVar, isLowPower, parseCssColor, shouldAnimate, type Rgb } from "./shared";

/** A row of '#' ink pixels; rows may be short and are padded to the sprite width. */
type Bitmap = readonly string[];

/* A small side-on T-rex: tail left, head and eye right, two legs below. */
const DINO: Bitmap = [
	"...........#####",
	"..........######",
	".........#######",
	".......#####.###",
	"......######.###",
	".....###########",
	"....###########.",
	"...###########..",
	"..##########....",
	".#####..........",
	"####............",
	".###............",
	"..###...##......",
	"..####.###......",
];

const STAND: Bitmap = [
	"...........#####",
	"..........######",
	".........#######",
	".......#####.###",
	"......######.###",
	".....###########",
	"....###########.",
	"...###########..",
	"..##########....",
	".#####..........",
	"####............",
	".###............",
	"..###...##......",
	"..###...##......",
];

const RUN_0: Bitmap = [
	"...........#####",
	"..........######",
	".........#######",
	".......#####.###",
	"......######.###",
	".....###########",
	"....###########.",
	"...###########..",
	"..##########....",
	".#####..........",
	"####............",
	".###............",
	"..###...........",
	".####...........",
];

const RUN_1: Bitmap = [
	"...........#####",
	"..........######",
	".........#######",
	".......#####.###",
	"......######.###",
	".....###########",
	"....###########.",
	"...###########..",
	"..##########....",
	".#####..........",
	"####............",
	".###..##........",
	"..###..##.......",
	"...###..........",
];

const CACTUS_SMALL: Bitmap = [
	"..###..",
	"..###..",
	"..###..",
	".#####.",
	"#######",
	"..###..",
	"..###..",
	"..###..",
	"..###..",
	".#####.",
];

const CACTUS_BIG: Bitmap = [
	"....####....",
	"....####....",
	".##########.",
	"##.########.",
	"############",
	"############",
	".##.######..",
	"...######...",
	"...######...",
	"...######...",
	"...######...",
	"...######...",
	"...######...",
	"..########..",
];

const CLOUD: Bitmap = [
	".....#####.....",
	"...#########...",
	".#############.",
	"###############",
];

const SPRITE_WIDTH = (bitmap: Bitmap): number => bitmap.reduce((max, row) => Math.max(max, row.length), 0);
const DINO_W = SPRITE_WIDTH(DINO);
const DINO_H = DINO.length;
const BEST_KEY = "lh.widget.dino.best";
const JUMP_VY = -235;
const GRAVITY_HELD = 640;
const GRAVITY_RELEASED = 1350;
const RUN_SPEED = 130;
const STEP = 12;

type Mode = "idle" | "running" | "over";
type Cactus = { x: number; y: number; bitmap: Bitmap; width: number; height: number; passed: boolean };
type Game = {
	mode: Mode;
	y: number;
	vy: number;
	held: boolean;
	paused: boolean;
	visible: boolean;
	tabHidden: boolean;
	reduced: boolean;
	distance: number;
	spawnIn: number;
	cacti: Cactus[];
	frame: number;
};

/** One gate for both the rAF loop and input: never start a game that cannot
 *  move (low power, reduced motion, hidden tab or an offscreen tile). */
export function dinoCanAnimate(state: Game): boolean {
	const nav = typeof navigator === "undefined" ? null : navigator as Navigator & { deviceMemory?: number };
	return shouldAnimate({
		visible: state.visible,
		tabHidden: state.tabHidden,
		reducedMotion: state.reduced,
		lowPower: isLowPower(nav),
	});
}

function readBest(): number {
	try {
		if (typeof window === "undefined" || typeof window.localStorage === "undefined") return 0;
		const raw = window.localStorage.getItem(BEST_KEY);
		const value = raw === null ? 0 : Number(raw);
		return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
	} catch {
		return 0;
	}
}

function writeBest(value: number): void {
	try {
		if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
			window.localStorage.setItem(BEST_KEY, String(value));
		}
	} catch {
		// A denied storage must never stop the game.
	}
}

function paintBitmap(
	g: CanvasRenderingContext2D,
	bitmap: Bitmap,
	artX: number,
	artY: number,
	p: number,
	color: string,
): void {
	g.fillStyle = color;
	const width = SPRITE_WIDTH(bitmap);
	for (let row = 0; row < bitmap.length; row += 1) {
		const line = bitmap[row] ?? "";
		for (let col = 0; col < width; col += 1) {
			if (line[col] !== "#") continue;
			g.fillRect(Math.round((artX + col) * p), Math.round((artY + row) * p), p, p);
		}
	}
}

export function DinoWidget() {
	const host = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const g = useRef<CanvasRenderingContext2D | null>(null);
	const raf = useRef(0);
	const last = useRef(0);
	const ink = useRef<Rgb>([242, 242, 242]);
	const dim = useRef<Rgb>([143, 143, 143]);
	const game = useRef<Game>({
		mode: "idle",
		y: 0,
		vy: 0,
		held: false,
		paused: false,
		// Without IntersectionObserver there is no visibility callback, so the
		// game must assume it is visible or input would do nothing forever.
		visible: typeof IntersectionObserver === "undefined",
		tabHidden: typeof document !== "undefined" && document.hidden,
		reduced: false,
		distance: 0,
		spawnIn: 1.4,
		cacti: [],
		frame: 0,
	});
	const syncRef = useRef<() => void>(() => {});
	const [mode, setMode] = useState<Mode>("idle");
	const [score, setScore] = useState(0);
	const [best, setBest] = useState(0);
	const [reduced, setReduced] = useState(false);

	const bestRef = useRef(0);
	bestRef.current = best;

	const colors = useCallback((): void => {
		ink.current = parseCssColor(cssVar("--color-foreground", "#f2f2f2"), [242, 242, 242]);
		dim.current = parseCssColor(cssVar("--color-muted-foreground", "#8f8f8f"), [143, 143, 143]);
	}, []);

	const rgba = (rgb: Rgb, alpha: number): string =>
		`rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;

	/** Paint one frame in art units; a still frame is the same painter at dt = 0. */
	const paint = useCallback((): void => {
		const element = canvas.current;
		const ctx = g.current;
		if (!element || !ctx) return;
		const w = element.width;
		const h = element.height;
		if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return;
		// canvas.height is already a device-pixel buffer; one art pixel is P.
		const p = Math.max(2, Math.round(h / 78));
		const artW = Math.max(1, Math.floor(w / p));
		const ground = Math.max(DINO_H + 1, Math.floor(h / p) - 10);
		const state = game.current;
		const inkColor = rgba(ink.current, 1);
		const dimColor = rgba(dim.current, 0.45);

		ctx.clearRect(0, 0, w, h);
		ctx.fillStyle = dimColor;
		ctx.fillRect(0, Math.round(ground * p), w, Math.max(1, Math.round(p * 0.5)));

		// A single slow cloud drifts across the upper third.
		const cloudW = SPRITE_WIDTH(CLOUD);
		const cloudX = Math.floor(artW * 0.72 - state.distance * 0.06) % (artW + cloudW + 8);
		paintBitmap(ctx, CLOUD, cloudX < -cloudW ? cloudX + artW + cloudW + 8 : cloudX, 8, p, rgba(dim.current, 0.35));

		for (const cactus of state.cacti) {
			paintBitmap(ctx, cactus.bitmap, Math.round(cactus.x), Math.round(cactus.y), p, inkColor);
		}

		let sprite: Bitmap = STAND;
		if (state.mode === "running") {
			sprite = state.y < ground - DINO_H - 1 ? DINO : (state.frame % 2 === 0 ? RUN_0 : RUN_1);
		} else if (state.mode === "over") {
			sprite = DINO;
		}
		paintBitmap(ctx, sprite, 10, Math.round(state.y), p, inkColor);
	}, []);

	const resize = useCallback((): void => {
		const element = host.current;
		const buffer = canvas.current;
		if (!element || !buffer || typeof element.getBoundingClientRect !== "function") return;
		const rect = element.getBoundingClientRect();
		const cssWidth = rect ? rect.width : element.clientWidth;
		const cssHeight = rect ? rect.height : element.clientHeight;
		if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth < 1 || cssHeight < 1) return;
		const dpr = typeof window === "undefined" || !Number.isFinite(window.devicePixelRatio)
			? 1 : Math.min(2, Math.max(1, window.devicePixelRatio));
		const width = Math.max(1, Math.ceil(cssWidth * dpr));
		const height = Math.max(1, Math.ceil(cssHeight * dpr));
		if (buffer.width === width && buffer.height === height) return;
		buffer.width = width;
		buffer.height = height;
		if (!g.current) g.current = buffer.getContext("2d");
	}, []);

	/** Every state change funnels through here: at most one loop, one still frame. */
	const sync = useCallback((): void => {
		const state = game.current;
		const alive = state.mode === "running" && !state.paused;
		const animate = alive && dinoCanAnimate(state);
		if (animate) {
			if (!raf.current) {
				last.current = 0;
				raf.current = requestAnimationFrame(loopRef.current);
			}
		} else {
			if (raf.current) cancelAnimationFrame(raf.current);
			raf.current = 0;
			paint();
		}
	}, [paint]);

	const loopRef = useRef<(now: number) => void>(() => {});
	loopRef.current = (now: number): void => {
		raf.current = 0;
		const state = game.current;
		if (state.mode !== "running" || state.paused || state.tabHidden || !state.visible || state.reduced) return;
		const dt = last.current ? Math.min(0.05, Math.max(0, (now - last.current) / 1000)) : 0;
		last.current = now;

		const buffer = canvas.current;
		const unit = buffer ? Math.max(2, Math.round(buffer.height / 78)) : 2;
		const ground = buffer ? Math.max(DINO_H + 1, Math.floor(buffer.height / unit) - 10) : DINO_H + 1;
		const artW = buffer ? Math.floor(buffer.width / unit) : 80;

		// Hold a jump to soften gravity; releasing it drops the dino faster.
		if (state.y < ground - DINO_H) {
			const gravity = state.held && state.vy < 0 ? GRAVITY_HELD : GRAVITY_RELEASED;
			state.vy += gravity * dt;
			state.y += state.vy * dt;
			if (state.y >= ground - DINO_H) {
				state.y = ground - DINO_H;
				state.vy = 0;
			}
		}

		state.distance += RUN_SPEED * dt;
		const nextScore = Math.floor(state.distance / STEP);
		if (nextScore !== score) setScore(nextScore);
		state.frame = Math.floor(state.distance / 9);
		state.spawnIn -= dt;
		if (state.spawnIn <= 0) {
			const big = Math.random() < 0.45;
			const bitmap = big ? CACTUS_BIG : CACTUS_SMALL;
			state.cacti.push({
				x: artW + 4,
				y: ground - bitmap.length,
				bitmap,
				width: SPRITE_WIDTH(bitmap),
				height: bitmap.length,
				passed: false,
			});
			state.spawnIn = 1.1 + Math.random() * 0.9;
		}
		state.cacti = state.cacti.filter((cactus) => cactus.x + cactus.width > 0);
		for (const cactus of state.cacti) {
			cactus.x -= RUN_SPEED * dt;
			if (!cactus.passed && cactus.x + cactus.width < 10) cactus.passed = true;
			const overlapX = 10 + DINO_W - 2 > cactus.x + 1 && 10 + 1 < cactus.x + cactus.width - 1;
			const overlapY = state.y + DINO_H - 2 > cactus.y + 1 && state.y + 1 < cactus.y + cactus.height - 1;
			if (overlapX && overlapY) {
				state.mode = "over";
				state.vy = 0;
				const final = Math.floor(state.distance / STEP);
				if (final > bestRef.current) {
					bestRef.current = final;
					writeBest(final);
					setBest(final);
				}
				setMode("over");
				break;
			}
		}

		paint();
		if (state.mode === "running") raf.current = requestAnimationFrame(loopRef.current);
	};

	const jump = useCallback((): void => {
		const state = game.current;
		// No animation means no game: low-power and reduced-motion tiles would
		// otherwise show a frozen "running" score that never changes.
		if (!dinoCanAnimate(state)) return;
		if (state.mode === "idle" || state.mode === "over") {
			state.mode = "running";
			const buffer = canvas.current;
			const p = buffer ? Math.max(2, Math.round(buffer.height / 78)) : 2;
			const ground = buffer ? Math.max(DINO_H + 1, Math.floor(buffer.height / p) - 10) : DINO_H + 1;
			state.y = ground - DINO_H;
			state.vy = JUMP_VY;
			state.held = true;
			state.distance = 0;
			state.spawnIn = 1.4;
			state.cacti = [];
			setScore(0);
			setMode("running");
		} else if (state.y >= 0 && state.vy === 0) {
			state.vy = JUMP_VY;
			state.held = true;
		}
		sync();
	}, [sync]);

	useEffect(() => {
		colors();
		setBest(readBest());
		const element = host.current;
		const buffer = canvas.current;
		if (!element || !buffer) return;
		resize();
		g.current = buffer.getContext("2d");

		const state = game.current;
		const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-reduced-motion: reduce)")
			: null;
		const onMotion = (): void => {
			state.reduced = !!media?.matches;
			setReduced(state.reduced);
			// Keep the game state in step with the label: resetting only React's
			// mode leaves game.current.mode "running", so turning motion back on
			// would re-arm the loop behind a stale "SPACE OR TAP TO START" prompt.
			if (state.reduced) { state.mode = "idle"; setMode("idle"); }
			sync();
		};
		const onVisibility = (): void => { state.tabHidden = document.hidden; sync(); };
		const onFocus = (): void => { state.paused = false; sync(); };
		const onBlur = (): void => { state.paused = true; state.held = false; sync(); };
		const onEnter = (): void => { state.paused = false; sync(); };
		const onLeave = (): void => { state.paused = true; state.held = false; sync(); };
		state.reduced = !!media?.matches;
		setReduced(state.reduced);
		state.tabHidden = typeof document !== "undefined" && document.hidden;

		const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { resize(); sync(); });
		ro?.observe(element);
		const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
			state.visible = !!entries[0]?.isIntersecting;
			sync();
		});
		io?.observe(element);
		let mo: MutationObserver | null = null;
		if (typeof MutationObserver !== "undefined") {
			mo = new MutationObserver(() => { colors(); paint(); });
			mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
		}
		document.addEventListener("visibilitychange", onVisibility);
		media?.addEventListener?.("change", onMotion);
		element.addEventListener("focus", onFocus);
		element.addEventListener("blur", onBlur);
		element.addEventListener("pointerenter", onEnter);
		element.addEventListener("pointerleave", onLeave);
		sync();

		return () => {
			if (raf.current) cancelAnimationFrame(raf.current);
			raf.current = 0;
			ro?.disconnect();
			io?.disconnect();
			mo?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
			media?.removeEventListener?.("change", onMotion);
			element.removeEventListener("focus", onFocus);
			element.removeEventListener("blur", onBlur);
			element.removeEventListener("pointerenter", onEnter);
			element.removeEventListener("pointerleave", onLeave);
			syncRef.current = () => {};
		};
	}, [colors, paint, resize, sync]);

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== " " && event.key !== "Spacebar" && event.key !== "ArrowUp" && event.key !== "Enter") return;
		// Modified combinations belong to their own shortcuts, not the game.
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
		// The game only responds when it itself owns focus, never from a nested input.
		if (event.target !== event.currentTarget) return;
		event.preventDefault();
		event.stopPropagation(); // never let arrow keys flip the rail's page
		if (event.repeat) return;
		game.current.held = true;
		jump();
	};

	const onKeyUp = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== " " && event.key !== "Spacebar" && event.key !== "ArrowUp" && event.key !== "Enter") return;
		event.stopPropagation();
		game.current.held = false;
	};

	const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		// A tap must not also start the rail's page drag or long press.
		event.stopPropagation();
		if (event.button !== 0) return;
		// Global Tab handling makes the tile hard to reach by keyboard; tapping
		// it focuses the game so Space/ArrowUp work immediately afterwards.
		try { host.current?.focus({ preventScroll: true }); } catch { /* older webviews */ }
		game.current.held = true;
		game.current.paused = false;
		jump();
	};

	const onPointerUp = (): void => { game.current.held = false; };

	const label = reduced ? "MOTION REDUCED"
		: mode === "over" ? "GAME OVER"
			: mode === "idle" ? "SPACE OR TAP TO START" : "";

	return (
		<div
			ref={host}
			tabIndex={0}
			role="button"
			aria-label="Dino game — Space, Enter or Arrow Up to jump, tap to start"
			onKeyDown={onKeyDown}
			onKeyUp={onKeyUp}
			onPointerDown={onPointerDown}
			onPointerUp={onPointerUp}
			className="absolute inset-0 min-w-0 min-h-0 cursor-pointer overflow-hidden focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
		>
			<canvas ref={canvas} aria-hidden="true" className={`${styles.dinoCanvas ?? ""} absolute inset-0 block size-full`} />
			<div className="pointer-events-none absolute right-2 top-2 flex flex-col items-end gap-0.5 text-right">
				<span className="text-[10px] font-semibold tabular-nums text-foreground">
					HI {String(best).padStart(5, "0")}
				</span>
				{mode === "running" && (
					<span className="text-[10px] tabular-nums text-muted-foreground">{String(score).padStart(5, "0")}</span>
				)}
			</div>
			{/* Idle/over text lives in a dedicated band below the ground line so
			    it never sits on top of the sprite in short tiles. */}
			{label && (
				<div className="pointer-events-none absolute inset-x-0 bottom-1 text-center leading-none">
					<span className="text-[10px] font-semibold uppercase tracking-[.08em] text-foreground">{label}</span>
					{mode === "over" && <span className="ml-1 text-[12px] text-muted-foreground" aria-hidden="true">↻</span>}
				</div>
			)}
		</div>
	);
}
