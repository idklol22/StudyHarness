/**
 * Renderer performance probe for the Electron window (T166 + review).
 *
 * Usage (production build — dev-server first-load numbers are meaningless):
 *   npm run build && npm start                     # server on :3000
 *   node scripts/perf-renderer.cjs                          # print medians
 *   node scripts/perf-renderer.cjs --save=before.json       # keep a baseline
 *   node scripts/perf-renderer.cjs --compare=before.json    # before/after table
 *   node scripts/perf-renderer.cjs --chunks=build.log       # next build chunk table
 *
 * LH_PERF_URL overrides the origin; LH_PERF_RUNS sets the repetitions (3 by
 * default), LH_TEST_CHROME the Chrome binary. Uses puppeteer-core with the
 * locally installed Chrome, like the smoke scripts in scripts/. No
 * model/provider calls are made.
 *
 * For every main route, repeated on a warmed production server:
 *   - navigation start -> first VISIBLE route-specific content element,
 *   - long tasks (> 50 ms) inside the true first 5 s after navigation,
 *   - rAF interval average/p95 over 5 s idle and 3 s scroll (the display
 *     clock, NOT paint cost),
 *   - the live scene's measured `painter.frame()` cost average/p95, sampled
 *     from inside the loop by the same instrumentation.
 * A median per column is printed; the raw runs are kept in --save JSON.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

// Real markers in the app. `main`/`#lh-app` are shell nodes (and do not exist
// for #lh-app); visited routes can also stay mounted but hidden by Activity,
// so every selector is checked for actual visibility below.
const ROUTES = [
	{ name: "Today", path: "/", selector: '[data-testid="today-header"]' },
	{ name: "Subjects", path: "/subjects", selector: '[data-testid="subjects-overview"]' },
	{ name: "Workspace", path: "/workspace", selector: '[data-testid="workflow-name"]' },
	{ name: "Settings", path: "/settings", selector: '[data-testid="settings-dialog"]' },
];

const IDLE_MS = 5000;
const SCROLL_MS = 3000;
const LONG_TASK_MS = 50;
const RUNS = Math.max(1, Number(process.env.LH_PERF_RUNS) || 3);

function arg(name) {
	const prefix = `--${name}=`;
	const found = process.argv.find((a) => a.startsWith(prefix));
	return found ? found.slice(prefix.length) : undefined;
}

function chromePath() {
	const candidates = [
		process.env.LH_TEST_CHROME,
		process.env.CHROME_PATH,
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
	].filter(Boolean);
	const found = candidates.find((candidate) => {
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
	if (!found) throw new Error(`No local Chrome found; set LH_TEST_CHROME (tried ${candidates.join(", ")})`);
	return found;
}

/**
 * Installed ONCE with evaluateOnNewDocument. A fresh `window` (and therefore
 * a fresh buffer) is created on every navigation; `reset()` is exposed for
 * same-document navigations and for callers that want an explicit window.
 * The first window starts at performance.now() === 0 (navigation start).
 */
function installInstrumentation() {
	const state = { longTasks: [], sceneFrames: [], windowStart: 0 };
	const snapshot = () => state.longTasks
		.filter((entry) => entry.startTime >= state.windowStart && entry.startTime < state.windowStart + 5000)
		.map((entry) => Math.round(entry.duration * 100) / 100);
	window.__lhPerf = {
		reset(start) {
			state.longTasks.length = 0;
			state.sceneFrames.length = 0;
			state.windowStart = Number.isFinite(start) ? start : performance.now();
		},
		sceneFrame(ms) { state.sceneFrames.push(ms); },
		sceneFrames() { return state.sceneFrames.slice(); },
		longTasks: snapshot,
	};
	try {
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				if (entry.duration > 50) state.longTasks.push({ startTime: entry.startTime, duration: entry.duration });
			}
		}).observe({ type: "longtask", buffered: true });
	} catch {
		// Safari / older Chrome: long-task observation is best effort.
	}
	/** One true 5 s window: rAF intervals AND the long tasks that happened in
	 *  it, read together at the end instead of after a separate idle sample. */
	window.__lhWindow = (ms) => new Promise((resolve) => {
		const start = performance.now();
		const deltas = [];
		let previous = start;
		const step = (now) => {
			deltas.push(now - previous);
			previous = now;
			if (now - start < ms) requestAnimationFrame(step);
			else resolve({ deltas: deltas.slice(1), longTasks: snapshot() });
		};
		requestAnimationFrame(step);
	});
	/** rAF intervals while scrolling for `ms`. */
	window.__lhSample = (ms) => new Promise((resolve) => {
		const deltas = [];
		let previous = performance.now();
		const stop = previous + ms;
		const step = (now) => {
			deltas.push(now - previous);
			previous = now;
			window.scrollBy(0, 48);
			if (now < stop) requestAnimationFrame(step);
			else resolve(deltas.slice(1));
		};
		requestAnimationFrame(step);
	});
}

