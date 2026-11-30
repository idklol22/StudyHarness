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
 * header, and a screenshot of every route is written to the scratch directory
 * (never into the repo). All console errors, page errors, failed requests and
 * off-origin requests fail the run.
 */

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const ROOT = path.resolve(__dirname, "..");
const EXE = process.env.LH_E2E_EXE || path.join(ROOT, "dist", "win-unpacked", "LearnHarness.exe");
const PORT = Number(process.env.LH_E2E_PORT || 9333);
const DEBUG_URL = `http://127.0.0.1:${PORT}`;
const SCRATCH = process.env.LH_E2E_SCRATCH || path.join(os.tmpdir(), "lh-e2e-serverless-scratch");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e2e-serverless-"));
const APP_DATA = path.join(HOME, "AppData", "Roaming");
const DATA_DIR = path.join(HOME, "data");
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
const routeSwitches = {};
let child = null;
let browser = null;
let page = null;
let shuttingDown = false;
let output = "";

const capture = (chunk) => { output = (output + String(chunk)).slice(-40000); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function instrument(target) {
	target.setDefaultTimeout(45000);
	target.on("console", (message) => {
		if (shuttingDown || message.type() !== "error") return;
		// Two intentionally-absent capabilities are expected in a keyless
		// throwaway profile; the repo's other browser smokes exempt the same
		// pair (scripts/smoke-plugin-browser.mjs).
		const at = message.location()?.url ?? "";
		if (/\/api\/stt\/token(\?|$)/.test(at) || /\/favicon\.ico(\?|$)/.test(at)) return;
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
		if ((/\/api\/stt\/token(\?|$)/.test(url) && response.status() === 503) || (/\/favicon\.ico(\?|$)/.test(url) && response.status() === 404)) {
			expectedHttpErrors.push({ url, status: response.status() });
			return;
		}
		httpErrors.push({ url, status: response.status() });
	});
	target.on("request", (request) => {
		if (shuttingDown) return;
		const url = request.url();
		if (/^(app:|data:|about:|devtools:|blob:)/i.test(url) || new URL(url).protocol === "file:") return;
		offOriginRequests.push(url);
	});
}

/** Visible loading states are forbidden on every screen (owner rule). */
async function noLoadingState() {
	return page.evaluate(() => {
		const visible = (element) => {
			const style = getComputedStyle(element);
			if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
			const rect = element.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0;
		};
		const found = [];
		for (const element of document.querySelectorAll('[data-testid*="loading" i], [data-testid*="skeleton" i], [data-testid="braille-spinner"], .animate-pulse')) {
			if (visible(element)) found.push(element.getAttribute("data-testid") || element.className);
		}
		for (const element of document.querySelectorAll('[role="status"]')) {
			if (!visible(element)) continue;
			const text = (element.textContent || "").trim();
			if (/^(loading|loading\b|.*(loading|skeleton)\.\.\.?$)/i.test(text) || /^loading\b/i.test(text)) found.push(`status: ${text}`);
		}
		return found;
	});
}

async function paint(route, name, selector) {
	const started = Date.now();
	await page.goto(`app://lh${route}`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForSelector(selector, { visible: true, timeout: 60000 });
	const ms = Date.now() - started;
	routeSwitches[name] = ms;
	const loading = await noLoadingState();
	assert.deepEqual(loading, [], `${name}: a loading state is visible`);
	const screenshot = path.join(SCRATCH, `${name}.png`);
	await page.screenshot({ path: screenshot });
	screenshots.push({ page: name, url: page.url(), bytes: fs.statSync(screenshot).size });
	return ms;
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
	// The upload starts the topics/understanding job immediately. Live study
	// work is in the activity feed; the material's digest status is durable.
	const after = await api("/activity");
	const library = await api("/study/library");
	const stored = library.json.library.materials.find((item) => item.id === material.id);
	assert.ok(stored, "the uploaded material is in the subject library");
	const live = after.json.studyWork.some((work) => work.title.includes(PDF_NAME));
	const digestStarted = live || ["pending", "done", "failed"].includes(stored.digestStatus ?? stored.digest?.status);
	assert.ok(digestStarted, `the topics job did not start: ${JSON.stringify({ live: after.json.studyWork, stored })}`);
	checks.push(`PDF uploaded into the subject; topics job started (${live ? "live study work" : `digest ${stored.digestStatus ?? stored.digest?.status}`})`);
	return material;
}

async function verifyDeepLink() {
	// On Windows a second launch passes the URL to the running instance's
	// second-instance event; the shell maps it to the buffered settings route.
	const opener = spawn(EXE, ["learnharness://settings/general"], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_IGNORE_ENV_KEYS: "1",
		},
		stdio: ["ignore", "ignore", "ignore"],
	});
	try {
		await page.waitForSelector('[data-testid="settings-dialog"]', { visible: true, timeout: 15000 });
	} finally {
		await stop(opener);
	}
	checks.push("learnharness://settings/general deep link opened Settings in the packaged app");
	await page.evaluate(() => document.querySelector('[data-testid="settings-close"]')?.click());
	await page.waitForFunction(() => !document.querySelector('[data-testid="settings-dialog"]'), { timeout: 10000 });
}

