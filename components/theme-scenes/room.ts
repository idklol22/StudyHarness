/**
 * Cozy Room — a 150 x 50 ASCII room ported from LetCode's web/scenes.js
 * (the scene painter passed to sky.js). The room is painted once into an
 * offscreen buffer in `resize`; only the rain, the blinking lights, the
 * breathing cat, the turning page and the clock are redrawn each frame.
 *
 * Every colour is derived from the theme's role tokens (bg → ink, accents
 * from `accent`) — no literal source hex/rgb lives here. The glyphs use the
 * app's mono font token (`--font-mono`), resolved at factory time because a
 * canvas `font` cannot use `var()`; no external font/image fetch.
 */
import { bayer, canvas, line, mixRgb, monoFont, rgbCss, seeded, sm, type Painter, type Rgb } from "./kit.ts";

export type { Painter, Rgb } from "./kit.ts";

const COLS = 150, ROWS = 50;
const GL = { x0: 47, x1: 102, y0: 5, y1: 28 };
const lamp = [133, 26] as const;

export function makeRoomPainter(g: CanvasRenderingContext2D, ink: Rgb, bg: Rgb, accent: Rgb): Painter {
	/* Token-derived room palette: darkest bg → brightest ink, accents tinted
	 * towards `accent`. The numbers are only mix weights / light factors. */
	const A = (v: number): Rgb => mixRgb(bg, ink, v);
	const N = (v: number): Rgb => mixRgb(bg, accent, v);
	const WOOD = A(0.62), WOOD2 = A(0.38), WALL = A(0.3), LAMP = N(0.92), CREAM = A(0.9);
	const CAT = N(0.62), SKIN = A(0.62), HAIR = A(0.35), SHIRT = N(0.42), LEAF = A(0.48);
	const RAIN = N(0.55), CITY = A(0.33), RED = N(0.5), DIM = A(0.23);
	const BEAD = N(0.8), CITY_OFF = A(0.28), CAT_FILL = A(0.4), HEAD_FILL = A(0.15), BOOK_FILL = A(0.22), FLASH = A(0.7);

	// The lamp falloff depends only on grid coordinates. Precompute it once,
	// then memoise the rgba() strings: the frame loop no longer recomputes a
	// hypot() and a colour string for every glyph (T166).
	const CELLS = COLS * ROWS;
	const FACTOR = new Float32Array(CELLS), GLOW = new Float32Array(CELLS);
	for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
		const k = Math.max(0, 1 - Math.hypot(x - lamp[0], (y - lamp[1]) * 1.9) / 74);
		const i = y * COLS + x;
		FACTOR[i] = 0.62 + 0.62 * k;
		GLOW[i] = 0.16 * k * k;
	}
	const colourIds = new WeakMap<Rgb, number>();
	let nextColourId = 0;
	const cssCache = new Map<number, string>();

	const size = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
	let W = 1, H = 1, cw = 1, ch = 1, font = "600 12px ui-monospace, monospace";
	let back: HTMLCanvasElement | null = null, solid = new Uint8Array(COLS * ROWS);
	let lights: Array<{ x: number; y: number }> = [], bulbs: Array<{ x: number; y: number; c: Rgb }> = [];
	let drops: Array<{ x: number; y: number; v: number; near: boolean }> = [];
	let beads: Array<{ x: number; y: number; wait: number }> = [];
	let time = 0, catLook = 0, flash = 0, flip = 0;
	const rnd = seeded(5);

	const lit = (c: Rgb, x: number, y: number) => {
		let id = colourIds.get(c);
		if (id === undefined) { id = nextColourId++; colourIds.set(c, id); }
		const xi = x < 0 ? 0 : x >= COLS ? COLS - 1 : x;
		const yi = y < 0 ? 0 : y >= ROWS ? ROWS - 1 : y;
		const i = yi * COLS + xi;
		const key = id * CELLS + i;
		const cached = cssCache.get(key);
		if (cached !== undefined) return cached;
		const f = FACTOR[i]!, glow = GLOW[i]!;
		const css = rgbCss([
			size(c[0] * f + LAMP[0]! * glow),
			size(c[1] * f + LAMP[1]! * glow),
			size(c[2] * f + LAMP[2]! * glow),
		]);
		if (cssCache.size < 120000) cssCache.set(key, css);
		return css;
	};
	const glyph = (ctx: CanvasRenderingContext2D, x: number, y: number, s: string, c: Rgb) => {
		ctx.fillStyle = lit(c, x, y);
		ctx.fillText(s, (x + 0.5) * cw, (y + 0.5) * ch);
	};
	/** Put a piece of art: spaces are see-through; `fill` covers a row's span. */
	const art = (ctx: CanvasRenderingContext2D, x: number, y: number, rows: readonly string[], c: Rgb, fill?: Rgb) => {
		rows.forEach((row, j) => {
			const a = row.search(/\S/), z = row.trimEnd().length;
			if (a < 0) return;
			if (fill) {
				ctx.fillStyle = lit(fill, x + a, y + j);
				ctx.fillRect((x + a) * cw, (y + j) * ch, (z - a) * cw + 0.5, ch + 0.5);
				if (ctx === backCtx) solid.fill(1, (y + j) * COLS + x + a, (y + j) * COLS + x + z);
			}
			for (let i = a; i < z; i++) if (row[i] !== " ") {
				glyph(ctx, x + i, y + j, row[i]!, c);
				if (ctx === backCtx) solid[(y + j) * COLS + x + i] = 1;
			}
		});
	};
	let backCtx: CanvasRenderingContext2D | null = null;

	const BAR = (x0: number, x1: number, y: number, s: string) => {
		for (let x = x0; x <= x1; x++) art(backCtx!, x, y, [s], WOOD, A(0.22));
	};
	const POST = (x: number, y0: number, y1: number, s: string) => {
		for (let y = y0; y <= y1; y++) art(backCtx!, x, y, [s], WOOD, A(0.22));
	};

	function build() {
		const b = backCtx!;
		const warm = b.createRadialGradient(lamp[0] * cw, lamp[1] * ch, 0, lamp[0] * cw, lamp[1] * ch, W * 0.62);
		b.fillStyle = rgbCss(bg); b.fillRect(0, 0, W, H);
		warm.addColorStop(0, rgbCss(LAMP, 0.2)); warm.addColorStop(0.5, rgbCss(RED, 0.07)); warm.addColorStop(1, rgbCss(bg, 0));
		b.fillStyle = warm; b.fillRect(0, 0, W, H);
		for (let y = 1; y < 40; y++) for (let x = y % 4 < 2 ? 2 : 6; x < COLS; x += 8) if (y % 2 === 0) glyph(b, x, y, y % 4 ? "·" : "+", DIM);
		b.fillStyle = rgbCss(A(0.12)); b.fillRect(0, 40 * ch, W, H - 40 * ch);
		for (let x = 0; x < COLS; x++) glyph(b, x, 40, "▔", WOOD2);
		for (let y = 41; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
			if ((x + (y - 41) * 13) % 27 === 0) glyph(b, x, y, "│", WOOD2);
			else if (y % 2 === 0) glyph(b, x, y, "_", A(0.2));
		}
		for (let y = 43; y <= 48; y++) for (let x = 34; x <= 104; x++) {
			const d = Math.hypot((x - 69) / 35, (y - 45.5) / 3);
			if (d > 1) continue;
			b.fillStyle = lit(A(0.14), x, y); b.fillRect(x * cw, y * ch, cw + 0.5, ch + 0.5);
			glyph(b, x, y, d > 0.82 ? "≈" : d > 0.6 ? "·" : (x + y) % 4 === 0 ? "◇" : " ", d > 0.82 ? RED : A(0.55));
		}

		/* window: night sky, a far city, frame, curtains, sill */
		const night = b.createLinearGradient(0, GL.y0 * ch, 0, GL.y1 * ch);
		night.addColorStop(0, rgbCss(A(0.04))); night.addColorStop(1, rgbCss(N(0.16)));
		b.fillStyle = night; b.fillRect(GL.x0 * cw, GL.y0 * ch, (GL.x1 - GL.x0 + 1) * cw, (GL.y1 - GL.y0 + 1) * ch);
		art(b, 88, 7, ["  _.._", " .' .-'", "/  /", "|  |", "\\  '.__", " '.__.-'"], A(0.8));
		lights = [];
		for (let x = GL.x0; x <= GL.x1;) {
			const w = 4 + ((rnd() * 6) | 0), top = 18 + ((rnd() * 8) | 0);
			for (let y = top; y <= GL.y1; y++) for (let i = 0; i < w && x + i <= GL.x1; i++) {
				const edge = y === top ? "_" : i === 0 ? "|" : i === w - 1 ? "|" : "";
				if (edge) glyph(b, x + i, y, edge, CITY);
				else if (i % 2 === 1 && y % 2 === 0 && rnd() < 0.4) { glyph(b, x + i, y, "▪", N(0.7)); lights.push({ x: x + i, y }); }
			}
			x += w + (rnd() < 0.4 ? 1 : 0);
		}
		BAR(46, 103, 4, "═"); BAR(46, 103, 29, "═"); POST(46, 5, 28, "║"); POST(103, 5, 28, "║"); POST(74, 5, 28, "║"); POST(75, 5, 28, "║"); BAR(47, 102, 16, "─");
		art(b, 46, 4, ["╔"], WOOD); art(b, 103, 4, ["╗"], WOOD); art(b, 74, 16, ["┼┼"], WOOD, A(0.22));
		BAR(43, 106, 30, "▀"); BAR(36, 113, 2, "━"); art(b, 35, 2, ["●"], CREAM); art(b, 114, 2, ["●"], CREAM);
		for (let y = 3; y <= 33; y++) {
			const pinch = Math.max(0, 4 - Math.abs(y - 21)), w = 9 - pinch;
			art(b, 38, y, [(y === 21 ? "═".repeat(w) : "((|(((|((").slice(0, w)], y === 21 ? CREAM : RED, A(0.14));
			art(b, 103 + pinch, y, [(y === 21 ? "═".repeat(w) : "))|)))|))").slice(0, w)], y === 21 ? CREAM : RED, A(0.14));
		}

		/* bookshelf, plant, pictures, clock frame, fairy lights */
		const BOOKS = [RED, SHIRT, LEAF, CREAM, CAT, N(0.55), N(0.35)];
		BAR(5, 29, 9, "▄");
		for (let y = 10; y <= 39; y++) { art(b, 5, y, ["█"], WOOD2); art(b, 29, y, ["█"], WOOD2); }
		for (const base of [17, 24, 31, 39]) {
			BAR(6, 28, base, "▀");
			for (let x = 7; x <= 27;) {
				const tall = 3 + ((rnd() * 3) | 0), c = BOOKS[(rnd() * BOOKS.length) | 0]!, s = ["█", "▌", "║", "┃", "▐"][(rnd() * 5) | 0]!;
				if (rnd() < 0.1) { x += 2; continue; }
				for (let k = 1; k <= tall; k++) art(b, x, base - k, [k === 2 ? "≡" : s], c);
				x += 1;
			}
		}
		art(b, 12, 5, ["   ( )", "  (___)", "  _|_|_"], LEAF);
		art(b, 28, 31, ["      __", "  _  /  \\  _", " / \\ \\  / / \\", " \\  \\ \\/ /  /", "  \\__\\||/__/", "      ||"], LEAF);
		art(b, 29, 37, [" .--------.", " \\        /", "  \\      /", "   `----`"], WOOD, A(0.18));
		art(b, 118, 7, ["┌──────────────────┐", "│       /\\    ☼    │", "│  /\\  /  \\  /\\    │", "│ /  \\/    \\/  \\   │", "│/              \\__│", "└──────────────────┘"], CREAM, A(0.1));
		art(b, 131, 15, ["┌─────────┐", "│         │", "└─────────┘"], WOOD, A(0.1));
		bulbs = [];
		for (let x = 0; x < COLS; x++) {
			const y = Math.round(0.2 + Math.abs(Math.sin(x * Math.PI / 25)) * 1.1);
			art(b, x, y, [x % 5 === 2 ? "o" : "."], DIM);
			if (x % 5 === 2) bulbs.push({ x, y, c: [LAMP, N(0.6), N(0.8), LEAF][(x / 5 | 0) % 4]! });
		}

		/* desk with lamp and books; the student on a chair; a mug */
		art(b, 124, 22, ["        _______", "       /       \\", "      /         \\", "     /___________\\"], N(0.7), A(0.4));
		art(b, 136, 26, ["  |", "  |", "   \\", "    \\", "     |", "     |", "   __|__"], WOOD);
		BAR(108, 148, 33, "▄"); BAR(109, 147, 34, "█");
		for (let y = 35; y <= 44; y++) { art(b, 111, y, ["║"], WOOD2); art(b, 146, y, ["║"], WOOD2); }
		art(b, 126, 35, ["┌─────────────────┐", "│      ──○──      │", "├─────────────────┤", "│      ──○──      │", "└─────────────────┘"], WOOD, A(0.2));
		art(b, 128, 41, ["  _______", " [__≡≡≡__]", "[___≡≡≡___]", " [__≡≡≡__] "], SHIRT, A(0.2));
		art(b, 81, 27, ["     ||", "     ||", "     ||", "     ||", "     ||", "     ||", "     ||", "     ||", "     ||", "     ||", "     ||"], WOOD);
		const BODY = [
			"            _.-'''-.",
			"          .'        `.",
			"     .---'     \\      \\___",
			"    /     |     \\          `.__",
			"   /      |      `.____        `-.",
			"  |       |            `----._    )",
			"  |       |                   `--'",
			"  |_______|__________",
			"  [__________________]",
			"     ||   \\ \\      \\ \\",
			"     ||    \\ \\      \\ \\",
			"     ||     \\ \\      | |",
			"     ||      | |     | |",
			"     ||      |_|__   |_|__",
		];
		art(b, 80, 28, BODY, SHIRT, A(0.2));
	}

	const HEAD = (blink: boolean) => [
		"     ,;;;;;;,",
		"   ,;;;;;;;;;;,",
		"  ;;;;;;;;;;'' \\",
		"  ;;(@);;;'  " + (blink ? "-" : "o") + "  >",
		"  ';;;;;;     _/",
		"    ';;;\\___,'",
	];
	const BOOK = [["   ___   ___", "  /~~~\\ /~~~\\", " /~~~~ V ~~~~\\", "'-----' '-----'"],
		["   ___ | ___", "  /~~~\\|/~~~\\", " /~~~~ V ~~~~\\", "'-----' '-----'"]];
	const CATBACK = ["  /\\___/\\", " (       )", "  \\     /", "  /     \\", " /  | |  \\", " |  | |  |", " (__|_|__)"];
	const CATFACE = ["  /\\___/\\", " ( o   o )", "  \\  ^  /", "  /     \\", " /  | |  \\", " |  | |  |", " (__|_|__)"];
	const TAIL = [[" ((", "  ))", "  ((", "   `)"], ["  ))", "  ))", "  ))", "  (_,"], ["   ))", "  ((", "  ))", " (_,"], ["  ))", "  ((", "  ((", "   \\)"]];
	const open = (x: number, y: number) => x >= GL.x0 && x <= GL.x1 && y >= GL.y0 && y <= GL.y1 && !solid[y * COLS + x];

	return {
		resize(w, h) {
			W = Math.max(1, w); H = Math.max(1, h);
			cw = W / COLS; ch = H / ROWS;
			font = `600 ${Math.min(ch * 1.02, cw * 1.75).toFixed(1)}px ${monoFont()}`;
			if (!back) back = canvas(W, H);
			else { back.width = W; back.height = H; }
			backCtx = back.getContext("2d", { alpha: false });
			if (!backCtx) return;
			solid = new Uint8Array(COLS * ROWS);
			cssCache.clear();
			for (const ctx of [g, backCtx]) {
				ctx.font = font; ctx.textAlign = "center"; ctx.textBaseline = "middle";
			}
			drops = Array.from({ length: 150 }, () => ({ x: GL.x0 + rnd() * (GL.x1 - GL.x0), y: GL.y0 + rnd() * 24, v: 14 + rnd() * 16, near: rnd() < 0.3 }));
			beads = Array.from({ length: 16 }, () => ({ x: GL.x0 + ((rnd() * (GL.x1 - GL.x0)) | 0), y: GL.y0 + rnd() * 22, wait: rnd() * 6 }));
			build();
		},
		frame(tMs) {
			if (!back) return;
			const dt = time ? Math.min(0.2, Math.max(0, (tMs - time) / 1000)) : 0;
			time = tMs / 1000;
			g.drawImage(back, 0, 0, W, H);
			g.font = font; g.textAlign = "center"; g.textBaseline = "middle";
			const wind = 0.25 + 0.75 * sm((Math.sin(tMs / 3200) + 1) / 2);
			if (flash > 0) {
				flash -= dt;
				g.fillStyle = rgbCss(FLASH, Math.max(0, flash) * 0.9);
				for (let y = GL.y0; y <= GL.y1; y++) for (let x = GL.x0; x <= GL.x1; x++) if (open(x, y)) g.fillRect(x * cw, y * ch, cw + 0.5, ch + 0.5);
			} else if (wind > 0.8 && Math.random() < dt * 0.12) flash = 0.35;
			const slant = 0.15 + wind * 0.5, heavy = Math.round(drops.length * Math.min(1, 0.45 + wind * 0.55));
			for (let i = 0; i < drops.length; i++) {
				const d = drops[i]!;
				d.y += d.v * dt; d.x -= d.v * slant * dt;
				if (d.y > GL.y1 + 1 || d.x < GL.x0) { d.y = GL.y0; d.x = GL.x0 + rnd() * (GL.x1 - GL.x0 + 10); }
				const x = Math.round(d.x), y = Math.floor(d.y);
				if (i < heavy && open(x, y)) {
					g.globalAlpha = d.near ? 0.95 : 0.45;
					glyph(g, x, y, wind > 0.45 ? "/" : d.near ? "│" : "╎", RAIN);
					g.globalAlpha = 1;
				}
			}
			for (const q of beads) {
				if (q.wait > 0) q.wait -= dt; else q.y += dt * 5;
				if (q.y > GL.y1) { q.y = GL.y0 + rnd() * 8; q.x = GL.x0 + ((rnd() * (GL.x1 - GL.x0)) | 0); q.wait = 1 + rnd() * 7; }
				const y = Math.floor(q.y);
				if (open(q.x, y)) glyph(g, q.x, y, q.wait > 0 ? "°" : "o", BEAD);
				if (q.wait <= 0 && open(q.x, y - 1)) glyph(g, q.x, y - 1, "·", RAIN);
			}
			for (const l of lights) if (Math.sin(time * 0.5 + l.x * 3.1 + l.y) < -0.93) glyph(g, l.x, l.y, "▪", CITY_OFF);
			for (const l of bulbs) { g.globalAlpha = 0.65 + 0.35 * Math.sin(time * 1.6 + l.x); glyph(g, l.x, l.y, "o", l.c); g.globalAlpha = 1; }

			/* the cat on the sill: breathes, flicks its tail, looks round */
			if (catLook > 0) catLook -= dt; else if (dt && rnd() < dt * 0.07) catLook = 1.5 + rnd() * 2;
			art(g, 52, 23, catLook > 0 ? CATFACE : CATBACK, CAT, CAT_FILL);
			if (Math.sin(time * 1.8) > 0.55) glyph(g, 56, 27, "‿", CAT);
			art(g, 59, 29, TAIL[Math.floor(time * (1.4 + wind * 2)) % TAIL.length]!, CAT);

			/* the student: nods over the book, blinks, writes, turns a page */
			const nod = Math.sin(time * 0.55) > 0.8 ? 1 : 0;
			art(g, 88 + nod, 22 + nod, HEAD(time % 4.2 < 0.16), HAIR, HEAD_FILL);
			if (flip > 0) flip -= dt; else if (dt && rnd() < dt * 0.09) flip = 0.45;
			art(g, 113, 29, BOOK[flip > 0 ? 1 : 0]!, CREAM, BOOK_FILL);
			const pen = Math.floor(time * 5) % 4;
			art(g, 116 + (pen > 1 ? 1 : 0), 31, [pen % 2 ? "✎" : "✐"], LAMP);

			/* mug and steam, wall clock */
			art(g, 130, 30, [" ____ ", "|    |]", "`----'"], CREAM, A(0.28));
			for (let k = 0; k < 4; k++) {
				const t = (time * 0.9 + k * 0.27) % 1, y = 29 - Math.floor(t * 4), x = 132 + Math.round(Math.sin(time * 2 + k * 1.7 + t * 4) * 1.2);
				g.globalAlpha = 0.7 * (1 - t); glyph(g, x, y, k % 2 ? ")" : "(", CREAM); g.globalAlpha = 1;
			}
			const now = new Date(), tick = now.getSeconds() % 2 ? ":" : " ";
			art(g, 134, 16, [String(now.getHours()).padStart(2, "0") + tick + String(now.getMinutes()).padStart(2, "0")], LAMP);
		},
	};
}