function stats(samples) {
	if (!samples.length) return { avg: 0, p95: 0 };
	const sorted = [...samples].sort((a, b) => a - b);
	const avg = samples.reduce((sum, value) => sum + value, 0) / samples.length;
	const round = (value) => Math.round(value * 100) / 100;
	return {
		avg: round(avg),
		p95: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]),
	};
}

function median(samples) {
	if (!samples.length) return 0;
	const sorted = [...samples].sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(value) {
	return Math.round(value * 100) / 100;
}

async function visit(page, origin, route) {
	await page.goto(origin + route.path, { waitUntil: "domcontentloaded", timeout: 60000 });
	// Wait for a VISIBLE route-specific marker. Hidden Activity surfaces stay
	// in the DOM, so presence alone would measure a stale route.
	await page.waitForFunction(
		(selector) => {
			const node = document.querySelector(selector);
			return Boolean(node && node.getClientRects().length > 0);
		},
		{ timeout: 30000 },
		route.selector,
	);
	const meaningfulMs = round(await page.evaluate(() => performance.now()));
	// The settings route redirects to /chat/new?settings=1 before its dialog
	// mounts; the marker above already proves the dialog is on screen.
	const windowSample = await page.evaluate((ms) => window.__lhWindow(ms), IDLE_MS);
	const longTasks = windowSample.longTasks;
	const scroll = stats(await page.evaluate((ms) => window.__lhSample(ms), SCROLL_MS));
	const sceneFrames = stats(await page.evaluate(() => window.__lhPerf.sceneFrames()));
	return {
		route: route.name,
		path: route.path,
		selector: route.selector,
		meaningfulMs,
		longTasks: {
			count: longTasks.length,
			totalMs: round(longTasks.reduce((a, b) => a + b, 0)),
			worstMs: longTasks.length ? Math.max(...longTasks) : 0,
			thresholdMs: LONG_TASK_MS,
			windowMs: IDLE_MS,
		},
		rafIdle: stats(windowSample.deltas),
		rafScroll: scroll,
		sceneFrameMs: sceneFrames,
	};
}

/** Client-side route switch (rail click) to a route that has already been
 *  visited. With Activity retention the surface is still mounted and hidden,
 *  so the switch must not re-render or refetch it. */
async function switchVisit(page, from, to) {
	await page.goto(from.origin + from.path, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForFunction(
		(selector) => { const n = document.querySelector(selector); return Boolean(n && n.getClientRects().length > 0); },
		{ timeout: 30000 }, from.selector,
	);
	return round(await page.evaluate(async ({ href, selector }) => {
		const start = performance.now();
		const link = document.querySelector(`a[href="${href}"]`);
		if (!link) throw new Error(`rail link ${href} missing`);
		link.click();
		await new Promise((resolve) => {
			const check = () => {
				const node = document.querySelector(selector);
				if (node && node.getClientRects().length > 0) resolve(null);
				else requestAnimationFrame(check);
			};
			check();
		});
		return performance.now() - start;
	}, { href: to.path, selector: to.selector }));
}

async function main() {
	const origin = process.env.LH_PERF_URL || "http://127.0.0.1:3000";
	try {
		const response = await fetch(origin, { signal: AbortSignal.timeout(5000) });
		await response.arrayBuffer();
	} catch {
		throw new Error(`Server not reachable at ${origin}; build with \`npm run build\` and start it with \`npm start\``);
	}
	const executablePath = chromePath();
	const browser = await puppeteer.launch({
		executablePath,
		headless: true,
		args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"],
	});
	const results = [];
	let switchMedian = 0;
	try {
		const page = await browser.newPage();
		page.setDefaultTimeout(30000);
		await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
		// ONE installation for the whole session: every navigation gets a fresh
		// document and therefore a fresh buffer (no observer accumulation).
		await page.evaluateOnNewDocument(installInstrumentation);
		for (const route of ROUTES) {
			// Warm the production route before sampling it.
			await page.goto(origin + route.path, { waitUntil: "domcontentloaded", timeout: 60000 });
			await page.waitForSelector(route.selector, { timeout: 30000 }).catch(() => {});
		}
		const devBadge = await page.$("nextjs-portal");
		if (devBadge) console.warn("[perf-renderer] WARNING: dev indicator found — these are not production numbers");
		for (const route of ROUTES) {
			const runs = [];
			for (let i = 0; i < RUNS; i++) runs.push(await visit(page, origin, route));
			results.push(medianRun(route, runs));
		}
		const switches = [];
		for (const [from, to] of [[ROUTES[0], ROUTES[1]], [ROUTES[1], ROUTES[0]], [ROUTES[2], ROUTES[0]]]) {
			switches.push(await switchVisit(page, { origin, ...from }, to));
		}
		switchMedian = round(median(switches));
	} finally {
		await browser.close();
	}

	const save = arg("save");
	if (save) fs.writeFileSync(path.resolve(save), JSON.stringify(results, null, 2) + "\n");
	const comparePath = arg("compare");
	const before = comparePath ? JSON.parse(fs.readFileSync(path.resolve(comparePath), "utf8")) : null;
	printTable(results, before);
	console.log(`Visited-route switch median (rail click): ${switchMedian} ms${before ? "" : ""}`);
	const chunks = arg("chunks");
	if (chunks) printChunks(fs.readFileSync(path.resolve(chunks), "utf8"));
	if (arg("json")) console.log(JSON.stringify(results, null, 2));
}

/** Median of each numeric column over LH_PERF_RUNS repeated visits. */
function medianRun(route, runs) {
	const num = (pick) => median(runs.map(pick));
	return {
		route: route.name,
		path: route.path,
		selector: route.selector,
		runs: runs.length,
		meaningfulMs: round(num((r) => r.meaningfulMs)),
		longTasks: {
			count: num((r) => r.longTasks.count),
			totalMs: round(num((r) => r.longTasks.totalMs)),
			worstMs: round(num((r) => r.longTasks.worstMs)),
			thresholdMs: LONG_TASK_MS,
			windowMs: IDLE_MS,
		},
		rafIdle: { avg: round(num((r) => r.rafIdle.avg)), p95: round(num((r) => r.rafIdle.p95)) },
		rafScroll: { avg: round(num((r) => r.rafScroll.avg)), p95: round(num((r) => r.rafScroll.p95)) },
		sceneFrameMs: { avg: round(num((r) => r.sceneFrameMs.avg)), p95: round(num((r) => r.sceneFrameMs.p95)) },
	};
}

function cell(value, prior) {
	if (prior === undefined) return String(value);
	const delta = round(value - prior);
	const sign = delta > 0 ? "+" : "";
	return `${value} (${sign}${delta})`;
}

function printTable(results, before) {
	const byRoute = new Map((before || []).map((row) => [row.route, row]));
	const columns = ["Route", "First visible ms", "Long tasks/5s", "Worst task ms", "Idle rAF avg", "Idle rAF p95", "Scroll rAF avg", "Scroll rAF p95", "Scene paint avg", "Scene paint p95"];
	const rows = results.map((row) => {
		const old = byRoute.get(row.route);
		const value = (getter) => cell(getter(row), old ? getter(old) : undefined);
		return [
			row.route,
			value((r) => r.meaningfulMs),
			value((r) => r.longTasks.count),
			value((r) => r.longTasks.worstMs),
			value((r) => r.rafIdle.avg),
			value((r) => r.rafIdle.p95),
			value((r) => r.rafScroll.avg),
			value((r) => r.rafScroll.p95),
			value((r) => r.sceneFrameMs.avg),
			value((r) => r.sceneFrameMs.p95),
		];
	});
	const widths = columns.map((column, index) => Math.max(column.length, ...rows.map((row) => row[index].length)));
	const line = (cells) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(" | ")} |`;
	console.log(`Medians over ${RUNS} production runs per route.`);
	console.log(line(columns));
	console.log(`| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`);
	for (const row of rows) console.log(line(row));
	console.log("\nrAF columns are display-clock intervals (headless values are not paint costs); scene paint columns measure painter.frame() directly.");
	console.log(`Long tasks: PerformanceObserver (> ${LONG_TASK_MS} ms) in the first ${IDLE_MS} ms after navigation.`);
	if (before) console.log("Values in parentheses are deltas versus the baseline (negative is better).");
}

/** First-load JS table from a captured `next build` log (§2 of the spec). */
function printChunks(log) {
	const rows = [];
	for (const line of log.split(/\r?\n/)) {
		if (!line.includes("│")) continue;
		const cells = line.split("│").map((cell) => cell.trim()).filter(Boolean);
		if (cells.length < 3) continue;
		const size = cells.findIndex((cell) => /kB$/.test(cell));
		if (size < 0) continue;
		const route = cells[size - 1];
		const firstLoad = cells[size + 2];
		if (route && /kB$/.test(firstLoad || "")) rows.push({ route, kb: Number.parseFloat(firstLoad) });
	}
	if (!rows.length) {
		console.log("\nNo first-load chunk rows found in the build log.");
		return;
	}
	rows.sort((a, b) => b.kb - a.kb);
	console.log(`\nLargest first-load JS chunks (next build, ${rows.length} rows):`);
	for (const row of rows.slice(0, 10)) console.log(`  ${String(row.kb).padStart(8)} kB  ${row.route}`);
}

main().catch((error) => {
	console.error(`[perf-renderer] ${error && error.message ? error.message : error}`);
	process.exitCode = 1;
});
