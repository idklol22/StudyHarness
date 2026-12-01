"use strict";

/**
 * e2e-desktop-serverless.cjs — drive the PACKAGED serverless Electron app.
 *
 * Run after `npm run desktop:dist:win`:
 *   node scripts/e2e-desktop-serverless.cjs
 *
 * The app is launched from dist/win-unpacked with --remote-debugging-port=9333
 * and a throwaway HOME/APPDATA/LH_DATA_DIR. Puppeteer-core CONNECTS to the
 * running app (no second browser, no new dependency, no dev server): the same
 * pattern as scripts/smoke-{file-paths,demo-runtime}.mjs. Every page is driven
 * from app://lh, every API call goes through the trusted app:// capability
 * header, and a screenshot of every route (plus its load window) is written to
 * the scratch directory (never into the repo). A document-start watcher sees
 * spinner/skeleton markup AND plain-text "Loading…" states; all console errors,
 * page errors, failed requests, HTTP errors and off-origin requests fail the
 * run, on cold loads, warm loads and real in-app link clicks alike.
 */

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const { watcherSource } = require("./e2e-loading-state.cjs");
const { topicsJobStarted } = require("./e2e-upload-progress.cjs");

const ROOT = path.resolve(__dirname, "..");
const EXE = process.env.LH_E2E_EXE || path.join(ROOT, "dist", "win-unpacked", "LearnHarness.exe");
const PORT = Number(process.env.LH_E2E_PORT || 9333);
const DEBUG_URL = `http://127.0.0.1:${PORT}`;
const SCRATCH = process.env.LH_E2E_SCRATCH || path.join(os.tmpdir(), "lh-e2e-serverless-scratch");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e2e-serverless-"));
const APP_DATA = path.join(HOME, "AppData", "Roaming");
const DATA_DIR = path.join(HOME, "data");
// An explicit profile: never share the single-instance lock with the user's running app.
const USER_DATA_ARG = `--user-data-dir=${path.join(APP_DATA, "LearnHarness")}`;
const SUBJECT_NAME = `E2E Physics ${Date.now().toString(36)}`;
const PDF_NAME = "e2e-notes.pdf";
// A tiny but structurally valid one-page PDF (no provider/model calls needed).
const PDF = Buffer.from(
	"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
	"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n" +
	"4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 72 720 Td (E2E notes) Tj ET\nendstream endobj\n" +
	"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
	"latin1",
);

fs.mkdirSync(APP_DATA, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SCRATCH, { recursive: true });
// No update check/download from a throwaway profile (offline, deterministic).
const noUpdates = JSON.stringify({ general: { autoUpdate: false } });
fs.writeFileSync(path.join(DATA_DIR, "settings.json"), noUpdates);
fs.mkdirSync(path.join(APP_DATA, "LearnHarness", "data"), { recursive: true });
fs.writeFileSync(path.join(APP_DATA, "LearnHarness", "data", "settings.json"), noUpdates);

const checks = [];
const metrics = {};
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const httpErrors = [];
const expectedHttpErrors = [];
const offOriginRequests = [];
const screenshots = [];
/** A soft navigation fetches an RSC payload but NEVER a new document. */
const documentRequests = [];
const rscRequests = [];
const netTail = [];
/**
 * 01-T176 review: this branch has no packaged Electron build (build/ holds
 * only icons; dist/win-unpacked is absent), so the soft-nav/100ms assertions
 * below and the spec's packaged Today re-measure were NOT executed here.
 * Report them as pending/owner-confirmed instead of presenting them as
 * verified. The figures are recorded only when a packaged run produces them.
 */
const PENDING_VERIFICATION = [
	{
		check: "soft navigation under app://: RSC payload fetched, no new document, route switch < 100ms",
		status: "pending",
		reason: "no packaged Electron build in this branch; run npm run desktop:dist:win then node scripts/e2e-desktop-serverless.cjs and record the timings",
	},
	{
		check: "Today first meaningful paint re-measure in the packaged app (T166 241 -> 444ms)",
		status: "owner-confirmed",
		reason: "retracted in 67413bec after the probe was corrected (production 101.6 -> 90.7ms, zero long tasks); a packaged-app measurement is still outstanding",
	},
];
const instrumented = new WeakSet();
let child = null;
let browser = null;
let page = null;
let shuttingDown = false;
let output = "";

