/**
 * Renderer performance probe for the Electron window (T166).
 *
 * Usage:
 *   npm run dev                       # dev server on :3000 (in another terminal)
 *   node scripts/perf-renderer.cjs                       # print a table
 *   node scripts/perf-renderer.cjs --save=before.json    # keep a baseline
 *   node scripts/perf-renderer.cjs --compare=before.json # before/after table
 *
 * Uses puppeteer-core with the locally installed Chrome, matching the smoke
 * scripts in scripts/. No model/provider calls are made: only the four main
 * routes are loaded and their rendering is sampled.
 *
 * For each route the script records
 *   - time from navigation start to the first meaningful element (ms),
 *   - long tasks (> 50 ms) during the first 5 s (count and worst duration),
 *   - average and 95th-percentile frame time over 5 s idle and 3 s scroll.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const ROUTES = [
	{ name: "Today", path: "/", selectors: ['[data-testid="today-header"]', "main", "#lh-app"] },
	{ name: "Subjects", path: "/subjects", selectors: ["main", '[data-testid="subjects"]', "#lh-app"] },
	{ name: "Workspace", path: "/workspace", selectors: ["main", '[data-workspace]', "#lh-app"] },
	{ name: "Settings", path: "/settings", selectors: ["main", '[data-testid="settings"]', "#lh-app"] },
];

const IDLE_MS = 5000;
const SCROLL_MS = 3000;
const LONG_TASK_MS = 50;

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

function stats(samples) {
	if (!samples.length) return { avg: 0, p95: 0 };
	const sorted = [...samples].sort((a, b) => a - b);
	const avg = samples.reduce((sum, value) => sum + value, 0) / samples.length;
	return {
		avg: Math.round(avg * 100) / 100,
		p95: Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] * 100) / 100,
	};
}

/** Injected once per navigation: buffered long tasks and a frame sampler. */
function installInstrumentation() {
	window.__lhPerf = { longTasks: [] };
	try {
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				if (entry.duration > 50) window.__lhPerf.longTasks.push(Math.round(entry.duration * 100) / 100);
			}
		}).observe({ type: "longtask", buffered: true });
	} catch {
		// Safari / older Chrome: long-task observation is best effort.
	}
	/** Sample rAF deltas for `ms` and, when `scroll`, scroll the page each frame. */
	window.__lhSample = (ms, scroll) => new Promise((resolve) => {
		const deltas = [];
		let previous = performance.now();
		const stop = previous + ms;
		const step = (now) => {
			deltas.push(now - previous);
			previous = now;
			if (scroll) window.scrollBy(0, 48);
			if (now < stop) requestAnimationFrame(step);
			else resolve(deltas.slice(1));
		};
		requestAnimationFrame(step);
	});
}

async function main() {
	const origin = process.env.LH_PERF_URL || "http://127.0.0.1:3000";
	try {
		const response = await fetch(origin, { signal: AbortSignal.timeout(5000) });
		await response.arrayBuffer();
	} catch {
		throw new Error(`Dev server not reachable at ${origin}; start it with \`npm run dev\` first`);
	}
	const executablePath = chromePath();
	const browser = await puppeteer.launch({
		executablePath,
		headless: true,
		args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"],
	});
	const results = [];
	try {
		const page = await browser.newPage();
		page.setDefaultTimeout(30000);
		await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
		// Warm the dev server's per-route compilation so the numbers describe
		// rendering work rather than one-off Turbopack startup cost.
		for (const route of ROUTES) {
			await page.goto(origin + route.path, { waitUntil: "domcontentloaded", timeout: 60000 });
			await page.waitForSelector(route.selectors[0], { timeout: 30000 }).catch(() => {});
		}
		for (const route of ROUTES) {
			await page.evaluateOnNewDocument(installInstrumentation);
			const started = Date.now();
			await page.goto(origin + route.path, { waitUntil: "domcontentloaded", timeout: 60000 });
			let selector = route.selectors[0];
			for (const candidate of route.selectors) {
				try {
					await page.waitForSelector(candidate, { timeout: 15000 });
					selector = candidate;
					break;
				} catch {
					// try the next meaningful-element candidate
				}
			}
			const meaningfulMs = Date.now() - started;
			const idle = stats(await page.evaluate((ms) => window.__lhSample(ms, false), IDLE_MS));
			const longTasks = await page.evaluate(() => window.__lhPerf.longTasks.slice());
			const scroll = stats(await page.evaluate((ms) => window.__lhSample(ms, true), SCROLL_MS));
			results.push({
				route: route.name,
				path: route.path,
				selector,
				meaningfulMs,
				longTasks: {
					count: longTasks.length,
					totalMs: Math.round(longTasks.reduce((a, b) => a + b, 0) * 100) / 100,
					worstMs: longTasks.length ? Math.max(...longTasks) : 0,
					thresholdMs: LONG_TASK_MS,
				},
				idle,
				scroll,
			});
		}
	} finally {
		await browser.close();
	}

	const save = arg("save");
	if (save) fs.writeFileSync(path.resolve(save), JSON.stringify(results, null, 2) + "\n");
	const comparePath = arg("compare");
	const before = comparePath ? JSON.parse(fs.readFileSync(path.resolve(comparePath), "utf8")) : null;
	printTable(results, before);
	if (arg("json")) console.log(JSON.stringify(results, null, 2));
}

function cell(value, prior) {
	if (prior === undefined) return String(value);
	const delta = Math.round((value - prior) * 100) / 100;
	const sign = delta > 0 ? "+" : "";
	return `${value} (${sign}${delta})`;
}

function printTable(results, before) {
	const byRoute = new Map((before || []).map((row) => [row.route, row]));
	const columns = ["Route", "First meaningful ms", "Long tasks (5s)", "Worst task ms", "Idle avg ms", "Idle p95 ms", "Scroll avg ms", "Scroll p95 ms"];
	const rows = results.map((row) => {
		const old = byRoute.get(row.route);
		const value = (key, getter) => cell(getter(row), old ? getter(old) : undefined);
		return [
			row.route,
			value("meaningful", (r) => r.meaningfulMs),
			value("longTasks", (r) => `${r.longTasks.count}`),
			value("worst", (r) => r.longTasks.worstMs),
			value("idleAvg", (r) => r.idle.avg),
			value("idleP95", (r) => r.idle.p95),
			value("scrollAvg", (r) => r.scroll.avg),
			value("scrollP95", (r) => r.scroll.p95),
		];
	});
	const widths = columns.map((column, index) => Math.max(column.length, ...rows.map((row) => row[index].length)));
	const line = (cells) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(" | ")} |`;
	console.log(line(columns));
	console.log(`| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`);
	for (const row of rows) console.log(line(row));
	console.log(`\nFrame-time samples: requestAnimationFrame deltas; long tasks: PerformanceObserver (> ${LONG_TASK_MS} ms) buffered from navigation start.`);
	if (before) console.log("Values in parentheses are deltas versus the baseline (negative is better).");
}

main().catch((error) => {
	console.error(`[perf-renderer] ${error && error.message ? error.message : error}`);
	process.exitCode = 1;
});