async function main() {
try {
	assert.ok(fs.existsSync(EXE), `packaged app missing: ${EXE} — run npm run desktop:dist:win first`);
	assert.ok(fs.existsSync(path.join(ROOT, "out", "index.html")), "static export missing");
	const spawnedAt = Date.now();
	child = spawn(EXE, [
		`--remote-debugging-port=${PORT}`,
		"--disable-background-networking",
		"--disable-component-update",
		"--no-first-run",
	], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_PERF: "1",
			LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "production",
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
	instrument(page);

	// Cold start: process spawn → the first real Today surface is painted.
	await page.waitForSelector('[data-testid="today-header"]', { visible: true, timeout: 60000 });
	metrics.coldStartToFirstPaintMs = Date.now() - spawnedAt;
	const shellPaint = output.match(/\[lh perf\] first-paint (\d+)ms/);
	if (shellPaint) metrics.shellFirstPaintMs = Number(shellPaint[1]);
	assert.deepEqual(await noLoadingState(), [], "Today: a loading state is visible on first paint");
	await page.screenshot({ path: path.join(SCRATCH, "00-cold-first-paint.png") });
	screenshots.push({ page: "00-cold-first-paint", url: page.url(), bytes: fs.statSync(path.join(SCRATCH, "00-cold-first-paint.png")).size });
	checks.push("cold start reached the real Today screen (no splash, spinner or skeleton)");

	const warmAt = Date.now();
	await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForSelector('[data-testid="today-header"]', { visible: true, timeout: 60000 });
	metrics.warmStartMs = Date.now() - warmAt;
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

	await verifySse();
	await verifyUpload(subject.id);

	await paint("/", "01-today", '[data-testid="today-header"]');
	await paint("/subjects", "02-subjects", '[data-testid="subjects-overview"]');
	await paint(`/subjects/${encodeURIComponent(subject.id)}`, "03-subject", '[data-testid="subject-left-column"]');
	await paint("/workspace", "04-workspace", '[data-testid="workflow-name"]');
	await paint("/settings", "05-settings", '[data-testid="settings-dialog"]');
	checks.push("Today, Subjects, a subject page, Workspace and Settings rendered from app://lh with no loading state");
	metrics.routeSwitchesMs = routeSwitches;
	await page.evaluate(() => document.querySelector('[data-testid="settings-close"]')?.click());

	await verifyDeepLink();

	// Deep links may navigate; reload must still work on the real app origin.
	await page.goto(`app://lh/subjects/${encodeURIComponent(subject.id)}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('[data-testid="subject-left-column"]', { visible: true });
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForSelector('[data-testid="subject-left-column"]', { visible: true });
	checks.push("deep-linked subject page survives a reload");

	// True warm process start: same throwaway profile, V8 compile cache and OS
	// file cache warm, second launch of the packaged executable.
	await browser.disconnect();
	await stop(child);
	const warmProcessAt = Date.now();
	child = spawn(EXE, [
		`--remote-debugging-port=${PORT}`,
		"--disable-background-networking",
		"--disable-component-update",
		"--no-first-run",
	], {
		cwd: ROOT,
		env: {
			...process.env, HOME, USERPROFILE: HOME, APPDATA: APP_DATA,
			TEMP: HOME, TMP: HOME, LH_DATA_DIR: DATA_DIR, LH_PERF: "1",
			LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "production",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", capture);
	child.stderr.on("data", capture);
	const warmVersion = await waitForCdp();
	browser = await puppeteer.connect({ browserWSEndpoint: warmVersion.webSocketDebuggerUrl, defaultViewport: null, protocolTimeout: 60000 });
	const warmTarget = await browser.waitForTarget((candidate) => candidate.type() === "page" && candidate.url().startsWith("app://lh"), { timeout: 45000 });
	page = await warmTarget.page();
	await page.waitForSelector('[data-testid="today-header"]', { visible: true, timeout: 60000 });
	metrics.warmProcessStartMs = Date.now() - warmProcessAt;
	checks.push("warm second process launch reached Today from the same profile");

	assert.deepEqual(consoleErrors, [], "console errors");
	assert.deepEqual(pageErrors, [], "page errors");
	assert.deepEqual(failedRequests, [], "failed requests");
	assert.deepEqual(httpErrors, [], "HTTP error responses");
	assert.deepEqual(offOriginRequests, [], "off-origin requests");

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

	console.log(JSON.stringify({ ok: true, checks, metrics, screenshots, expectedHttpErrors, scratch: SCRATCH, home: HOME, perf: output.split("\n").filter((line) => line.includes("[lh perf]")).slice(0, 30) }, null, 2));
} catch (error) {
	console.error(error);
	console.error(JSON.stringify({ ok: false, checks, metrics, screenshots, consoleErrors, pageErrors, failedRequests, httpErrors, expectedHttpErrors, offOriginRequests, url: page?.url(), output, home: HOME, scratch: SCRATCH }, null, 2));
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
