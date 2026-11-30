/**
 * Game of Life — a toroidal Conway grid with age colours and a fading ghost
 * trail (ported from LetCode web/scenes.js "life"). Cells are 2 backing px
 * across (10 CSS px at the scene's scale 5). The grid, its buffers and the
 * offscreen grid texture are rebuilt only in resize(); frame(tMs) steps the
 * automaton every ~170 ms and draws just the cells whose colour changed.
 * Every colour comes from the theme's bg / scenePeak / accent tokens.
 */
import { mixRgb, rgbCss, seeded } from "./kit.ts";

export type { Rgb, Painter } from "./kit.ts";
import type { Painter, Rgb } from "./kit.ts";

const CELL = 2;
const STEP_MS = 170;

/** Born → old, and the fading trail behind a dying cell. */
function ramp(ink: Rgb, bg: Rgb, accent: Rgb) {
	return {
		age: [0, 0.16, 0.36, 0.54, 0.72, 0.9].map((a) => mixRgb(bg, ink, a)),
		ghost: [0.34, 0.26, 0.18, 0.12, 0.07].map((a) => mixRgb(bg, accent, a)),
	};
}

const PATTERNS: readonly (readonly string[])[] = [
	[".#.", "..#", "###"], // glider
	[".##", "##.", ".#."], // R-pentomino
	[".#.....", "...#...", "##..###"], // acorn
	["..###...###..", ".............", "#....#.#....#", "#....#.#....#", "#....#.#....#", "..###...###.."], // pulsar
];

export function makeLifePainter(g: CanvasRenderingContext2D, ink: Rgb, bg: Rgb, accent: Rgb): Painter {
	const colours = ramp(ink, bg, accent);
	const rnd = seeded(131);
	let W = 1, H = 1, cols = 1, rows = 1, N = 1;
	let live = new Uint8Array(1), next = new Uint8Array(1);
	let age = new Uint16Array(1), ghost = new Uint8Array(1), shown = new Int16Array(1);
	let gen = 0, lastStep = 0, warmup = 0;
	// Colour strings are built once per resize. draw() only changes cells,
	// so allocating an rgba() string per changed cell was pure frame waste.
	let bgCss = "", dustCss = "";
	let ageCss: string[] = [], ghostCss: string[] = [];

	const set = (x: number, y: number) => {
		const i = (((y + rows) % rows) * cols) + (((x + cols) % cols));
		live[i] = 1;
		age[i] = 0;
	};
	const stamp = () => {
		const p = PATTERNS[(rnd() * PATTERNS.length) | 0]!;
		const ox = (rnd() * cols) | 0, oy = (rnd() * rows) | 0;
		const fx = rnd() < 0.5 ? -1 : 1, fy = rnd() < 0.5 ? -1 : 1, turn = rnd() < 0.5;
		p.forEach((rowStr, y) => {
			[...rowStr].forEach((c, x) => {
				if (c === "#") set(ox + (turn ? y : x) * fx, oy + (turn ? x : y) * fy);
			});
		});
	};
	const soup = (n: number) => {
		for (let k = 0; k < n; k++) {
			const ox = (rnd() * cols) | 0, oy = (rnd() * rows) | 0, r = 4 + ((rnd() * 6) | 0);
			for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
				if (x * x + y * y <= r * r && rnd() < 0.38) set(ox + x, oy + y);
			}
		}
	};
	const step = () => {
		let pop = 0;
		for (let y = 0; y < rows; y++) {
			const up = ((y + rows - 1) % rows) * cols, mid = y * cols, down = ((y + 1) % rows) * cols;
			for (let x = 0; x < cols; x++) {
				const l = x ? x - 1 : cols - 1, r = x < cols - 1 ? x + 1 : 0, i = mid + x;
				const n = (live[up + l] ?? 0) + (live[up + x] ?? 0) + (live[up + r] ?? 0) + (live[mid + l] ?? 0)
					+ (live[mid + r] ?? 0) + (live[down + l] ?? 0) + (live[down + x] ?? 0) + (live[down + r] ?? 0);
				const v = n === 3 || (n === 2 && live[i]) ? 1 : 0;
				next[i] = v;
				if (v) {
					pop++;
					age[i] = live[i] ? Math.min(999, (age[i] ?? 0) + 1) : 0;
					ghost[i] = 0;
				} else if (live[i]) ghost[i] = 1;
				else if (ghost[i]) ghost[i] = (ghost[i] ?? 0) < colours.ghost.length ? (ghost[i] ?? 0) + 1 : 0;
			}
		}
		[live, next] = [next, live];
		gen++;
		if (pop < N * 0.035) soup(3);
		else if (gen % 24 === 0) stamp();
	};
	const draw = () => {
		for (let i = 0; i < N; i++) {
			let code = 0;
			if (live[i]) code = 1 + Math.min(colours.age.length - 1, (age[i] ?? 0) < 2 ? (age[i] ?? 0) : 2 + Math.floor(((age[i] ?? 0) - 2) / 4));
			else if (ghost[i]) code = 10 + (ghost[i] ?? 1) - 1;
			if (code === shown[i]) continue;
			shown[i] = code;
			const x = (i % cols) * CELL, y = ((i / cols) | 0) * CELL;
			g.fillStyle = bgCss;
			g.fillRect(x, y, CELL, CELL);
			if (!code) {
				g.fillStyle = dustCss;
				g.fillRect(x + 1, y + 1, 1, 1);
				continue;
			}
			g.fillStyle = code >= 10 ? ghostCss[code - 10]! : ageCss[code - 1]!;
			const pad = code >= 10 ? 1 : 0;
			g.fillRect(x + pad, y + pad, CELL - pad * 2, CELL - pad * 2);
		}
	};

	return {
		resize(w, h) {
			W = Math.max(1, w);
			H = Math.max(1, h);
			cols = Math.max(1, Math.ceil(W / CELL));
			rows = Math.max(1, Math.ceil(H / CELL));
			N = cols * rows;
			live = new Uint8Array(N);
			next = new Uint8Array(N);
			age = new Uint16Array(N);
			ghost = new Uint8Array(N);
			shown = new Int16Array(N).fill(-1);
			gen = 0;
			lastStep = 0;
			bgCss = rgbCss(bg);
			dustCss = rgbCss(mixRgb(bg, ink, 0.18), 0.13);
			ageCss = colours.age.map((c) => rgbCss(c));
			ghostCss = colours.ghost.map((c) => rgbCss(c));
			g.fillStyle = bgCss;
			g.fillRect(0, 0, W, H);
			soup(Math.round(N / 500));
			stamp(); // gliders/acorn/pulsar are always present from the first frame
			// Amortise the former 25-step synchronous prewarm: a 20k-cell grid
			// no longer blocks resize for a whole frame. The remaining steps
			// run inside the next few frames, so the animation is unchanged.
			for (let i = 0; i < 5; i++) step();
			warmup = 20;
			draw();
		},
		frame(tMs) {
			if (tMs - lastStep < STEP_MS && !warmup) return;
			if (warmup) {
				for (let i = 0; i < 5 && warmup; i++) { step(); warmup--; }
				return;
			}
			lastStep = tMs;
			if (rnd() < 0.12) stamp();
			step();
			draw();
		},
	};
}