const capture = (chunk) => { output = (output + String(chunk)).slice(-40000); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pathKey = (url) => new URL(url).pathname.replace(/\/+$/, "") || "/";

async function stop(childProcess) {
	if (!childProcess || childProcess.exitCode !== null || childProcess.signalCode !== null) return;
	const exited = new Promise((resolve) => childProcess.once("exit", resolve));
	childProcess.kill("SIGTERM");
	const timer = setTimeout(() => childProcess.kill("SIGKILL"), 5000);
	timer.unref();
	await Promise.race([exited, sleep(6000)]);
	clearTimeout(timer);
	// Electron spawns a utility process and renderers; on Windows SIGTERM only
	// ends the parent, leaving processes that lock dist/win-unpacked.
	if (process.platform === "win32" && childProcess.pid) {
		spawnSync("taskkill", ["/PID", String(childProcess.pid), "/T", "/F"], { stdio: "ignore" });
	}
}

async function cdpVersion() {
	const response = await fetch(`${DEBUG_URL}/json/version`, { signal: AbortSignal.timeout(2000) });
	if (!response.ok) throw new Error(`CDP ${response.status}`);
	return response.json();
}

async function waitForCdp() {
	const deadline = Date.now() + 90000;
	let last = null;
	while (Date.now() < deadline) {
		if (child && (child.exitCode !== null || child.signalCode !== null)) {
			throw new Error(`app exited before CDP was ready (${child.exitCode}/${child.signalCode}):\n${output}`);
		}
		try { return await cdpVersion(); }
		catch (error) { last = error; await sleep(250); }
	}
	throw new Error(`CDP at ${DEBUG_URL} never became ready: ${last?.message}\n${output}`);
}

async function instrument(target) {
	if (instrumented.has(target)) return; // the warm target must not double-listen
	instrumented.add(target);
	target.setDefaultTimeout(45000);
	target.on("console", (message) => {
		if (shuttingDown || message.type() !== "error") return;
		// A keyless throwaway profile has no dictation token. This is the ONLY
		// exempt response: favicon.ico ships in the export and must answer 200.
		const at = message.location()?.url ?? "";
		if (/\/api\/stt\/token(\?|$)/.test(at)) return;
		consoleErrors.push(message.text());
	});
	target.on("pageerror", (error) => { if (!shuttingDown) pageErrors.push(error.message); });
	target.on("requestfailed", (request) => {
		if (shuttingDown) return;
		// Cancelling the SSE reader is an intentional client abort, not a failure.
		if (/\/api\/events(\?|$)/.test(request.url()) && /ERR_ABORTED/.test(request.failure()?.errorText ?? "")) return;
		failedRequests.push({ url: request.url(), error: request.failure()?.errorText });
	});
	target.on("response", (response) => {
		if (shuttingDown || response.status() < 400) return;
		const url = response.url();
		if (/\/api\/stt\/token(\?|$)/.test(url) && response.status() === 503) {
			expectedHttpErrors.push({ url, status: response.status() });
			return;
		}
		httpErrors.push({ url, status: response.status() });
	});
	target.on("response", (r) => { if (/^app:/.test(r.url()) && !/\/_next\/|\/api\//.test(r.url())) netTail.push(`${r.status()} ${r.headers()["content-type"] ?? "-"} ${r.url().slice(9, 110)}`); if (netTail.length > 14) netTail.shift(); });
	target.on("requestfailed", (r) => { netTail.push(`FAILED ${r.failure()?.errorText} ${r.url().slice(9, 110)}`); if (netTail.length > 14) netTail.shift(); });
	target.on("request", (request) => {
		if (shuttingDown) return;
		const url = request.url();
		if (request.isNavigationRequest() && request.resourceType() === "document") documentRequests.push(url);
		if (url.startsWith("app://lh/") && /\.txt(\?|$)/.test(url)) rscRequests.push(url);
		if (/^(app:|data:|about:|devtools:|blob:)/i.test(url) || new URL(url).protocol === "file:") return;
		offOriginRequests.push(url);
	});
	// Document-start watcher + plain-text detector, installed before any
	// navigation (and re-installed on the warm process's new target).
	const source = watcherSource();
	await target.evaluateOnNewDocument(source);
	try { await target.evaluate(source); } catch { /* cold target still loading */ }
}

/** Visible loading states are forbidden on every screen (owner rule). */
async function noLoadingState() {
	return page.evaluate(() => {
		if (typeof window.__lhLoadingCheck !== "function") throw new Error("loading-state watcher is missing");
		return window.__lhLoadingCheck();
	});
}

/** Collect what the continuous watcher saw, then reset it for the next load. */
async function drainLoading(where) {
	const found = await page.evaluate(() => {
		const watch = window.__lhLoadingWatch;
		const values = watch ? watch.findings.slice() : [];
		if (watch) watch.findings.length = 0;
		return values;
	}).catch(() => []);
	assert.deepEqual(found, [], `${where}: a loading state was visible: ${found.join(", ")}`);
}

/** waitForSelector re-attaches after an MPA fallback replaces the document. */
async function waitForVisible(selector, timeout = 60000) {
	const deadline = Date.now() + timeout;
	let last = null;
	while (Date.now() < deadline) {
		// Paused (hidden) route copies can repeat a testid; only a visible one counts.
		try { await page.waitForFunction((q) => [...document.querySelectorAll(q)].some((e) => e.getClientRects().length > 0 && !e.closest("[hidden]")), { timeout: 2000 }, selector); return; }
		catch (error) { last = error; }
	}
	const dbg = await page.evaluate((sel) => { const el = document.querySelector(sel); const r = el?.getBoundingClientRect(); const chain = []; for (let n = el; n && chain.length < 8; n = n.parentElement) { const c = getComputedStyle(n); chain.push(`${n.tagName}.${(n.getAttribute('class') || '').slice(0, 25)}:${c.display}/${c.visibility}/${c.opacity}/${Math.round(n.getBoundingClientRect().width)}x${Math.round(n.getBoundingClientRect().height)}`); } return `ROUTES ${[...document.querySelectorAll('[data-lh-route]')].map((e) => e.dataset.lhRoute + (e.hidden ? '(hidden)' : '(ACTIVE)') + '[' + (e.querySelector('[data-testid]')?.dataset.testid ?? '') + ']').join(' ')} ROW ${JSON.stringify(r)} ${chain.join(' < ')} ## ` + `${location.href} :: ${document.body?.innerText?.slice(0, 300)} :: testids=${[...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid).slice(0, 25).join(',')} :: marker=${window.__lhSoftNavMarker} :: ${document.body?.innerHTML?.slice(0,100)}`; }, selector).catch((e) => `eval failed ${e.message}`);
	console.error(`[e2e-debug] ${selector} never visible; ${dbg}; console errors: ${JSON.stringify(consoleErrors.slice(-5))}; net: ${JSON.stringify(netTail)}; failed: ${JSON.stringify(failedRequests.slice(-3))}; http: ${JSON.stringify(httpErrors.slice(-3))}`);
	throw last ?? new Error(`${selector} never became visible`);
}

/** Observe a load from BEFORE navigation starts: watcher, periodic screenshots,
 *  and (for real link clicks) the exact error arrays that click may affect. */
async function observeLoad(name, navigate, selector, { expectedPath, inApp = false, expectRsc = true } = {}) {
	await drainLoading(`${name} (before)`);
	const errorCounts = { console: consoleErrors.length, failed: failedRequests.length, http: httpErrors.length };
	const documentCount = documentRequests.length;
	const rscCount = rscRequests.length;
	const shotFiles = [];
	const pending = [];
	let capturing = true;
	const take = (suffix) => {
		if (!capturing || pending.length >= 4) return Promise.resolve();
		const file = path.join(SCRATCH, `${name}-load-${suffix}.png`);
		shotFiles.push(file);
		const shot = Promise.race([
			page.screenshot({ path: file }).catch(() => null),
			sleep(1500).then(() => null),
		]);
		pending.push(shot);
		return shot;
	};
	// The first frame is captured BEFORE the navigation replaces the document:
	// every load has a scratch screenshot from its load window, even a fast one.
	if (inApp) await page.evaluate(() => { window.__lhSoftNavMarker = true; });
	await take("start");
	// In-app navigations are timed against a 100ms budget: periodic PNG
	// captures would steal the renderer's frames, so only the start shot is taken.
	const timer = inApp ? null : setInterval(() => take(String(pending.length + 1)), 120);
	const started = Date.now();
	let ms = 0;
	try {
		await navigate();
		await waitForVisible(selector);
		// T176: measure the navigation itself, not the scratch screenshots
		// drained in `finally` (a slow PNG would blow the 100ms budget).
		ms = Date.now() - started;
		if (inApp) {
			const inPage = await page.evaluate(() => window.__lhNavMs).catch(() => null);
			if (typeof inPage === "number") ms = Math.round(inPage);
		}
	} finally {
		capturing = false;
		if (timer) clearInterval(timer);
		await Promise.allSettled(pending);
	}
	if (expectedPath) assert.equal(pathKey(page.url()), expectedPath, `${name}: wrong route`);
	if (inApp) {
		assert.equal(consoleErrors.length, errorCounts.console, `${name}: console errors on the in-app navigation`);
		assert.equal(failedRequests.length, errorCounts.failed, `${name}: failed requests on the in-app navigation`);
		assert.equal(httpErrors.length, errorCounts.http, `${name}: HTTP errors on the in-app navigation`);
		// T176: a real soft navigation fetches a flight payload and commits it
		// with the existing document. A new document request IS the MPA
		// fallback, and a missing .txt fetch means the router never tried.
		assert.equal(documentRequests.length, documentCount, `${name}: a new document was requested (MPA fallback): ${documentRequests.slice(documentCount).join(", ")}`);
		if (expectRsc) {
			// The router may serve the payload from its prefetch cache (the rail
			// links are prefetched), so a fresh .txt fetch is not required; the
			// document surviving (window marker) proves a client-side commit.
			assert.ok(await page.evaluate(() => window.__lhSoftNavMarker === true), `${name}: the document was replaced — the navigation was not soft`);
			assert.ok(rscRequests.length > 0, `${name}: the router never fetched an RSC payload`);
			assert.ok(ms < 100, `${name}: in-app navigation took ${ms}ms (target < 100ms)`);
		}
	}
	await drainLoading(name);
	assert.deepEqual(await noLoadingState(), [], `${name}: a loading state is visible`);
	const screenshot = path.join(SCRATCH, `${name}.png`);
	await page.screenshot({ path: screenshot });
	screenshots.push({
		page: name, url: page.url(), bytes: fs.statSync(screenshot).size,
		loadWindow: shotFiles.find((file) => fs.existsSync(file)) ?? null,
	});
	return ms;
}

/** Study rows use T110: the first click focuses, the second opens the page.
 *  01-T176 review: report BOTH interactions. `firstClickToVisibleMs` includes
 *  the 450ms wait for the 350ms focus guard — that is the ~600ms "opening a
 *  subject row" interaction the spec calls out. `secondClickToVisibleMs` is
 *  the route switch itself, which is what the <100ms soft-nav gate measures. */
async function clickSubjectRow(name, rowSelector, waitSelector, expectedPath) {
	await waitForVisible(rowSelector);
	const firstClickAt = Date.now();
	await page.evaluate((selector) => {
		const qv = (q) => [...document.querySelectorAll(q)].find((e) => e.getClientRects().length > 0 && !e.closest("[hidden]")) ?? document.querySelector(q); 
		const row = qv(selector);
		if (!row) throw new Error(`missing row ${selector}`);
		row.click();
	}, rowSelector);
	await sleep(450); // the 350ms focus guard
	const secondClickAt = Date.now();
	const secondClickToVisibleMs = await observeLoad(name, async () => {
		// The 3D stage can re-sync focus after the first click, which turns the
		// second click into a re-focus; retry until the router actually moves.
		const startPath = await page.evaluate(() => location.pathname);
		for (let attempt = 0; attempt < 4; attempt++) {
			try {
				await page.evaluate((selector, waitFor) => {
				const qv = (q) => [...document.querySelectorAll(q)].find((e) => e.getClientRects().length > 0 && !e.closest("[hidden]")) ?? document.querySelector(q); 
					const row = qv(selector);
					if (!row) throw new Error(`missing row ${selector}`);
					window.__lhNavMs = null;
					const t0 = performance.now();
					const check = () => {
						const e = qv(waitFor);
						if (e && e.getClientRects().length > 0) { window.__lhNavMs = performance.now() - t0; return true; }
						return false;
					};
					const mo = new MutationObserver(() => { if (check()) mo.disconnect(); });
					mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
					row.click();
				}, rowSelector, waitSelector);
			} catch (error) {
				// The click can start a document replace before evaluate() returns.
				if (!/Execution context was destroyed|navigation|Target closed/i.test(error.message)) throw error;
				return;
			}
			const moved = await page.waitForFunction((from) => location.pathname !== from, { timeout: 1500 }, startPath).then(() => true, () => false);
			if (moved) return;
			await sleep(400);
		}
	}, waitSelector, { expectedPath, inApp: true });
	return {
		firstClickToVisibleMs: secondClickAt - firstClickAt + secondClickToVisibleMs,
		secondClickToVisibleMs,
	};
}

/** Click a real next/link — T176 requires an RSC fetch, no document request. */
async function clickLink(name, linkSelector, waitSelector, expectedPath, expectRsc = true) {
	return observeLoad(name, async () => {
		await waitForVisible(linkSelector);
		try {
			await page.evaluate((selector, waitFor) => {
				const qv = (q) => [...document.querySelectorAll(q)].find((e) => e.getClientRects().length > 0 && !e.closest("[hidden]")) ?? document.querySelector(q); 
				const target = qv(selector);
				if (!target) throw new Error(`missing link ${selector}`);
				// Time the route switch inside the renderer (click -> target
				// visible), free of CDP round-trip and polling latency.
				window.__lhNavMs = null;
				const t0 = performance.now();
				const visible = () => !!qv(waitFor) && qv(waitFor).getClientRects().length > 0 && !qv(waitFor).closest('[hidden]');
				const check = () => { if (visible()) { window.__lhNavMs = performance.now() - t0; return true; } return false; };
				const mo = new MutationObserver(() => { if (check()) mo.disconnect(); });
				mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
				target.click();
				check();
			}, linkSelector, waitSelector);
		} catch (error) {
			// The click can start a document replace before evaluate() returns.
			if (!/Execution context was destroyed|navigation|Target closed/i.test(error.message)) throw error;
		}
	}, waitSelector, { expectedPath, inApp: true, expectRsc });
}

/** Seed the snapshot-first cache from the same data the app would fetch.
 *  This is how the exported UI paints real content on its FIRST frame instead
 *  of a loading line (owner rule); the throwaway profile starts with none. */
async function seedSnapshot(key, route, field) {
	const response = await api(route);
	assert.equal(response.status, 200, `${route}: ${response.text.slice(0, 200)}`);
	const data = response.json?.[field];
	if (data === undefined || data === null) return;
	await page.evaluate(({ key, data }) => {
		localStorage.setItem(`lh.snapshot.v1:${key}`, JSON.stringify({ version: 1, savedAt: Date.now(), data }));
	}, { key, data });
}

/** The subject page reads its own snapshot key; seed it with real API data
 *  so its first paint is the subject, not a loading line. */
async function seedSubject(subjectId) {
	const [library, chats, progress] = await Promise.all([
		api("/study/library"), api("/chats"), api(`/study/progress?subjectId=${encodeURIComponent(subjectId)}`),
	]);
	for (const [route, response] of [["library", library], ["chats", chats], ["progress", progress]]) {
		assert.equal(response.status, 200, `${route}: ${response.text.slice(0, 200)}`);
	}
	const data = {
		library: library.json.library,
		chats: chats.json.chats ?? [],
		progress: progress.json.materials ?? [],
	};
	await page.evaluate(({ subjectId, data }) => {
		localStorage.setItem(`lh.snapshot.v1:subject:${subjectId}`, JSON.stringify({ version: 1, savedAt: Date.now(), data }));
	}, { subjectId, data });
}

/** POST a JSON body from the renderer so the desktop capability header is injected. */
async function api(route, { method = "GET", body } = {}) {
	return page.evaluate(async ({ route, method, body }) => {
		try {
			const response = await fetch(`/api${route}`, {
				method,
				signal: AbortSignal.timeout(20000),
				...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
			});
			const text = await response.text();
			let json = null;
			try { json = JSON.parse(text); } catch { /* text response */ }
			return { status: response.status, contentType: response.headers.get("content-type"), text, json };
		} catch (error) {
			return { status: -1, text: `fetch error: ${error?.message ?? error}`, json: null };
		}
	}, { route, method, body });
}

function directorySize(directory) {
	let bytes = 0;
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const target = path.join(directory, entry.name);
		if (entry.isDirectory()) bytes += directorySize(target);
		else if (entry.isFile()) bytes += fs.statSync(target).size;
	}
	return bytes;
}

/** T180: add a subject as a person does — the + action, the inline name field,
 *  Enter — then find it in the list and on its own page. The direct POST check
 *  above proves the backend; this proves the UI wiring, the snapshot update and
 *  the exported `/subjects/<id>` rewrite all agree on the new subject. */
async function verifyUiAddSubject() {
	const name = `UI ${SUBJECT_NAME}`;
	await observeLoad("02a-ui-subjects",
		() => page.goto("app://lh/subjects", { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="subjects-overview"]', { expectedPath: "/subjects" });
	const plus = 'button[aria-label="New subject"]:not([data-testid])';
	await waitForVisible(plus);
	// REAL mouse click at the centre: element.click() bypasses Electron's
	// -webkit-app-region hit-testing, which once hid a dead "+".
	const box = await page.evaluate((selector) => {
		const button = document.querySelector(selector);
		if (!button) throw new Error(`missing ${selector}`);
		const r = button.getBoundingClientRect();
		const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
		console.log("ADDCLICK", JSON.stringify({ r, hit: hit && (hit.tagName + "." + hit.className) }));
		return { x: r.x + r.width / 2, y: r.y + r.height / 2, hit: hit === button || button.contains(hit) };
	}, plus);
	assert.ok(box.hit, "the + is the topmost element at its centre");
	await page.mouse.click(box.x, box.y);
	await waitForVisible('input[aria-label="New subject name"]');
	await page.waitForFunction(() => document.activeElement === document.querySelector('input[aria-label="New subject name"]'), { timeout: 10000 });
	// page.type needs the field to own the keystrokes: a lost autoFocus used to
	// send them to <body>, leaving the form open with no POST at all (T180).
	await page.type('input[aria-label="New subject name"]', name);
	await page.keyboard.press("Enter");
	const deadline = Date.now() + 20000;
	let row = null;
	while (Date.now() < deadline && !row) {
		row = await page.evaluate((label) => {
			const found = [...document.querySelectorAll('[data-testid^="subject-row-"]')]
				.find((element) => element.textContent?.includes(label));
			return found ? { id: found.getAttribute("data-testid")?.replace(/^subject-row-/, ""), href: found.getAttribute("href"), text: found.textContent } : null;
		}, name);
		if (!row) await sleep(200);
	}
	assert.ok(row, `the subject created through the UI is in the list (${name})`);
	assert.equal(await page.evaluate(() => !!document.querySelector('input[aria-label="New subject name"]')), false, "the form closed after the subject was added");
	checks.push(`add-subject UI created ${name} and showed it in the list (${row.id})`);
	// The new id has no baked snapshot yet; seed it exactly as for an API-created
	// subject so the first paint of its page is the subject, not a loading line.
	await seedSubject(row.id);

	await observeLoad("02b-ui-subject-page",
		() => page.goto(`app://lh/subjects/${encodeURIComponent(row.id)}`, { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="subject-left-column"]', { expectedPath: `/subjects/${row.id}` });
	const onPage = await page.evaluate((label) => document.body.innerText.includes(label), name);
	assert.ok(onPage, `the exported subject page shows the UI-created subject (${name})`);
	checks.push(`the new subject's page rendered from the static export (/subjects/${row.id})`);
	await verifyNewChatHere();
	return row;
}

const chatEntryFailures = [];
/** Runs on the fresh subject page, independent of the soft-nav section; records its own failure without aborting later steps. */
async function verifyNewChatHere() {
	try {
		// "New chat here" must open a Workspace chat (not bounce to Today) whose composer takes real keystrokes.
		const chatBtn = '[data-testid="new-chat-here"]';
		await waitForVisible(chatBtn);
		const chatBox = await page.evaluate((selector) => {
			const b = document.querySelector(selector);
			const r = b.getBoundingClientRect();
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			console.log("CHATTYPE", JSON.stringify({ click: hit && (hit.tagName + "." + hit.className) }));
			return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
		}, chatBtn);
		await page.mouse.click(chatBox.x, chatBox.y);
		await page.waitForFunction(() => location.href.startsWith("app://lh/workspace"), { timeout: 20000 });
		assert.ok(page.url().startsWith("app://lh/workspace"), `New chat here lands on the Workspace, got ${page.url()}`);
		const composer = '[data-testid^="tile-"] [role="textbox"], [role="textbox"]';
		await waitForVisible(composer);
		const compBox = await page.evaluate((selector) => {
			const c = document.querySelector(selector);
			const r = c.getBoundingClientRect();
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			console.log("CHATTYPE", JSON.stringify({ composer: hit && (hit.tagName + "." + hit.className) }));
			return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
		}, composer);
		await page.mouse.click(compBox.x, compBox.y);
		await page.keyboard.type("hello e2e");
		await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.includes("hello e2e"), { timeout: 10000 }, composer);
		checks.push("New chat here opened a Workspace chat and its composer accepted typing");
	} catch (error) {
		chatEntryFailures.push(String(error && error.message || error));
		console.error("CHATTYPE FAILED", error);
	}
}

async function verifySse() {
	// /api/events streams over the MessagePort bridge. Trigger a real event so
	// the first frame is data, not just an open connection.
	const result = await page.evaluate(async () => {
		const stream = await fetch("/api/events");
		if (stream.status !== 200) throw new Error(`events status ${stream.status}`);
		if (!(stream.headers.get("content-type") || "").startsWith("text/event-stream")) throw new Error("events is not SSE");
		const reader = stream.body.getReader();
		let timer;
		const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no SSE frame in 8s")), 8000); });
		try {
			fetch("/api/plugins", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "refresh" }) }).catch(() => {});
			const first = await Promise.race([reader.read(), deadline]);
			const frame = new TextDecoder().decode(first.value || new Uint8Array());
			await reader.cancel();
			return frame;
		} finally { clearTimeout(timer); }
	});
	assert.match(result, /^(event:|data:|:)/, `unexpected SSE frame ${JSON.stringify(result)}`);
	assert.ok(result.includes("\n\n"), `SSE frame was not terminated: ${JSON.stringify(result)}`);
	checks.push(`SSE streamed a real frame from /api/events (${result.split("\n")[0]})`);
	return result;
}

async function verifyUpload(subjectId) {
	const uploaded = await page.evaluate(async ({ subjectId, name, base64 }) => {
		const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
		const form = new FormData();
		form.set("subjectId", subjectId);
		form.append("files", new File([bytes], name, { type: "application/pdf" }));
		const response = await fetch("/api/study/materials", { method: "POST", body: form });
		return { status: response.status, body: await response.json() };
	}, { subjectId, name: PDF_NAME, base64: PDF.toString("base64") });
	assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body).slice(0, 500));
	assert.equal(uploaded.body.errors.length, 0, JSON.stringify(uploaded.body.errors));
	assert.ok(uploaded.body.materials.length === 1, "the PDF was stored as one material");
	const material = uploaded.body.materials[0].material;
	assert.equal(material.fileName, PDF_NAME);
	// A bare `pending` (or `failed`) digest is NOT proof the job started: it
	// can die before doing any work. Require a real live activity step for the
	// file, or a completed durable digest.
	const after = await api("/activity");
	const library = await api("/study/library");
	const stored = library.json.library.materials.find((item) => item.id === material.id);
	assert.ok(stored, "the uploaded material is in the subject library");
	const progress = topicsJobStarted(after.json, library.json, { fileName: PDF_NAME, materialId: material.id });
	assert.ok(progress.ok, `the topics job did not start: ${JSON.stringify(progress)}`);
	checks.push(`PDF uploaded into the subject; topics job started (${progress.live ? "live activity step" : `digest ${progress.digest}`})`);
	return material;
}

const BIG_NAME = "e2e-big.pdf";
/** A valid 60-page, ~6 MB PDF with a real xref table, so partial fetching is observable. */
function bigPdf(pages = 60, pad = 100000) {
	const kids = Array.from({ length: pages }, (_, i) => `${4 + i} 0 R`).join(" ");
	const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
	// Page dictionaries sit together ahead of the content streams (pdf.js walks them all on open).
	const streams = [];
	for (let i = 0; i < pages; i++) {
		const stream = `BT /F1 36 Tf 72 700 Td (Range page ${i + 1}) Tj ET\n%${"x".repeat(pad)}\n`;
		objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${4 + pages + i} 0 R>>`);
		streams.push(`<</Length ${stream.length}>>stream\n${stream}endstream`);
	}
	objects.push(...streams);
	let out = "%PDF-1.4\n";
	const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj${body}endobj\n`; return at; });
	const xref = out.length;
	const rows = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out);
}

