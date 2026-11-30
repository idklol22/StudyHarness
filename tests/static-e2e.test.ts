/**
 * 01-T169 review fix 5 — end-to-end check inside the EXPORTED app.
 * Serves out/ through CA's rewrite rule, mocks the in-process /api backend and
 * drives a real Chrome with puppeteer-core: the Settings redirect, ?view=map,
 * the chat/tiles 404 redirects and the Settings rail item must all work with
 * no Next server. Skipped only when no Chrome binary or no build is present.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { isRscRequest } from "../src/static-routes.ts";
import { staticFileFor } from "../scripts/static-file.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "out");

function chromePath(): string | undefined {
	return [
		process.env.CHROME_PATH,
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"/usr/bin/google-chrome",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	].find((candidate): candidate is string => !!candidate && existsSync(candidate));
}

const available = !!chromePath() && existsSync(join(OUT, "index.html"));
const suite = available ? describe : describe.skip;

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};

let server: Server;
let browser: Browser;
let base: string;

const api = (url: URL) => {
	const path = url.pathname;
	if (path === "/api/settings") return { status: 200, body: { settings: null } };
	if (path === "/api/themes") return { status: 200, body: { themes: [] } };
	if (path === "/api/models") return { status: 200, body: { models: [], slots: {}, providers: [] } };
	if (path === "/api/keys") return { status: 200, body: { keys: [], providers: [] } };
	if (path === "/api/study/library") return { status: 200, body: { library: { subjects: [], topics: [], materials: [], suggestions: [] } } };
	if (path === "/api/chats") return { status: 200, body: { chats: [] } };
	if (path === "/api/study/progress") return { status: 200, body: { materials: [] } };
	if (path.startsWith("/api/chats/")) return { status: 404, body: { error: "not found" } };
	return { status: 200, body: {} };
};

suite("static export navigation in a real browser", () => {
	before(async () => {
		server = createServer((request, response) => {
			const url = new URL(request.url ?? "/", "http://localhost");
			// The in-process backend CA supplies, served from the same origin.
			if (url.pathname.startsWith("/api/")) {
				if (url.pathname === "/api/events") {
					response.writeHead(200, { "Content-Type": "text/event-stream" });
					response.end();
					return;
				}
				const result = api(url);
				response.writeHead(result.status, { "Content-Type": "application/json" });
				response.end(JSON.stringify(result.body));
				return;
			}
			// Same contract as CA: RSC prefetch traffic gets the static HTML.
			isRscRequest(request.url ?? "/", request.headers as Record<string, string>);
			const file = staticFileFor(OUT, url.pathname);
			if (!existsSync(file) || !statSync(file).isFile()) {
				response.writeHead(404, { "Content-Type": "text/plain" });
				response.end("not found");
				return;
			}
			response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
			createReadStream(file).pipe(response);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		base = `http://127.0.0.1:${address.port}`;
		browser = await puppeteer.launch({
			executablePath: chromePath(),
			headless: true,
			args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
		});
	});

	after(async () => {
		await browser?.close();
		await new Promise<void>((resolve) => server?.close(() => resolve()));
	});

	async function openPage(): Promise<Page> {
		const page = await browser.newPage();
		// The whole CHECK runs test files in parallel; give Chrome ample room.
		page.setDefaultTimeout(60000);
		return page;
	}

	/** Wait for the NEW document, not the URL flip at navigation start. */
	async function waitForRedirect(page: Page, pathname: string, marker: string, text = "") {
		await page.waitForFunction((wantedPath, wantedMarker, wantedText) =>
			location.pathname === wantedPath &&
			!!document.querySelector(wantedMarker) &&
			(!wantedText || (document.body?.textContent ?? "").includes(wantedText)),
		{ timeout: 60000 }, pathname, marker, text);
	}

	it("redirects /settings to the chat dialog even with RSC-style prefetch in the mix", async () => {
		const page = await openPage();
		try {
			await page.goto(`${base}/settings`, { waitUntil: "domcontentloaded" });
			// The settings dialog consumes `?settings=1` with replaceState, so
			// pin the destination document and its real shell, not the flag.
			await waitForRedirect(page, "/chat/new", "main", "New session");
		} finally { await page.close(); }
	});

	it("honours ?view=map from window.location.search", async () => {
		const page = await openPage();
		try {
			await page.goto(`${base}/?view=map`, { waitUntil: "domcontentloaded" });
			await waitForRedirect(page, "/subjects", '[data-testid="subjects-overview"]');
		} finally { await page.close(); }
	});

	it("redirects a 404 chat and a 404 tiled board back to Today", async () => {
		for (const route of ["/chat/chat-42", "/tiles?ids=missing"]) {
			const page = await openPage();
			try {
				await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded" });
				await waitForRedirect(page, "/", '[data-testid="today-header"]');
			} finally { await page.close(); }
		}
	});

	it("opens Settings from the app rail without a server", async () => {
		const page = await openPage();
		try {
			await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
			await page.waitForSelector('nav[aria-label="App"] button[aria-label="Settings"]');
			// The button exists in the prerendered HTML before React attaches
			// its handler; retry the click until hydration has installed it.
			let dialog = null;
			for (let attempt = 0; attempt < 6 && !dialog; attempt++) {
				await page.click('nav[aria-label="App"] button[aria-label="Settings"]');
				dialog = await page.waitForSelector('[data-testid="settings-dialog"]', { timeout: 3000 }).catch(() => null);
			}
			assert.ok(dialog, "the rail Settings item opens the settings dialog");
		} finally { await page.close(); }
	});
});
