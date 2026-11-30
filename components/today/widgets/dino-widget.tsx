"use client";

/**
 * 02-T117 — the mini dino runner. The pixel bitmaps follow the classic
 * LetCode/Chrome dino sprite set (DINO, RUN×2, STAND, CACTI×2, CLOUD). Every
 * colour comes from the theme tokens through T116's cssVar / parseCssColor,
 * and one rAF loop drives the game only while it is running and on screen.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "../widget-rail.module.css";
import { dinoOwnsKeyEvent, setDinoKeyOwner } from "./key-ownership.ts";
import { cssVar, isLowPower, parseCssColor, shouldAnimate, type Rgb } from "./shared";

export { dinoGameKey } from "./key-ownership.ts";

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

/* A low, flat pose for ArrowDown. It keeps the same overall width as DINO but
   only the top third of the rows, so the feet still meet the ground line. */
const DUCK: Bitmap = [
	"...........#####",
	"..........######",
	".........#######",
	".......#####.###",
	"......######.###",
	".....###########",
	"....###########.",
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
/** Explicitly started games the motion policy refuses to animate (reduced
 *  motion or low power) advance on this slow, discrete timer instead of rAF. */
const TIMER_MS = 120;

type Mode = "idle" | "running" | "over";
type Cactus = { x: number; y: number; bitmap: Bitmap; width: number; height: number; passed: boolean };
type Game = {
	mode: Mode;
	y: number;
	vy: number;
	held: boolean;
	ducking?: boolean;
	paused: boolean;
	visible: boolean;
	tabHidden: boolean;
	reduced: boolean;
	distance: number;
	spawnIn: number;
	cacti: Cactus[];
	frame: number;
};

/** The gate for the fast rAF loop: a low-power, reduced-motion, hidden or
 *  offscreen tile never animates. An explicit start on a visible tile still
 *  gets a slow timer path (see dinoTimerMode) instead of a frozen game. */
export function dinoCanAnimate(state: Game): boolean {
	const nav = typeof navigator === "undefined" ? null : navigator as Navigator & { deviceMemory?: number };
	return shouldAnimate({
		visible: state.visible,
		tabHidden: state.tabHidden,
		reducedMotion: state.reduced,
		lowPower: isLowPower(nav),
	});
}

/** A game the motion policy refuses to animate can still be played, but only
 *  after an explicit start and on a slow discrete timer — never rAF. Hidden or
 *  offscreen tiles get neither loop: there is no point stepping a game nobody
 *  can see. */
export function dinoTimerMode(state: Game): boolean {
	return state.mode === "running" && !state.paused && state.visible && !state.tabHidden && !dinoCanAnimate(state);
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
		ducking: false,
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
	const timer = useRef<ReturnType<typeof setInterval> | null>(null);
	const timerTick = useRef<() => void>(() => {});
	// Focus and hover are tracked with refs so the native capture listener and
	// the React handlers read the same, always-current ownership state.
	const focused = useRef(false);
	const hovered = useRef(false);
	const ownerSet = useRef(false);
	const [mode, setMode] = useState<Mode>("idle");
	const [score, setScore] = useState(0);
	const [best, setBest] = useState(0);
	const [reduced, setReduced] = useState(false);
	const [ducking, setDucking] = useState(false);
	const [jumped, setJumped] = useState(false);

	const bestRef = useRef(0);
	bestRef.current = best;
	const scoreRef = useRef(0);

	/** T181 — the game owns Space/Arrows only when the tile is actually the
	 *  user's target (focused, hovered, or a game already in progress). A key
	 *  dispatched at another target must never scroll the page or move the rail. */
	const ownsKeys = useCallback((): boolean => {
		const state = game.current;
		const element = host.current;
		const active = typeof document === "undefined" ? null : document.activeElement;
		const focusHere = !!element && (
			focused.current || active === element || (!!active && element.contains(active))
		);
		return focusHere || hovered.current || state.mode === "running";
	}, []);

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
		let artY = state.y;
		if (state.ducking) {
			// Ducking flattens the dino: fewer rows, anchored at the same feet.
			sprite = DUCK;
			artY += DINO_H - DUCK.length;
		} else if (state.mode === "running") {
			sprite = state.y < ground - DINO_H - 1 ? DINO : (state.frame % 2 === 0 ? RUN_0 : RUN_1);
		} else if (state.mode === "over") {
			sprite = DINO;
		}
		paintBitmap(ctx, sprite, 10, Math.round(artY), p, inkColor);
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

	const stopTimer = useCallback((): void => {
		if (timer.current !== null) {
			clearInterval(timer.current);
			timer.current = null;
		}
	}, []);

	/** Every state change funnels through here: at most one loop, one still frame.
	 *  rAF for a fully animated tile, a slow timer for an explicitly started
	 *  low-power/reduced-motion game, no loop at all otherwise. */
	const sync = useCallback((): void => {
		const state = game.current;
		const alive = state.mode === "running" && !state.paused;
		const animate = alive && dinoCanAnimate(state);
		if (animate) {
			stopTimer();
			if (!raf.current) {
				last.current = 0;
				raf.current = requestAnimationFrame(loopRef.current);
			}
		} else if (alive && dinoTimerMode(state)) {
			if (raf.current) cancelAnimationFrame(raf.current);
			raf.current = 0;
			if (timer.current === null) timer.current = setInterval(() => timerTick.current(), TIMER_MS);
			paint();
		} else {
			stopTimer();
			if (raf.current) cancelAnimationFrame(raf.current);
			raf.current = 0;
			paint();
		}
	}, [paint, stopTimer]);

	/** One physics frame, shared by the rAF loop and the slow-timer path. No
	 *  animation gate here: sync() owns which loop, if any, drives it. */
	const advance = useCallback((dt: number): void => {
		const state = game.current;
		if (state.mode !== "running" || state.paused) return;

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
		if (nextScore !== scoreRef.current) {
			scoreRef.current = nextScore;
			setScore(nextScore);
		}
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
		// Ducking lowers the hit box as well as the sprite, so a duck clears a
		// cactus that would otherwise clip the standing dino.
		const bodyTop = state.ducking ? state.y + DINO_H - DUCK.length : state.y;
		const bodyHeight = state.ducking ? DUCK.length : DINO_H;
		for (const cactus of state.cacti) {
			cactus.x -= RUN_SPEED * dt;
			if (!cactus.passed && cactus.x + cactus.width < 10) cactus.passed = true;
			const overlapX = 10 + DINO_W - 2 > cactus.x + 1 && 10 + 1 < cactus.x + cactus.width - 1;
			const overlapY = bodyTop + bodyHeight - 2 > cactus.y + 1 && bodyTop + 1 < cactus.y + cactus.height - 1;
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
	}, [paint]);

	// One physics frame per slow-timer tick; the ref keeps the callback current
	// without re-subscribing the interval while the game is running. advance()
	// does not re-arm a loop, so stop the timer here when the game ends.
	timerTick.current = (): void => {
		advance(TIMER_MS / 1000);
		if (game.current.mode !== "running") sync();
	};

	const loopRef = useRef<(now: number) => void>(() => {});
	loopRef.current = (now: number): void => {
		raf.current = 0;
		const state = game.current;
		if (state.mode !== "running" || state.paused) return;
		if (!dinoCanAnimate(state)) return;
		const dt = last.current ? Math.min(0.05, Math.max(0, (now - last.current) / 1000)) : 0;
		last.current = now;
		advance(dt);
		if (state.mode === "running") raf.current = requestAnimationFrame(loopRef.current);
	};

	const jump = useCallback((): void => {
		const state = game.current;
		if (state.mode === "idle" || state.mode === "over") {
			state.mode = "running";
			const buffer = canvas.current;
			const p = buffer ? Math.max(2, Math.round(buffer.height / 78)) : 2;
			const ground = buffer ? Math.max(DINO_H + 1, Math.floor(buffer.height / p) - 10) : DINO_H + 1;
			state.y = ground - DINO_H;
			state.vy = JUMP_VY;
			state.held = true;
			state.ducking = false;
			state.distance = 0;
			scoreRef.current = 0;
			state.spawnIn = 1.4;
			state.cacti = [];
			setScore(0);
			setDucking(false);
			setJumped(true);
			setMode("running");
		} else if (state.y >= 0 && state.vy === 0) {
			state.vy = JUMP_VY;
			state.held = true;
			state.ducking = false;
			setDucking(false);
			setJumped(true);
		}
		sync();
	}, [sync]);

	const duck = useCallback((): void => {
		const state = game.current;
		if (state.mode === "over") return;
		state.ducking = true;
		state.held = false;
		setDucking(true);
		paint();
	}, [paint]);

	const unduck = useCallback((): void => {
		const state = game.current;
		if (!state.ducking) return;
		state.ducking = false;
		setDucking(false);
		paint();
	}, [paint]);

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
		// The shared flag is the only way an earlier window capture listener
		// (StudySpace, shortcut registry, plugin dispatchers) can learn that
		// the game owns plain arrows while it is focused or hovered.
		const syncOwner = (): void => {
			const owned = focused.current || hovered.current;
			setDinoKeyOwner(owned);
			ownerSet.current = owned;
		};
		// A game only pauses when nothing owns it. Moving focus away while the
		// pointer is still over the tile (or vice versa) must not freeze it.
		const refreshPause = (): void => {
			state.paused = !(focused.current || hovered.current);
			syncOwner();
			sync();
		};
		const onFocus = (): void => { focused.current = true; refreshPause(); };
		const onBlur = (): void => { focused.current = false; state.held = false; refreshPause(); };
		const onEnter = (): void => { hovered.current = true; refreshPause(); };
		const onLeave = (): void => { hovered.current = false; state.held = false; refreshPause(); };
		// Capture phase marks the native event consumed before the page scrolls.
		// Whether the key reaches the game at all is decided by the ownership
		// signal the global handlers read (a window listener registered later
		// cannot beat an earlier capture listener on its own).
		const onCapture = (event: Event): void => {
			const keyEvent = event as KeyboardEvent;
			if (!dinoOwnsKeyEvent(keyEvent)) return;
			if (keyEvent.target !== element) return;
			keyEvent.preventDefault();
		};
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
		window.addEventListener("keydown", onCapture, true);
		media?.addEventListener?.("change", onMotion);
		element.addEventListener("focus", onFocus);
		element.addEventListener("blur", onBlur);
		element.addEventListener("pointerenter", onEnter);
		element.addEventListener("pointerleave", onLeave);
		sync();

		return () => {
			if (raf.current) cancelAnimationFrame(raf.current);
			raf.current = 0;
			stopTimer();
			if (ownerSet.current) setDinoKeyOwner(false);
			focused.current = false;
			hovered.current = false;
			ro?.disconnect();
			io?.disconnect();
			mo?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("keydown", onCapture, true);
			media?.removeEventListener?.("change", onMotion);
			element.removeEventListener("focus", onFocus);
			element.removeEventListener("blur", onBlur);
			element.removeEventListener("pointerenter", onEnter);
			element.removeEventListener("pointerleave", onLeave);
			syncRef.current = () => {};
		};
	}, [colors, paint, resize, stopTimer, sync]);

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== " " && event.key !== "Spacebar" && event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Enter") return;
		// Modified combinations belong to their own shortcuts, not the game.
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
		// The game only responds when it itself owns the keys, never from a
		// nested input or from another focused surface.
		if (event.target !== event.currentTarget) return;
		if (!ownsKeys()) return;
		event.preventDefault(); // Space must never scroll, arrows must never move the rail
		event.stopPropagation(); // nor reach the global shortcut dispatcher
		if (event.repeat) return;
		if (event.key === "ArrowDown") {
			duck();
			return;
		}
		game.current.held = true;
		jump();
	};

	const onKeyUp = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== " " && event.key !== "Spacebar" && event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Enter") return;
		if (event.target !== event.currentTarget) return;
		event.stopPropagation();
		game.current.held = false;
		if (event.key === "ArrowDown") unduck();
	};

	const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		// A tap must not also start the rail's page drag or long press.
		event.stopPropagation();
		if (event.button !== 0) return;
		// Global Tab handling makes the tile hard to reach by keyboard; tapping
		// it focuses the game so Space/ArrowUp work immediately afterwards.
		try { host.current?.focus({ preventScroll: true }); } catch { /* older webviews */ }
		focused.current = true;
		setDinoKeyOwner(true);
		ownerSet.current = true;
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
			aria-label="Dino game — Space, Enter or Arrow Up to jump, Arrow Down to duck, tap to start"
			data-dino-mode={mode}
			data-dino-duck={ducking ? "true" : "false"}
			data-dino-hint={jumped ? "used" : "space-to-jump"}
			onKeyDown={onKeyDown}
			onKeyUp={onKeyUp}
			onPointerDown={onPointerDown}
			onPointerUp={onPointerUp}
			className="absolute inset-0 min-w-0 min-h-0 cursor-pointer overflow-hidden rounded-[inherit] focus:ring-2 focus:ring-inset focus:ring-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
			{/* T181 — the hint disappears for good after the first jump, so a
			    running game never covers the sprite with instructions. */}
			{!jumped && (
				<div className="pointer-events-none absolute bottom-1 left-2 leading-none">
					<span className="text-[10px] font-semibold uppercase tracking-[.08em] text-muted-foreground">Space to jump</span>
				</div>
			)}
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