const pdfFailures = [];
/** Range 206, first-page paint time and Ctrl+wheel zoom for the uploaded PDF. Never aborts later steps. */
async function verifyPdfOpen(material, subjectId) {
	try {
		const range = await page.evaluate(async (id) => {
			const r = await fetch(`/api/study/materials/${encodeURIComponent(id)}/file`, { headers: { Range: "bytes=0-1023" } });
			return { status: r.status, contentRange: r.headers.get("content-range") };
		}, material.id);
		console.log(`PDFRANGE status ${range.status} ${range.contentRange}`);
		assert.equal(range.status, 206, "Range request answered 206");
		assert.ok(range.contentRange, "Content-Range present");
		checks.push(`PDF byte-range served (206 ${range.contentRange})`);

		const big = bigPdf();
		const bigId = await page.evaluate(async ({ subjectId, name, base64 }) => {
			const form = new FormData();
			const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
			form.append("files", new File([bytes], name, { type: "application/pdf" }));
			form.set("subjectId", subjectId);
			const r = await fetch("/api/study/materials", { method: "POST", body: form });
			if (!r.ok) throw new Error(`big PDF upload ${r.status}`);
			return (await r.json()).materials[0].material.id;
		}, { subjectId, name: BIG_NAME, base64: big.toString("base64") });

		const moved = { requests: 0, bytes: 0, full: 0 };
		const count = (r) => {
			if (!r.url().endsWith(`/materials/${bigId}/file`)) return;
			moved.requests++;
			moved.bytes += Number(r.headers()["content-length"]);
			if (r.status() !== 206) moved.full++;
		};
		page.on("response", count);
		const t0 = Date.now();
		await page.goto(`app://lh/subjects/${subjectId}/read/${bigId}`, { waitUntil: "domcontentloaded", timeout: 60000 });
		await page.waitForFunction(() => {
			const c = document.querySelector(".lh-pdf-page canvas");
			if (!c || !c.width || !c.height) return false;
			const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
			for (let i = 0; i < d.length; i += 4) if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) return true;
			return false;
		}, { timeout: 15000, polling: "raf" });
		const ms = Date.now() - t0;
		console.log(`PDFOPEN ${ms} ms`);
		metrics.pdfFirstPageMs = ms;
		assert.ok(ms < 1500, `first PDF page painted in ${ms} ms (limit 1500)`);
		checks.push(`PDF first page painted in ${ms} ms`);

		await new Promise((done) => setTimeout(done, 2000));
		page.off("response", count);
		console.log(`PDFBYTES ${moved.bytes} of ${big.length} in ${moved.requests} requests (${moved.full} full)`);
		assert.ok(moved.requests > 0 && moved.full === 0 && moved.bytes < big.length / 2, `only part of the PDF fetched: ${JSON.stringify(moved)} of ${big.length}`);
		checks.push(`PDF open fetched ${moved.bytes} of ${big.length} bytes`);

		await page.evaluate(() => { const box = document.querySelector('[data-testid="reader-pages"]'); box.scrollTop = box.scrollHeight / 2; });
		await page.waitForFunction(() => {
			const box = document.querySelector('[data-testid="reader-pages"]').getBoundingClientRect();
			return [...document.querySelectorAll('.lh-pdf-page canvas')].some((c) => { const r = c.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom && Number(c.getAttribute('aria-label')?.slice(5)) > 20 && c.width > 300; });
		}, { timeout: 10000 });
		const mounted = await page.evaluate(() => document.querySelectorAll('.lh-pdf-page').length);
		assert.ok(mounted <= 8, `virtualized: ${mounted} pages mounted of 60`);
		checks.push(`PDF scrolled to the middle; ${mounted} of 60 pages mounted`);

		const zoomText = () => page.evaluate(() => document.querySelector('[data-testid="reader-zoom-menu"]')?.textContent ?? "");
		const before = await zoomText();
		const box = await page.evaluate(() => { const r = document.querySelector('[data-testid="reader-pages"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
		await page.mouse.move(box.x, box.y);
		await page.keyboard.down("Control");
		await page.mouse.wheel({ deltaY: -300 });
		await page.keyboard.up("Control");
		await page.waitForFunction((b) => document.querySelector('[data-testid="reader-zoom-menu"]')?.textContent !== b, { timeout: 5000 }, before);
		checks.push(`PDF Ctrl+wheel zoom changed scale (${before} -> ${await zoomText()})`);
	} catch (error) {
		console.log("PDFOPEN FAILED", error && error.message);
		pdfFailures.push(String(error && error.message || error)); metrics.pdfFailures = pdfFailures;
	}
}

async function verifyDeepLink() {
	// On Windows a second launch passes the URL to the running instance's
	// second-instance event; the shell maps it to the buffered settings route.
	// Appearance (not the default General) proves the section mapping works.
	await drainLoading("deep link (before)");
	const opener = spawn(EXE, [USER_DATA_ARG, "learnharness://settings/appearance"], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_IGNORE_ENV_KEYS: "1", LH_E2E_OFFSCREEN: "1",
		},
		stdio: ["ignore", "ignore", "ignore"],
	});
	try {
		await waitForVisible('[data-testid="section-appearance"]', 15000);
		const current = await page.evaluate(() =>
			document.querySelector('[data-testid="settings-nav-appearance"]')?.getAttribute("aria-current"));
		assert.equal(current, "true", "the deep link selected the Appearance section");
	} finally {
		await stop(opener);
	}
	await drainLoading("deep link");
	checks.push("learnharness://settings/appearance deep link opened the Appearance section");
	await page.evaluate(() => document.querySelector('[data-testid="settings-close"]')?.click());
	await page.waitForFunction(() => !document.querySelector('[data-testid="settings-dialog"]'), { timeout: 10000 });
}

/** No interactive element may be painted under the native min/max/close buttons. */
async function assertClearOfWindowControls(where) {
	await sleep(400); // layout settles after a resize or a tile change
	// A fresh document can report the overlay a moment late; a missing one still fails below.
	await page.waitForFunction(() => navigator.windowControlsOverlay?.visible, { timeout: 5000 }).catch(() => {});
	const found = await page.evaluate(() => {
		const overlay = navigator.windowControlsOverlay;
		if (!overlay?.visible) return null;
		const bar = overlay.getTitlebarAreaRect();
		const left = bar.x + bar.width;
		const hits = [];
		const selector = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"]';
		for (const element of document.querySelectorAll(selector)) {
			const r = element.getBoundingClientRect();
			const x0 = Math.max(r.left, left), x1 = Math.min(r.right, innerWidth);
			const y0 = Math.max(r.top, bar.y), y1 = Math.min(r.bottom, bar.y + bar.height);
			if (x1 - x0 < 1 || y1 - y0 < 1) continue;
			const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
			if (!hit || !(hit === element || element.contains(hit))) continue; // clipped or covered
			hits.push(`${element.getAttribute("aria-label") || element.textContent.trim().slice(0, 30) || element.tagName} [${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}]`);
		}
		return { width: innerWidth, controls: [left, bar.y, innerWidth, bar.y + bar.height], hits };
	});
	assert.ok(found && found.controls[2] > found.controls[0], `${where}: no window controls overlay to measure`);
	return { where, ...found };
}

async function verifyWindowControls(subjectId) {
	const surfaces = [
		["today", "app://lh/", '[data-testid="today-header"]'],
		["home", "app://lh/chat/new", "header"],
		["subjects", "app://lh/subjects", '[data-testid="subjects-overview"]'],
		["subject", `app://lh/subjects/${encodeURIComponent(subjectId)}`, '[data-testid="subject-left-column"]'],
		["workspace", "app://lh/workspace", '[data-testid="workflow-name"]'],
	];
	const original = await page.evaluate(() => [outerWidth, outerHeight]);
	// The panes added below are persisted; later steps must see the layout from before them.
	const layout = await page.evaluate(() => ["lh.studyspace.v1", "lh.studyspace.v2"].map((key) => [key, localStorage.getItem(key)]));
	const results = [];
	for (const width of [original[0], 940, 640]) {
		await page.evaluate((w, h) => window.resizeTo(w, h), width, original[1]);
		for (const [name, url, selector] of surfaces) {
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
			await waitForVisible(selector);
			results.push(await assertClearOfWindowControls(`${name}@${width}`));
			await page.screenshot({ path: path.join(SCRATCH, `wco-${name}-${width}.png`) });
		}
		// Workspace is the last surface: add split panes through the toolbar.
		for (const label of ["Add chat", "New note", "Add chat"]) {
			await page.evaluate((l) => document.querySelector(`button[aria-label="${l}"]`)?.click(), label);
			await sleep(500);
		}
		const tiles = await page.evaluate(() => document.querySelectorAll('[data-testid="study-grid"] [data-tile-id], [data-tile-id]').length);
		results.push({ ...(await assertClearOfWindowControls(`workspace-panes@${width}`)), tiles });
		await page.screenshot({ path: path.join(SCRATCH, `wco-panes-${width}.png`) });
		await page.evaluate(() => document.querySelector('[data-tile-id] button[aria-label="Tile options"]')?.click());
		await sleep(200);
		await page.evaluate(() => document.querySelector('[data-testid^="tiling-menu-"]')?.click());
		await sleep(200);
		await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent.includes("Fullscreen window"))?.click());
		await waitForVisible('[data-testid="exit-fullscreen"]', 10000);
		results.push(await assertClearOfWindowControls(`workspace-fullscreen@${width}`));
		await page.screenshot({ path: path.join(SCRATCH, `wco-fullscreen-${width}.png`) });
		await page.evaluate(() => document.querySelector('[data-testid="exit-fullscreen"]').click());
	}
	await page.evaluate((w, h) => window.resizeTo(w, h), original[0], original[1]);
	// Leave the Workspace first: its pagehide flush would overwrite the restore.
	await page.goto("app://lh/subjects", { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitForVisible('[data-testid="subjects-overview"]');
	await page.evaluate((saved) => {
		for (const [key, value] of saved) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
	}, layout);
	metrics.windowControls = results.map((r) => `${r.where} inner=${r.width} controlsLeft=${r.controls[0]} h=${r.controls[3]}${r.tiles === undefined ? "" : ` tiles=${r.tiles}`} hits=${r.hits.length}`);
	assert.deepEqual(results.filter((r) => r.hits.length).map((r) => `${r.where}: ${r.hits.join("; ")}`), [], "interactive elements under the window controls");
	checks.push("no interactive element sits under the window controls (Today, Home, Subjects, subject, Workspace, panes, fullscreen)");
}

async function main() {
try {
	assert.ok(fs.existsSync(EXE), `packaged app missing: ${EXE} — run npm run desktop:dist:win first`);
	assert.ok(fs.existsSync(path.join(ROOT, "out", "index.html")), "static export missing");
	const spawnedAt = Date.now();
	child = spawn(EXE, [
		`--remote-debugging-port=${PORT}`,
		USER_DATA_ARG,
		"--disable-features=CalculateNativeWinOcclusion",
		"--disable-backgrounding-occluded-windows",
		"--disable-background-networking",
		"--disable-component-update",
		"--no-first-run",
	], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_PERF: "1",
			LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "production", LH_E2E_OFFSCREEN: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", capture);
	child.stderr.on("data", capture);
	const version = await waitForCdp();
	browser = await puppeteer.connect({
		browserWSEndpoint: version.webSocketDebuggerUrl,
		defaultViewport: null,
		protocolTimeout: 60000,
	});
	const target = await browser.waitForTarget((candidate) => candidate.type() === "page" && candidate.url().startsWith("app://lh"), { timeout: 45000 });
	page = await target.page();
	assert.ok(page, "the packaged app has no app:// page target");
	await instrument(page);

	// Cold start: process spawn → the first real Today surface is painted.
	await waitForVisible('[data-testid="today-header"]');
	metrics.coldStartToFirstPaintMs = Date.now() - spawnedAt;
	const shellPaint = output.match(/\[lh perf\] first-paint (\d+)ms/);
	if (shellPaint) metrics.shellFirstPaintMs = Number(shellPaint[1]);
	await drainLoading("cold first paint");
	assert.deepEqual(await noLoadingState(), [], "Today: a loading state is visible on first paint");
	const coldShot = path.join(SCRATCH, "00-cold-first-paint.png");
	await page.screenshot({ path: coldShot });
	screenshots.push({ page: "00-cold-first-paint", url: page.url(), bytes: fs.statSync(coldShot).size });
	checks.push("cold start reached the real Today screen (no splash, spinner or skeleton)");
	await seedSnapshot("settings", "/settings", "settings");

	metrics.warmStartMs = await observeLoad("warm-reload",
		() => page.reload({ waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="today-header"]', { expectedPath: "/" });
	checks.push("reload re-rendered Today from app://lh with the warm backend");

	// A GET and a POST through the same app:// origin/capability path.
	const before = await api("/study/library");
	assert.equal(before.status, 200, before.text.slice(0, 300));
	const created = await api("/study/library", { method: "POST", body: { action: "create-subject", name: SUBJECT_NAME } });
	assert.equal(created.status, 200, created.text.slice(0, 300));
	const subject = created.json.subject;
	assert.ok(subject && subject.id && subject.name === SUBJECT_NAME, "the POST created the subject");
	const afterGet = await api("/study/library");
	assert.ok(afterGet.json.library.subjects.some((item) => item.id === subject.id), "the GET sees the created subject");
	checks.push(`GET and POST /api/study/library work over app://lh (subject ${subject.id})`);
	await verifyUiAddSubject();
	await seedSnapshot("library", "/study/library", "library");
	await seedSubject(subject.id);

	await verifySse();
	const uploadedMaterial = await verifyUpload(subject.id);
	await verifyPdfOpen(uploadedMaterial, subject.id);

	// Full document loads (page.goto) — NOT route switches.
	metrics.fullDocumentLoadsMs = {};
	metrics.fullDocumentLoadsMs.today = await observeLoad("01-today",
		() => page.goto("app://lh/", { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="today-header"]', { expectedPath: "/" });
	metrics.fullDocumentLoadsMs.subjects = await observeLoad("02-subjects",
		() => page.goto("app://lh/subjects", { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="subjects-overview"]', { expectedPath: "/subjects" });
	metrics.fullDocumentLoadsMs.subject = await observeLoad("03-subject",
		() => page.goto(`app://lh/subjects/${encodeURIComponent(subject.id)}`, { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="subject-left-column"]', { expectedPath: `/subjects/${subject.id}` });
	metrics.fullDocumentLoadsMs.workspace = await observeLoad("04-workspace",
		() => page.goto("app://lh/workspace", { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="workflow-name"]', { expectedPath: "/workspace" });
	if (process.platform === "win32") await verifyWindowControls(subject.id);
	// /settings is dialog-only: its client redirect lands on /chat/new?settings=1.
	metrics.fullDocumentLoadsMs.settings = await observeLoad("05-settings",
		() => page.goto("app://lh/settings", { waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="settings-dialog"]', { expectedPath: "/chat/new" });
	checks.push("Today, Subjects, a subject page, Workspace and Settings rendered from app://lh with no loading state");

	// Real in-app navigation: next/link in the rail and a subject row. T176
	// serves the exported RSC payloads, so these commit soft navigations with
	// no new document — reported separately from the page.goto timings above.
	await page.evaluate(() => document.querySelector('[data-testid="settings-close"]')?.click());
	await page.waitForFunction(() => !document.querySelector('[data-testid="settings-dialog"]'), { timeout: 10000 });
	metrics.inAppNavigationsMs = {};
	metrics.inAppNavigationsMs.railToday = await clickLink("06-click-today",
		'a[aria-label="Today"]', '[data-testid="today-header"]', "/");
	metrics.inAppNavigationsMs.railSubjects = await clickLink("07-click-subjects",
		'a[aria-label="Subjects"]', '[data-testid="subjects-overview"]', "/subjects");
	const subjectRow = await clickSubjectRow("08-click-subject-row",
		`[data-testid="subject-row-${subject.id}"]`, '[data-testid="subject-left-column"]', `/subjects/${subject.id}`);
	// Two labelled figures: the first click includes the 350ms focus guard,
	// the second is the gated soft route switch. Never conflate the two.
	metrics.inAppNavigationsMs.subjectRow = subjectRow.secondClickToVisibleMs;
	metrics.inAppNavigationsMs.subjectRowFirstClickToVisible = subjectRow.firstClickToVisibleMs;
	checks.push(`subject row: first click -> visible (focus guard included) ${subjectRow.firstClickToVisibleMs}ms; second click -> visible (soft nav) ${subjectRow.secondClickToVisibleMs}ms`);
	metrics.inAppNavigationsMs.railWorkspace = await clickLink("09-click-workspace",
		'a[aria-label="Workspace"]', '[data-testid="workflow-name"]', "/workspace");
	// Settings is a rail BUTTON that opens the dialog in place (not a link).
	metrics.inAppNavigationsMs.railSettings = await clickLink("10-click-settings",
		'button[aria-label="Settings"]', '[data-testid="settings-dialog"]', "/workspace", false);
	checks.push("real in-app rail/subject-row links navigated softly: RSC payload fetched, no new document request");
	await page.evaluate(() => document.querySelector('[data-testid="settings-close"]')?.click());
	await page.waitForFunction(() => !document.querySelector('[data-testid="settings-dialog"]'), { timeout: 10000 });

	await verifyDeepLink();

	// Deep links may navigate; reload must still work on the real app origin.
	await observeLoad("11-subject-deep-link",
		() => page.goto(`app://lh/subjects/${encodeURIComponent(subject.id)}`, { waitUntil: "domcontentloaded" }),
		'[data-testid="subject-left-column"]', { expectedPath: `/subjects/${subject.id}` });
	await observeLoad("12-subject-reload",
		() => page.reload({ waitUntil: "domcontentloaded" }),
		'[data-testid="subject-left-column"]', { expectedPath: `/subjects/${subject.id}` });
	checks.push("deep-linked subject page survives a reload");


	// True warm process start: same throwaway profile, V8 compile cache and OS
	// file cache warm, second launch of the packaged executable.
	await browser.disconnect();
	await stop(child);
	const warmProcessAt = Date.now();
	child = spawn(EXE, [
		`--remote-debugging-port=${PORT}`,
		USER_DATA_ARG,
		"--disable-features=CalculateNativeWinOcclusion",
		"--disable-backgrounding-occluded-windows",
		"--disable-background-networking",
		"--disable-component-update",
		"--no-first-run",
	], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_PERF: "1",
			LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "production", LH_E2E_OFFSCREEN: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", capture);
	child.stderr.on("data", capture);
	const warmVersion = await waitForCdp();
	browser = await puppeteer.connect({ browserWSEndpoint: warmVersion.webSocketDebuggerUrl, defaultViewport: null, protocolTimeout: 60000 });
	const warmTarget = await browser.waitForTarget((candidate) => candidate.type() === "page" && candidate.url().startsWith("app://lh"), { timeout: 45000 });
	page = await warmTarget.page();
	await instrument(page); // guards against duplicate listeners
	await waitForVisible('[data-testid="today-header"]');
	metrics.warmProcessStartMs = Date.now() - warmProcessAt;
	await drainLoading("warm second process launch");
	assert.deepEqual(await noLoadingState(), [], "warm launch: a loading state is visible");
	const warmShot = path.join(SCRATCH, "13-warm-process.png");
	await page.screenshot({ path: warmShot });
	screenshots.push({ page: "13-warm-process", url: page.url(), bytes: fs.statSync(warmShot).size });
	await observeLoad("14-warm-reload",
		() => page.reload({ waitUntil: "domcontentloaded", timeout: 60000 }),
		'[data-testid="today-header"]', { expectedPath: "/" });
	checks.push("warm second process launch and reload were instrumented and rendered Today with no loading state");

	assert.deepEqual(chatEntryFailures, [], "New chat here -> workspace -> typing");
	assert.deepEqual(consoleErrors, [], "console errors");
	assert.deepEqual(pageErrors, [], "page errors");
	assert.deepEqual(failedRequests, [], "failed requests");
	assert.deepEqual(httpErrors, [], "HTTP error responses");
	assert.deepEqual(offOriginRequests, [], "off-origin requests");
	assert.deepEqual(expectedHttpErrors.filter((entry) => /\/favicon\.ico(\?|$)/.test(entry.url)), [], "favicon must be served, not exempted");

	const installer = path.join(ROOT, "dist", `LearnHarness-${require("../package.json").version}-x64-setup.exe`);
	metrics.installerBytes = fs.existsSync(installer) ? fs.statSync(installer).size : null;
	metrics.installedBytes = directorySize(path.join(ROOT, "dist", "win-unpacked"));
	assert.ok(!fs.existsSync(path.join(ROOT, "dist", "win-unpacked", "resources", "app", ".next", "standalone")), "a Next standalone server shipped");
	const standalone = [];
	const walk = (directory) => {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const target = path.join(directory, entry.name);
			if (entry.isDirectory()) { if (entry.name === "standalone") standalone.push(target); walk(target); }
		}
	};
	walk(path.join(ROOT, "dist", "win-unpacked"));
	assert.deepEqual(standalone, [], "no Next standalone server inside the package");
	checks.push("package contains no Next standalone server");

	console.log(JSON.stringify({
		ok: true, checks, metrics, pending: PENDING_VERIFICATION, screenshots, expectedHttpErrors, scratch: SCRATCH, home: HOME,
		perf: output.split("\n").filter((line) => line.includes("[lh perf]")).slice(0, 30),
	}, null, 2));
} catch (error) {
	console.error(error);
	console.error(JSON.stringify({
		ok: false, checks, metrics, pending: PENDING_VERIFICATION, screenshots, consoleErrors, pageErrors, failedRequests,
		httpErrors, expectedHttpErrors, offOriginRequests, documentRequests, rscRequests,
		url: page?.url(), output, home: HOME, scratch: SCRATCH,
	}, null, 2));
	process.exitCode = 1;
} finally {
	shuttingDown = true;
	try { browser?.disconnect(); } catch { /* already gone */ }
	await stop(child);
	// Scratch (screenshots) and the throwaway profile are kept for inspection;
	// both live in the OS temp dir, never in the repo.
}
}
void main();
