/**
 * LearnHarness — the Electron shell (T168, serverless desktop).
 *
 * What this process is and is not:
 *   IS:  a thin launcher + security guard around the `app://lh/` protocol,
 *        CB's prerendered renderer (out/) and the in-process backend — a
 *        bundled Request→Response dispatcher running in an Electron
 *        utility process. No standalone server, no port, no readiness poll.
 *   NOT: a host for any app logic. Teacher turns, extraction, the graph and
 *        every /api route run in the backend bundle, unchanged.
 *
 * Pattern:
 *   - `app` is a privileged, secure, standard scheme registered BEFORE ready;
 *     `protocol.handle("app", …)` forwards /api/* over a MessagePort and
 *     serves every other path as a file from the static export;
 *   - both payloads ship UNPACKED via extraResources (native .node/dylib
 *     can't dlopen from an asar, and the utility process needs a real cwd);
 *   - all mutable state under userData (never inside the .app bundle —
 *     translocated apps are read-only);
 *   - the per-launch capability secret is injected ONLY by main's
 *     onBeforeSendHeaders hook (desktop-api.cjs) for the owned main frame's
 *     API requests; Chromium's `Origin: null` for the opaque app:// origin
 *     is compared by scheme+host, never by URL.origin (see app-origin.cjs);
 *   - BYOK auth.json (flat {VAR: value}, 0600) is read/written by the
 *     backend via LH_AUTH_FILE, so settings-page key changes need no restart.
 */

const { app, BrowserWindow, Menu, ipcMain, nativeTheme, session, shell, dialog, desktopCapturer, screen, powerMonitor } = require("electron");
const { pickAttachmentPath } = require("./attachment-picker.cjs");
const { createChatGPT, fileStore } = require("./chatgpt.cjs");
const { attachChatGPTChild, trustedSender, chatGPTControl } = require("./chatgpt-ipc.cjs");
const { createSubscriptions, loadSubscriptionSDK } = require("./subscriptions.cjs");
const { attachSubscriptionChild, subscriptionControl } = require("./subscription-ipc.cjs");
const { desktopAPIHeaders, HEADER } = require("./desktop-api.cjs");
const { openWebSubscriptionBrowser } = require("./web-subscription-browser.cjs");
const { randomBytes } = require("node:crypto");
const { URL: URLParser } = require("node:url");
const fs = require("node:fs");
const net = require("node:net");
// Retained from the startup-polish lane: the bounded readiness probe is still
// a self-contained utility (the packaged shell no longer spawns a server).
const http = require("node:http");
// One scheme+host origin matcher for every trust boundary in the shell.
const { APP_ORIGIN, isSameOrigin, isAppOrigin } = require("./app-origin.cjs");
const path = require("node:path");
// T168: the packaged app has no server process. The in-process backend lives
// in new files; main only registers the scheme (before ready) and installs it.
const { registerAppScheme, installAppProtocol, stop: stopBackend } = require("./backend/app-protocol.cjs");
const { install: installDeepLinks, parseDeepLink, urlsFromArgv } = require("./deep-link.cjs");
registerAppScheme();

/** Startup timeline (scripts/perf-desktop-startup.mjs). Marks are deduped so a
 *  reload/reopen cannot rewrite an earlier milestone. Nothing is logged unless
 *  LH_PERF is set — ordinary launches pay one Date.now() per milestone. */
const PERF_ORIGIN = Date.now();
const perfMarks = [];
const perfSeen = new Set();
function perfMark(name) {
	if (perfSeen.has(name)) return;
	perfSeen.add(name);
	const at = Date.now();
	perfMarks.push({ name, at, ms: at - PERF_ORIGIN });
	if (process.env.LH_PERF) {
		try { console.log(`[lh perf] ${name} ${at - PERF_ORIGIN}ms`); } catch { /* stdout gone */ }
	}
}
perfMark("process-start");

// Mirrors SIDEBAR_AUTOCLOSE in components/sidebar.tsx — keep in sync (the
// renderer owns the number; this is the IPC widen target).
const SIDEBAR_AUTOCLOSE = 928;

const PRODUCT_NAME = "LearnHarness";

// APP NAME → userData (owner, 2026-10-10): the Application Support dir is
// exactly "LearnHarness" in dev AND packaged. Packaged Electron would
// otherwise derive it from package.json "name" (now lowercase
// "learnharness"), and productName metadata alone doesn't reach app.name.
// Must run before the LH_DEV_URL suffix below — dev becomes
// "LearnHarness-dev".
app.setName(PRODUCT_NAME);
const AUTH_FILE = () => path.join(app.getPath("userData"), "auth.json");
const DATA_DIR = () => path.join(app.getPath("userData"), "data");

// Resolve the saved palette before window creation; renderer reports keep
// it current after live saves. This helper needs no compiled server bundle.
const { normalizeAppearance, themeSourceFor, serverDataDir, readAppearance, chromeColors } = require("./appearance-chrome.cjs");
let appearance = normalizeAppearance(null);

function applyChrome(win) {
	if (win.isDestroyed()) return;
	const colors = chromeColors(appearance);
	win.setBackgroundColor(colors.color);
	if (process.platform !== "darwin") win.setTitleBarOverlay(colors);
}

/** The in-process backend and CB's static export (both extraResources).
 *  In dev LH_DEV_URL short-circuits everything: no bundle, no packaging —
 *  the window points at the running `next dev` server (full HMR). */
const backendDir = () => path.join(process.resourcesPath, "backend");
const staticDir = () => path.join(process.resourcesPath, "out");
/** The application origin as a matcher input: `app://lh` packaged, or the
 *  dev server's origin. See app-origin.cjs — `URL.origin` is "null" for app://. */
let appUrlOrigin = null;

// ─── Single instance: two instances would fight over the data dir ─────────
// ─── Browser-service helper (Wave E stage 3, owner 2026-10-10) ────────
// The render engines for agent jobs: PDFs and SVGs rasterize natively
// (pdfjs+Skia, resvg — no browser); DEMOS execute JS and need one. The
// app's own Chromium serves that via this helper — the server spawns
//   <this binary> --browser-service
// and connects over CDP (system Chrome stays the fallback). Handshake:
// the helper prints "BROWSER_SERVICE_CDP <port>" on stdout once the CDP
// endpoint listens. Lifetime: parent IPC disconnect/death = quit.
// MUST run before the single-instance lock — a helper is a second
// instance of this very binary, and before the LH_DEV_URL redirect — the
// helper owns no user data at all.
if (process.argv.includes("--browser-service")) {
	const { waitForBrowserService } = require("./browser-service-readiness.cjs");
	// Own the helper's entire startup lifetime, including the readiness wait.
	const lifetime = new AbortController();
	const parentClosed = () => {
		lifetime.abort(new Error("browser-service parent IPC disconnected"));
		app.quit();
	};
	(async () => {
		try {
			// Full Windows Electron replaces stdin with synthetic EOF. Use the
			// real Node IPC channel, and refuse to start an unowned helper.
			if (!process.channel || !process.connected) throw new Error("browser-service requires connected parent IPC");
			process.once("disconnect", parentClosed);
			app.dock?.hide();
			const port = await freePort();
			// Must land before app-ready for Chromium to pick it up.
			app.commandLine.appendSwitch("remote-debugging-port", String(port));
			await app.whenReady();
			// A hidden window keeps the app lifecycle ordinary on every
			// platform (no window-all-closed handler is installed here).
			const win = new BrowserWindow({ show: false });
			await win.loadURL("about:blank");
			// Window load is not a DevTools HTTP readiness barrier. Confirm the
			// endpoint before both production and smoke clients see the handshake.
			await waitForBrowserService(port, { signal: lifetime.signal });
			if (!lifetime.signal.aborted) console.log(`BROWSER_SERVICE_CDP ${port}`);
		} catch (err) {
			if (lifetime.signal.aborted) return; // Parent disconnect is normal.
			console.error("browser-service failed:", err);
			app.exit(1);
		}
	})();
} else {
	// Dev shell (LH_DEV_URL) runs BESIDE the packaged app, not instead of it:
	// its own userData so (a) the single-instance lock — checked below — doesn't
	// silently kill it, and (b) it never reads/writes the real app's
	// localStorage, auth.json, or logs. Must run before the lock check.
	if (process.env.LH_DEV_URL) {
		app.setPath("userData", `${app.getPath("userData")}-dev`);
	}

	// The whole normal boot — lock included — lives in this else: a helper is
	// a SECOND instance of this very binary on purpose (the running app owns
	// the lock), so it must never reach this check.
	if (!app.requestSingleInstanceLock()) {
		app.quit();
	} else {
		app.on("second-instance", (_event, argv) => {
			// macOS may be resident with zero windows; focusOrReopenWindow
			// always leaves a usable window for the second launch. On Windows
			// argv carries the learnharness:// URL of the OS "open" action.
			focusOrReopenWindow();
			for (const url of urlsFromArgv(argv)) handleDeepLink(url);
		});
		main();
	}
}

let serverProcess = null;
let backendHandle = null;
const backendAvailable = () => !!backendHandle;
let chatgpt = null;
let chatgptChild = null;
let subscriptions = null;
let subscriptionChild = null;
// Per-launch request capability, never OAuth tokens and never renderer state.
let desktopAPISecret = null;
let reopenWindow = null;
// T24: the current power truth. "power" is the safe default when Electron's
// powerMonitor is absent (tests, browser-only dev) — behaviour is unchanged.
let powerState = "power";
/** Resolved once in main() from the same seam appearance uses; shared with
 *  the server via LH_DATA_DIR/config.PATHS.data, so no HTTP route is needed. */
let runtimeDataDir = null;
const trustedAppWindows = new Set();

/** learnharness:// links arrive before React subscribes (OS launch, second
 *  instance, macOS open-url). Preload buffers lh:open-settings, so sending once
 *  the real document has finished loading is safe; a missing window queues the
 *  section for the first usable one. */
const pendingDeepLinks = [];
/** Deliver ALL buffered sections to a usable window. One delivery path means a
 *  link queued before boot, during a teardown race, or on macOS while the app
 *  was resident with no windows is not stranded after the one-time boot flush.
 *  On a still-loading document the whole batch is sent at did-finish-load, so
 *  preload's own buffer still receives it. */
function flushPendingDeepLinks({ defer = true } = {}) {
	if (pendingDeepLinks.length === 0) return null;
	let win;
	try { win = focusOrReopenWindow(); }
	catch { win = null; }
	if (!win) return null;
	const send = () => {
		for (const section of pendingDeepLinks.splice(0)) {
			try { win.webContents.send("lh:open-settings", section); }
			catch { pendingDeepLinks.push(section); }
		}
	};
	if (defer && typeof win.webContents.isLoadingMainFrame === "function" && win.webContents.isLoadingMainFrame()) {
		win.webContents.once("did-finish-load", send);
	} else {
		send();
	}
	return win;
}
function openSettingsSection(section) {
	pendingDeepLinks.push(section);
	return flushPendingDeepLinks();
}
function handleDeepLink(url) {
	const link = parseDeepLink(url);
	if (link) openSettingsSection(link.section);
	return link;
}

/** macOS delivers a cold-launch learnharness:// URL as `open-url` BEFORE
 *  `app.whenReady()` — Electron's own docs require the listener to be attached
 *  that early ("if you register in response to ready you'll miss URLs that
 *  trigger the launch"). Windows/Linux links arrive in argv/second-instance,
 *  which main() replays below. Register here, not in main(), so a first launch
 *  from a browser link is buffered in pendingDeepLinks instead of lost. */
installDeepLinks({
	app,
	register: app.isPackaged === true,
	onDeepLink: (link) => openSettingsSection(link.section),
	log,
});

/** Non-critical boot work waits for the FIRST PAINT barrier — the real app
 *  window's ready-to-show, never a timer or a stand-in page. Tests stub that
 *  event to prove nothing runs early. */
let resolveFirstPaint;
const firstPaint = new Promise((resolve) => { resolveFirstPaint = resolve; });
function afterFirstPaint(task) {
	firstPaint.then(() => {
		// A macrotask, not a microtask: even loading electron-updater's module
		// graph must not sit between the app's first paint and its first load.
		const later = typeof setTimeout === "function" ? setTimeout : (fn) => queueMicrotask(fn);
		later(() => { Promise.resolve().then(() => task()); });
	}, () => {});
}
function markFirstPaint() {
	perfMark("first-paint");
	try { resolveFirstPaint(); } catch { /* already resolved */ }
}

/** The renderer reports hydration with "lh:interactive" (sent by preload from
 *  a DOM event). That is the real first-interactive-route milestone — not an
 *  alias of did-finish-load, which only means the document finished loading. */
function markInteractive() {
	perfMark("first-interactive-route");
}

/** Chromium's battery-friendly background throttling stays at its default
 *  except while a lesson/chat response is actually streaming. The live turn
 *  stream is GET /api/chats/:id/stream (post-submit AND reattach), with
 *  /api/lessons/:id/stream reserved for the same shape. /api/chat/… and
 *  /api/events/… are the older SSE paths. */
const activeStreams = new Set();
const STREAM_PATH = /^\/api\/(?:chats\/[^/]+\/stream|lessons\/[^/]+\/stream|chat(?:\/|$)|events(?:\/|$))/;
function isStreamRequest(details) {
	try { return STREAM_PATH.test(new URL(details.url).pathname); } catch { return false; }
}
function streamKey(details) {
	return `${details.webContentsId}:${details.method ?? "GET"}:${details.url}`;
}

// A GUI shell must never die to a stray exception (EPIPE dialogs, a race
// in an event handler): the window + child server are the product, and
// anything main-side is recoverable by logging it. Log-and-continue.
process.on("uncaughtException", (err) => {
	try {
		log(`uncaught: ${err?.stack ?? err}`);
	} catch {
		/* nothing left to write to */
	}
});

/** A free TCP port (listen(0) → the kernel assigns one). The close→spawn
 *  race is theoretical; localhost ports are rarely contended, and a failed
 *  spawn surfaces in the health check with the child's stderr in the log. */
function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

/** BYOK keys: auth.json in userData, flat {VAR: value} map, 0600 —
 *  SERVER-MANAGED since the auth-keys wave (2026-09-19). This shell no
 *  longer reads or injects it: the child gets LH_AUTH_FILE below and does
 *  its own read/reflect/write, so a key saved in the settings page takes
 *  effect on the next model call — no restart. Real environment variables
 *  still win over the file inside the child (its documented rule). */

function log(line) {
	const stamp = new Date().toISOString();
	// The stdout write is guarded (EPIPE hardening, 2026-10-10): a packaged
	// app launched with a consumer-owned pipe (a launcher that exits, a
	// piped run) must not die on its next log line when the pipe breaks.
	// The file below stays the durable channel.
	try {
		console.log(`[lh ${stamp}] ${line}`);
	} catch {
		/* stdout gone — userData/logs/main.log still carries it */
	}
	// Belt and braces: also append to userData/logs so a misbehaving child
	// can be diagnosed after the window is gone. Best effort only, and NEVER
	// synchronous: server stdout/stderr lines land here on the main hot path,
	// where appendFileSync would stall the UI loop. The sync path remains only
	// as a fallback for fixtures/runtimes without fs.promises.
	try {
		const dir = path.join(app.getPath("userData"), "logs");
		const file = path.join(dir, "main.log");
		const text = `[${stamp}] ${line}\n`;
		const write = () => {
			if (typeof fs.promises?.appendFile === "function") void fs.promises.appendFile(file, text).catch(() => {});
			else fs.appendFileSync(file, text);
		};
		if (typeof fs.promises?.mkdir === "function") void fs.promises.mkdir(dir, { recursive: true }).then(write, () => {});
		else { fs.mkdirSync(dir, { recursive: true }); write(); }
	} catch {
		/* best effort */
	}
}

/** T24: best-effort signal for the server's daily scheduler. The dir is the
 *  already-resolved runtime data dir (recursion-safe mkdir), never the .app
 *  bundle. A failed write is a log line, never a boot-breaking exception. */
function writePowerState(state) {
	if (!runtimeDataDir) return;
	try {
		fs.mkdirSync(runtimeDataDir, { recursive: true });
		fs.writeFileSync(
			path.join(runtimeDataDir, "power-state.json"),
			`${JSON.stringify({ state, at: new Date().toISOString() }, null, "\t")}\n`,
			"utf8",
		);
	} catch (error) {
		log(`power state file write failed: ${error?.message ?? error}`);
	}
}

/** Throttling stays at Chromium's battery-friendly DEFAULT except while a
 *  lesson/chat response is streaming. The old "off whenever on mains power"
 *  rule cost idle battery; a stream is the only reason to keep an unfocused
 *  renderer at full rate. */
function applyBackgroundThrottling(win) {
	try { win.webContents.setBackgroundThrottling(activeStreams.size === 0); }
	catch { /* destroyed window or older Electron */ }
}
function updateStreamThrottling() {
	for (const win of BrowserWindow.getAllWindows()) applyBackgroundThrottling(win);
}
function trackStream(details, active) {
	if (!isStreamRequest(details)) return;
	const key = streamKey(details);
	if (active) activeStreams.add(key);
	else activeStreams.delete(key);
	updateStreamThrottling();
}

/** Installed once at boot, NOT per window: macOS reopen would otherwise
 *  stack another permanent set of global webRequest listeners on every
 *  activate. The three listeners share the deny-by-default session used by
 *  the desktop-API header gate; fixtures/older Electron are a safe no-op. */
function installStreamDetection() {
	const webRequest = session.defaultSession.webRequest;
	if (typeof webRequest?.onBeforeRequest === "function") {
		webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
			trackStream(details, true);
			callback({ cancel: false });
		});
	}
	if (typeof webRequest?.onCompleted === "function") {
		webRequest.onCompleted({ urls: ["<all_urls>"] }, (details) => trackStream(details, false));
	}
	if (typeof webRequest?.onErrorOccurred === "function") {
		webRequest.onErrorOccurred({ urls: ["<all_urls>"] }, (details) => trackStream(details, false));
	}
}

/** Update the snapshot, push to every window (a closing one can throw), and
 *  persist it. Last event wins on rapid AC↔battery flips. */
/** Credential-hub notifications are best-effort: a window closing between
 *  enumeration and send must never fail the already-durable write or stop the
 *  remaining windows from hearing about it. */
function broadcast(channel) {
	try {
		for (const win of BrowserWindow.getAllWindows()) {
			try { win.webContents.send(channel); }
			catch { /* window destroyed mid-broadcast */ }
		}
	} catch { /* window enumeration raced a teardown */ }
}

function publishPowerState(state) {
	const changed = powerState !== state;
	powerState = state;
	for (const win of BrowserWindow.getAllWindows()) {
		try { win.webContents.send("lh:power-state", state); }
		catch { /* window destroyed mid-broadcast */ }
	}
	writePowerState(state);
	if (changed) log(`power state: ${state}`);
}

/** No "ready" event exists — poll until the server answers (docs-confirmed).
 *  A dead child or an application quit ends the poll immediately; a bare
 *  timeout after 30s of futile retries is neither actionable nor quiet.
 *  The TOTAL deadline also bounds the case the retry counter cannot see:
 *  a server that accepts the TCP connection but never sends headers leaves
 *  http.get pending forever, which would strand the app with no window. */
function waitUntilUp(url, { tries = 150, signal, serverAlive, timeoutMs = 30000, retryMs = 200, listening } = {}) {
	return new Promise((resolve, reject) => {
		let settled = false;
		let pending = false;
		let activeRequest;
		let retryTimer;
		const finish = (error) => {
			if (settled) return;
			settled = true;
			pending = false;
			clearTimeout(deadline);
			clearTimeout(retryTimer);
			signal?.removeEventListener("abort", abort);
			activeRequest?.destroy();
			if (error) reject(error);
			else { perfMark("server-listening"); resolve(true); }
		};
		const abort = () => finish(signal.reason instanceof Error ? signal.reason : new Error("Server startup cancelled by application quit"));
		const deadline = setTimeout(() => finish(new Error(`server never answered on ${url} within ${timeoutMs}ms`)), timeoutMs);
		const attempt = (n) => {
			if (settled) return;
			if (signal?.aborted) return abort();
			if (serverAlive && !serverAlive()) return finish(new Error(`server exited before answering on ${url}`));
			pending = true;
			activeRequest = http.get(url, (res) => {
				pending = false;
				res.resume();
				finish();
			});
			activeRequest.on("error", () => {
				pending = false;
				if (n <= 0) finish(new Error(`server never answered on ${url}`));
				else retryTimer = setTimeout(() => attempt(n - 1), retryMs);
			});
		};
		// The stdout "listening" signal skips the remaining backoff: probe at
		// once instead of sleeping another 200ms. If the banner lies, the
		// bounded poll continues unchanged.
		listening?.then?.(() => {
			perfMark("listening-signal-consumed");
			clearTimeout(retryTimer);
			if (!settled && !pending) attempt(tries);
		}, () => {});
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort();
		else attempt(tries);
	});
}

function killServer() {
	try { stopBackend(); } catch { /* no backend in dev mode */ }
	chatgpt?.close();
	subscriptions?.close();
	if (!serverProcess) return;
	const child = serverProcess;
	serverProcess = null;
	child.kill("SIGTERM");
	setTimeout(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			/* already gone */
		}
	}, 3000);
}

/** Links leaving the app window may open only in a browser or mail client:
 *  the same schemes chat markdown makes clickable. Other schemes (smb:,
 *  file:, search-ms:, any app's custom handler) are dropped, and only the
 *  scheme is logged. */
const EXTERNAL_LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
function openExternalLink(target) {
	let scheme = "unparseable";
	try {
		scheme = new URL(target).protocol;
	} catch { /* logged below */ }
	if (EXTERNAL_LINK_SCHEMES.has(scheme)) {
		// A failed OS handler is a log line, never an unhandled rejection in
		// the shell's console. The target stays out of the log (it can carry
		// query-string tokens); the scheme is enough to recognize the class.
		try {
			Promise.resolve(shell.openExternal(target)).catch(() => log(`external link could not be opened (scheme ${scheme.slice(0, 40)})`));
		} catch {
			log(`external link could not be opened (scheme ${scheme.slice(0, 40)})`);
		}
		return;
	}
	log(`external link blocked (scheme ${scheme.slice(0, 40)})`);
}

/** Second launch (and any OS "open" invocation routed through second-instance)
 *  plus every menu action must land in a usable window. macOS stays resident
 *  after the last window closes, so there may be nothing to focus — reopen
 *  in that case rather than silently dropping the request. */
function focusOrReopenWindow() {
	let win;
	try {
		win = BrowserWindow.getAllWindows()[0] ?? reopenWindow?.();
	} catch {
		win = null;
	}
	if (!win) return null;
	try {
		if (win.isMinimized()) win.restore();
		win.focus();
	} catch { /* window closed mid-activation */ }
	return win;
}

/** Every mutating renderer IPC goes through this check. Preload scripts run
 *  in IFRAMES too, so channel names alone are not a trust boundary: require
 *  the owned window's main frame at the exact application origin. */
function trustedDesktopSender(event, origin) {
	try {
		const win = BrowserWindow.fromWebContents(event.sender);
		return !!win && trustedAppWindows.has(win) && trustedSender(event, origin, BrowserWindow);
	} catch { return false; }
}

/** App-origin navigation guards are installed on the window that hosts the
 *  real app. Deny-by-default as before: external links go to the OS browser
 *  via openExternalLink. */
function attachAppGuards(win, url) {
	if (win.__lhGuards) return;
	win.__lhGuards = true;
	// app:// is an opaque origin (URL.origin === "null"), so compare scheme +
	// host through the shared matcher rather than literal URL.origin.
	const allowedOrigin = () => appUrlOrigin ?? new URL(url).origin;
	win.webContents.on("will-navigate", (event, target) => {
		if (!isSameOrigin(target, allowedOrigin())) {
			event.preventDefault();
			openExternalLink(target);
		}
	});
	win.webContents.setWindowOpenHandler(({ url: target }) => {
		openExternalLink(target);
		return { action: "deny" };
	});
}

/** Point an already-created, still hidden window at the REAL app. Kept
 *  separate from createWindow so the native surface can be built in parallel
 *  with backend boot (or dev readiness) and navigated exactly once — one
 *  window for the whole boot, no splash, no blank surface, no second load. */
function loadAppWindow(win, url) {
	if (!win || (typeof win.isDestroyed === "function" && win.isDestroyed())) return null;
	trustedAppWindows.add(win);
	attachAppGuards(win, url);
	if (!win.__lhAppLoad) {
		win.__lhAppLoad = true;
		win.webContents.on("did-finish-load", () => {
			perfMark("did-finish-load");
			win.webContents.send("lh:zoom", win.webContents.getZoomFactor());
			win.webContents.send("lh:power-state", powerState);
			// A section whose send raced a window teardown was put back in the
			// queue; this new document is its chance to arrive.
			flushPendingDeepLinks({ defer: false });
		});
	}
	void win.loadURL(url);
	return win;
}

/** Security posture (all defaults asserted explicitly; the guards are the
 *  checklist's own recommendations for localhost-app shells):
 *  - deny-by-default permission handler allowing only our loopback origin
 *    (groundwork for the mic/STT milestone — Electron auto-approves by
 *    default, we do not);
 *  - will-navigate pinned to the app origin; window.open always denied —
 *    external links go to the real browser via shell.openExternal, for
 *    http, https and mailto only (openExternalLink). */
function createWindow(url) {
	const win = new BrowserWindow({
		width: 1440,
		height: 900,
		title: PRODUCT_NAME,
		// Merged chrome (owner, 2026-09-17): the system title bar is gone;
		// the app's own 60px header bands ARE the title bar. The traffic
		// lights float over the sidebar's LH wordmark band, vertically
		// Aligned to the PHASE PILL's drawn box, not the band's geometric
		// center (owner ask, 2026-09-17): macOS centers each 12px circle at
		// y+6.75, and the pill box center measures 29.25 in the running app
		// (band 0–59.5, pill box 19–39.5) — y 22.5 lands the circles at
		// 29.25, exactly on the pill. Wordmark gutter: components/sidebar.tsx.
		// Dragging comes from the renderer's .lh-drag bands (app/globals.css).
		...(process.platform === "darwin"
			? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 22.5 } }
			: {
				titleBarStyle: "hidden",
				// Native min/max/close on the right, at the OS's compact default
				// height. Do not force the zoom-invariant native overlay to match
				// the renderer's 60 CSS px bar: zooming out would cover its border.
				// The renderer reserves the actual width via env(titlebar-area-*).
				titleBarOverlay: chromeColors(appearance),
				// Keep the custom bar alone; Alt reveals the native menu.
				autoHideMenuBar: true,
			}),
		webPreferences: {
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			...(process.env.LH_DEV_URL ? { additionalArguments: ["--lh-web-subscriptions"] } : {}),
			preload: path.join(__dirname, "preload.cjs"),
		},
		// Live-resize + first-paint flash (owner, 2026-09-17): during a resize
		// the native window surface changes size before Chromium's compositor
		// has a frame at the new size, and the gap shows the window's NATIVE
		// background — Electron's default is white, glaring on a dark app.
		// The app's background for the rendered mode fills the lag instead
		// (chromeColors). `show: false` + ready-to-show is the same treatment
		// for first paint: the window appears only once the page has
		// actually rendered.
		backgroundColor: chromeColors(appearance).color,
		show: false,
		// Narrow-window behavior (owner, 2026-09-17): 640px is the floor —
		// below it even a wrapped chrome row gets cramped and the chat header
		// (lights gutter 92 + toggle + title) runs out of room. The sidebar
		// auto-closes below 928 = 640 + 288 (sidebar) in the renderer
		// (components/sidebar.tsx, SIDEBAR_AUTOCLOSE); its "lh:expand-window"
		// IPC widens the window back to that threshold.
		minWidth: 640,
		minHeight: 600,
	});

	trustedAppWindows.add(win);
	perfMark("window-created");
	applyBackgroundThrottling(win);
	win.once("closed", () => trustedAppWindows.delete(win));
	const allowedOrigin = () => (appUrlOrigin ?? new URL(url).origin);
	// Deny-by-default; the ONLY grants are media (mic/STT groundwork) and
	// clipboard-sanitized-write — the copy affordances in the transcript
	// (md-blocks copy corners) call navigator.clipboard.writeText(), which
	// Chromium only honors with that permission (chrome-melt tweaks wave,
	// 2026-09-19; before this grant every copy silently rejected). Still
	// loopback-origin only — Electron's default is auto-approve-everything,
	// and we do not ship that.
	// "local-fonts": the appearance section's reading-font picker (2026-09-26).
	const allowedPermissions = new Set(["media", "clipboard-sanitized-write", "local-fonts"]);
	/** Chromium reports an opaque `Origin: null` for app:// pages. Trust it
	 *  ONLY for an owned window whose main frame is at the app origin — an
	 *  unrelated page with a null origin must never inherit our grants. */
	const fromOwnOrigin = (candidate, webContents, permission) => {
		if (!allowedPermissions.has(permission)) return false;
		if (isSameOrigin(candidate, allowedOrigin())) return true;
		if (candidate !== "null") return false;
		try {
			const owner = webContents && BrowserWindow.fromWebContents(webContents);
			return !!owner && trustedAppWindows.has(owner) && isAppOrigin(new URL(owner.webContents.mainFrame.url));
		} catch { return false; }
	};
	session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
		const requestOrigin = details.requestingUrl ? new URL(details.requestingUrl).origin : null;
		callback(fromOwnOrigin(requestOrigin, webContents, permission));
	});
	session.defaultSession.setPermissionCheckHandler((webContents, permission, origin) => {
		return fromOwnOrigin(origin, webContents, permission);
	});

	// Zoom truth reaches the renderer for EVERY load (reload, nav): the
	// renderer's --lh-zoom must never go stale. The fallback catcher below
	// covers ⌘= / layout variants the menu's ⌘Plus may not claim — menu-
	// claimed keys never reach before-input-event, so exactly one of the
	// two applies any given zoom keypress.
	win.webContents.on("before-input-event", (event, input) => {
		if (input.type !== "keyDown" || !(input.meta || input.control)) return;
		if (input.key === "=" || input.key === "+") zoomStep(win, +1);
		else if (input.key === "-") zoomStep(win, -1);
		else if (input.key === "0") applyZoom(win, 1);
		else return;
		event.preventDefault();
	});

	// The window is hidden with its themed background from construction and
	// revealed only when the REAL app has painted (after loadAppWindow). No
	// splash, no blank/white surface. The same event releases deferred work.
	win.once("ready-to-show", () => { markFirstPaint(); win.show(); });
	return win;
}

/* ── Zoom (owner round 7, 2026-10-05): ⌘±/⌘0 as an OWNED ladder ──────────
 * The stock zoomIn/zoomOut roles change zoomLevel silently — the renderer
 * never learns the factor, and the native traffic lights (physical-fixed,
 * hiddenInset) drift out of relation to the scaled chrome: the graph
 * button rides away from them zoomed in, content slides under them
 * zoomed out. Here zoom is explicit: a factor ladder, applied through
 * setZoomFactor, and broadcast to the renderer ("lh:zoom" — it publishes
 * --lh-zoom so gutter lengths can divide by it and stay PHYSICAL-
 * constant). The traffic lights themselves stay at their construction
 * position ({x:16, y:22.5} — Electron 44 has NO runtime setter, only
 * the BrowserWindow option), which is HIG-correct anyway: native lights
 * hug the window corner while the web chrome compensates around them.
 * Vertical note: at large factors the taller bands' content centers
 * drift below the fixed lights — accepted (the alternative, moving the
 * lights, is impossible without rebuilding the window). */
const ZOOM_LADDER = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/* ── Auto-update (Wave C, owner 2026-10-10: silent download + restart ─────
 * banner; checks at startup + every 24h) ─────────────────────────────────
 *
 * Feed: GitHub Releases (electron-builder.yml publish → app-update.yml,
 * baked + signed into the bundle). macOS needs the app signed (it is —
 * Developer ID) and updates ride the zip target (Squirrel.Mac); blockmaps
 * give differential downloads for free. Windows uses NSIS; Linux uses
 * AppImage or DebUpdater (6.8.9 supports deb; installation can request
 * administrator permission via the package manager — owner 2026-10-11).
 *
 * Hard rules:
 *  - DEV NEVER UPDATES: !app.isPackaged skips the updater entirely — the
 *    dev world runs `next dev` and has no signed bundle.
 *  - THE UPDATER CAN NEVER TAKE THE APP DOWN: every event and check is
 *    caught and logged (feed down, disk full, bad signature — all just
 *    log lines; the app keeps working, update or no update).
 *  - LH_UPDATE_FEED (env): overrides the baked GitHub feed with a generic
 *    local server — the pre-release verification drill (serve
 *    latest-mac.yml + zip + blockmap from any localhost HTTP dir and
 *    watch a real installed copy find/download/restart). Test-only seam.
 *
 * Install path: autoInstallOnAppQuit is FALSE — a downloaded update installs
 * only when the user clicks install/restart. The renderer
 * banner asks for an immediate restart via "lh:update-install"; we kill
 * the child server FIRST — deterministic ordering: the server lives
 * inside the .app bundle Squirrel is about to replace (extraResources),
 * and before-quit alone would race the swap. */
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
let autoUpdater = null; // electron-updater's, packaged builds only
// Observational only: this snapshot NEVER gates a check, download or install.
// The revision lets late subscribers reject an older in-flight IPC snapshot.
let updateState = { status: "idle", version: null, revision: 0 };

function reportUpdateStatus(status, version = null) {
	try {
		// A later check/error must not hide an update already staged for quit.
		if (updateState.status === "downloaded" && status !== "downloaded") return;
		updateState = { status, version: typeof version === "string" ? version : null, revision: updateState.revision + 1 };
		for (const win of BrowserWindow.getAllWindows()) {
			try {
				win.webContents.send("lh:update-status", updateState);
			} catch {
				/* window mid-teardown — snapshot retrieval covers a later load */
			}
		}
	} catch {
		/* Status reporting must never interrupt the updater. */
	}
}

/** Read the SAME data directory passed to the packaged server. Only an
 * explicit false opts out; absent/corrupt/unreadable settings keep updates ON.
 * Re-read for each automatic check so saving the toggle needs no restart. */
function automaticUpdatesEnabled() {
	try {
		const settings = JSON.parse(fs.readFileSync(path.join(runtimeDataDir ?? DATA_DIR(), "settings.json"), "utf8"));
		return settings?.general?.autoUpdate !== false;
	} catch {
		return true;
	}
}

/** HARD ALLOW-LIST: this fork may only ever update from the owner's own
 * GitHub releases (idklol22/StudyHarness), or an explicit LH_UPDATE_FEED
 * override. Anything else (e.g. the upstream project's feed) is refused so
 * an upstream release can never replace this build. */
const ALLOWED_UPDATE_OWNER = "idklol22";
const ALLOWED_UPDATE_REPO = "StudyHarness";
function isAllowedUpdateFeed(config, override) {
	if (typeof override === "string" && override.length > 0) return true;
	return !!config && config.provider === "github" &&
		config.owner === ALLOWED_UPDATE_OWNER && config.repo === ALLOWED_UPDATE_REPO;
}
/** Parse the bundled app-update.yml (flat key: value lines). */
function readBakedUpdateConfig() {
	try {
		const text = fs.readFileSync(path.join(process.resourcesPath ?? "", "app-update.yml"), "utf8");
		const cfg = {};
		for (const line of String(text).split(/\r?\n/)) {
			const m = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
			if (m) cfg[m[1]] = m[2];
		}
		return cfg;
	} catch (err) {
		log(`auto-update: cannot read app-update.yml (${err?.message ?? err})`);
		return null;
	}
}
let updateFeedAllowed = false;
function verifyUpdateFeed() {
	const override = process.env.LH_UPDATE_FEED;
	const config = override ? null : readBakedUpdateConfig();
	updateFeedAllowed = isAllowedUpdateFeed(config, override);
	if (!updateFeedAllowed) {
		log(`auto-update: feed ${config ? `${config.provider}:${config.owner}/${config.repo}` : "unknown"} is not allowed (only ${ALLOWED_UPDATE_OWNER}/${ALLOWED_UPDATE_REPO}) — updates skipped`);
	}
	return updateFeedAllowed;
}

function checkForUpdates({ manual = false } = {}) {
	if (!autoUpdater) return;
	if (!manual && !automaticUpdatesEnabled()) {
		log("auto-update: automatic check skipped (turned off in Settings)");
		return;
	}
	if (!updateFeedAllowed) {
		reportUpdateStatus("idle");
		return;
	}
	// Do not gate on display state: a stale spinner/error must never disable
	// future background checks. electron-updater owns its in-flight work.
	autoUpdater
		.checkForUpdates()
		.then((result) => {
			// A declined check (e.g. an unsupported package) establishes no
			// latest-version claim. Real results arrive through updater events.
			if (!result) reportUpdateStatus("idle");
		})
		.catch((err) => {
			log(`update check failed: ${err?.message ?? err}`);
			reportUpdateStatus("error");
		});
}

function installUpdateNow() {
	// Kill the server BEFORE the quit-and-install (see block comment).
	try {
		killServer();
	} catch {
		/* already dead */
	}
	autoUpdater?.quitAndInstall();
}

function setupAutoUpdater() {
	if (!app.isPackaged) {
		log("auto-update: dev build — updater disabled");
		reportUpdateStatus("disabled");
		return;
	}
	try {
		autoUpdater = require("electron-updater").autoUpdater;
	} catch (err) {
		log(`auto-update: electron-updater unavailable (${err?.message ?? err}) — updates disabled`);
		reportUpdateStatus("disabled");
		return;
	}
	const feed = process.env.LH_UPDATE_FEED;
	if (feed) {
		autoUpdater.setFeedURL({ provider: "generic", url: feed });
		log(`auto-update: LH_UPDATE_FEED override → ${feed}`);
	}
	// Never download unless the feed passes the allow-list, and never install
	// silently on quit: only an explicit user click installs.
	autoUpdater.autoInstallOnAppQuit = false;
	// Prerelease installs must see later prereleases (mirrors lib/version.ts isPrerelease).
	autoUpdater.allowPrerelease = String(app.getVersion?.() ?? "").includes("-");
	autoUpdater.autoDownload = verifyUpdateFeed();
	// Route every updater log line through the shell's own log (userData/
	// logs/main.log) — feed failures must be diagnosable after the fact.
	autoUpdater.logger = {
		info: (m) => log(`updater: ${m}`),
		warn: (m) => log(`updater warn: ${m}`),
		debug: (m) => {}, // too chatty for the persistent log
		error: (m) => log(`updater error: ${m}`),
	};
	autoUpdater.on("checking-for-update", () => reportUpdateStatus("checking"));
	autoUpdater.on("update-available", (info) => reportUpdateStatus("downloading", info?.version));
	autoUpdater.on("update-not-available", () => reportUpdateStatus("up-to-date"));
	autoUpdater.on("update-downloaded", (info) => {
		log(`update downloaded: ${info?.version} — banner shown`);
		reportUpdateStatus("downloaded", info?.version);
	});
	autoUpdater.on("error", (err) => {
		log(`updater error: ${err?.message ?? err}`);
		reportUpdateStatus("error");
	});
}

/** One result surface for manual checks. Preload buffers the navigation
 * request until React subscribes, including when all macOS windows closed. */
function checkForUpdatesFromMenu() {
	try { openSettingsSection("general"); }
	catch {
		/* Navigation failure must not prevent the manual check. */
	}
	checkForUpdates({ manual: true });
}

function zoomStep(win, dir) {
	if (!win) return; // macOS can be resident with no window; the menu reopens one.
	const current = win.webContents.getZoomFactor();
	const next =
		dir > 0
			? ZOOM_LADDER.find((f) => f > current + 0.001) ?? ZOOM_LADDER[ZOOM_LADDER.length - 1]
			: [...ZOOM_LADDER].reverse().find((f) => f < current - 0.001) ?? ZOOM_LADDER[0];
	applyZoom(win, next);
}

function applyZoom(win, factor) {
	if (!win) return; // no window to zoom (menu reopen may have failed)
	factor = Math.min(2, Math.max(0.75, factor)); // ladder clamps; ⌘0 = 1
	win.webContents.setZoomFactor(factor);
	win.webContents.send("lh:zoom", factor);
}

/** macOS needs an application menu with the Edit roles — without one,
 *  Cmd+C/V/A do nothing in the renderer. Everything else stays minimal. */
function installMenu() {
	const template = [
		{
			label: app.name,
			submenu: [
				{ role: "about" },
				// Manual checks report their result in Settings → General.
				{ label: "Check for Updates…", click: () => checkForUpdatesFromMenu() },
				{ type: "separator" },
				{ role: "hide" },
				{ role: "hideOthers" },
				{ type: "separator" },
				{ role: "quit" },
			],
		},
		{ label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
		{
			label: "View",
			submenu: [
				{ role: "reload" },
				{ role: "toggleDevTools" },
				{ type: "separator" },
				// OWNED zoom (see applyZoom): the roles change zoomLevel
				// silently; these broadcast the factor and re-seat the
				// traffic lights. The renderer's --lh-zoom depends on
				// hearing every change.
				{
					label: "Actual Size",
					accelerator: "CommandOrControl+0",
					click: () => applyZoom(focusOrReopenWindow(), 1),
				},
				{
					label: "Zoom In",
					accelerator: "CommandOrControl+Plus",
					click: () => zoomStep(focusOrReopenWindow(), +1),
				},
				{
					label: "Zoom Out",
					accelerator: "CommandOrControl+-",
					click: () => zoomStep(focusOrReopenWindow(), -1),
				},
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{ role: "windowMenu" },
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function main() {
	app.on("window-all-closed", () => {
		chatgpt?.pause();
		subscriptions?.pause();
		// macOS convention: the app stays resident, reactivated from the Dock.
		if (process.platform !== "darwin") app.quit();
	});

	// The child must not outlive us — cover every quit path.
	app.on("before-quit", killServer);
	process.on("exit", killServer);
	process.on("SIGHUP", killServer);

	await app.whenReady();
	perfMark("app-ready");

	// Read the same record/custom theme the server uses before constructing
	// any native window, including the external development shell.
	runtimeDataDir = serverDataDir({
		devUrl: process.env.LH_DEV_URL, env: process.env,
		packagedDataDir: DATA_DIR(), repoRoot: path.join(__dirname, ".."),
	});
	appearance = readAppearance(runtimeDataDir);
	nativeTheme.themeSource = themeSourceFor(appearance.mode);
	// One global set of stream listeners for the whole process — macOS reopen
	// must not stack more on every activate.
	installStreamDetection();

	// T24: the power monitor, the first update check and the credential hubs
	// are all non-critical — defer them past first paint. Optional-chained so a
	// missing API (test fixture, older Electron) is a no-op at full power.
	afterFirstPaint(() => {
		try {
			powerState = typeof powerMonitor?.isOnBatteryPower === "function" && powerMonitor.isOnBatteryPower() === true ? "battery" : "power";
			writePowerState(powerState);
			if (typeof powerMonitor?.on === "function") {
				powerMonitor.on("on-battery", () => publishPowerState("battery"));
				powerMonitor.on("on-ac", () => publishPowerState("power"));
			}
		} catch (error) {
			log(`power monitor setup failed: ${error?.message ?? error}`);
		}
	});

	// Dev mode: point at a running `next dev` server (LH_DEV_URL) — no
	// spawn, no packaging, full HMR. The rest of this shell still applies
	// (guards, menu, single instance).
	const devUrl = process.env.LH_DEV_URL;
	const url = devUrl ?? "app://lh/";
	appUrlOrigin = devUrl ? new URLParser(devUrl).origin : APP_ORIGIN;
	let bootWindow = null;
	if (!devUrl) {
		desktopAPISecret = randomBytes(32).toString("hex");
		const ownedOrigin = (appUrlOrigin ?? new URL(url).origin);
		// All URLs, not only /api: remove the header again on external redirects.
		session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
			callback({ requestHeaders: desktopAPIHeaders(details, ownedOrigin, desktopAPISecret, [...trustedAppWindows]) });
		});
		// The credential stores read/decrypt files on disk — real work that
		// must not sit on the boot path (startup-polish lane). The SDK now lives
		// in the esbuild backend bundle, not the old standalone server tree.
		afterFirstPaint(() => {
			chatgpt = createChatGPT({
				store: fileStore(path.join(app.getPath("userData"), "chatgpt-credentials.json")),
				openExternal: (target) => shell.openExternal(target),
				onChange: (value) => {
					chatgptChild?.send(value);
					broadcast("lh:chatgpt:changed");
				},
			});
			subscriptions = createSubscriptions({
				directory: app.getPath("userData"),
				loadSDK: () => loadSubscriptionSDK(path.join(backendDir(), "dist")),
				openExternal: (target) => shell.openExternal(target),
				onChange: (snapshot) => {
					subscriptionChild?.send(snapshot);
					broadcast("lh:subscriptions:changed");
				},
			});
			Promise.resolve(subscriptions.ready).catch((error) => log(`subscription hub failed: ${error?.message ?? error}`));
		});
		// No spawn, no port, no readiness poll: the scheme handler starts the
		// utility-process backend and serves CB's static export; the window
		// paints as soon as its HTML is ready (never a splash or loading state).
		backendHandle = installAppProtocol({
			staticDir: staticDir(),
			backendDir: backendDir(),
			dataDir: runtimeDataDir,
			authFile: AUTH_FILE(),
			desktopSecret: desktopAPISecret,
			log,
		})?.child ?? null;
		log(`backend: ${backendDir()} · static: ${staticDir()}`);
		log(`data dir: ${DATA_DIR()}${fs.existsSync(AUTH_FILE()) ? " · auth.json: present" : " · auth.json: ABSENT (no BYOK keys yet)"}`);
		// Startup-polish lane: build the hidden, themed native surface alongside
		// the backend boot and navigate exactly once — no splash, no blank frame.
		try { bootWindow = createWindow(url); }
		catch (error) { log(`window unavailable: ${error?.message ?? error}`); }
		loadAppWindow(bootWindow, url);
	} else {
		// Same hidden, themed surface in dev — created in parallel with the
		// dev-server readiness probe, loaded only once that probe succeeds.
		try { bootWindow = createWindow(url); }
		catch (error) { log(`window unavailable: ${error?.message ?? error}`); }
		log(`dev mode: ${devUrl} — waiting for server`);
		const { waitForDevServer } = require("./dev-server-readiness.cjs");
		const startup = new AbortController();
		const cancelStartup = () => startup.abort(new Error("Development startup cancelled by application quit"));
		app.once("before-quit", cancelStartup);
		try {
			await waitForDevServer(devUrl, { signal: startup.signal });
			if (startup.signal.aborted) return;
			log(`dev server ready: ${devUrl}`);
			loadAppWindow(bootWindow, url);
		} catch (error) {
			if (!startup.signal.aborted) {
				log(`dev server startup failed: ${error?.message ?? error}`);
				app.exit(1);
			}
			return;
		} finally {
			app.removeListener("before-quit", cancelStartup);
		}
	}

	// learnharness:// parity with the Tauri shell: the OS handler and macOS
	// open-url listener were installed at module scope (before app-ready), so a
	// cold-launch link is already buffered. Windows/Linux launch links arrive
	// in argv — replay them through the same trusted lh:open-settings IPC.
	for (const url of urlsFromArgv(process.argv)) handleDeepLink(url);
	flushPendingDeepLinks();

	// The renderer dispatches "lh:interactive" once React has hydrated; preload
	// forwards it here. Same trusted-main-frame guard as every other channel.
	// This is the real first-interactive-route mark (did-finish-load is only
	// "document loaded", not "app usable").
	ipcMain.on("lh:interactive", (event) => {
		if (trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) markInteractive();
	});

	// Renderer controls contain no token/URL/code operation. The separate server
	// child is the only recipient of credential leases over inherited IPC.
	ipcMain.handle("lh:chatgpt:control", async (event, command) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) return { error: "Untrusted desktop request." };
		if (!chatgpt || !backendAvailable()) return { available: false, pending: false, activeId: null, accounts: [], error: "ChatGPT sign-in requires the desktop app's private backend connection. Browser-only and externally launched development servers keep API-key connections." };
		return chatGPTControl(command, chatgpt);
	});

	ipcMain.handle("lh:subscriptions:control", async (event, command) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		if (!subscriptions || !backendAvailable()) {
			if (command?.op === "status") return [];
			throw new Error("Subscription sign-in requires the desktop app's private server connection.");
		}
		return subscriptionControl(command, subscriptions);
	});

	// The dev shell has no browser tabs. Only a one-use action on its own
	// Next server may be resolved here; never accept an arbitrary external URL.
	ipcMain.handle("lh:subscriptions:web-browser", async (event, action) => {
		if (!devUrl || !trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted development request.");
		await openWebSubscriptionBrowser(action, (appUrlOrigin ?? new URL(url).origin), { openExternal: (target) => shell.openExternal(target) });
	});

	ipcMain.handle("lh:attachment:pick", (event, mode) => pickAttachmentPath(event, mode, {
		BrowserWindow, dialog, trustedAppWindows, origin: (appUrlOrigin ?? new URL(url).origin),
	}));

	// Follow-up screenshot: primary display at native pixel size, returned as a
	// PNG data URL. No filesystem path or arbitrary source crosses the bridge;
	// the renderer crops the frame and keeps only the chosen region.
	ipcMain.handle("lh:capture-screen", async (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		const display = screen.getPrimaryDisplay();
		const size = {
			width: Math.max(1, Math.round(display.size.width * display.scaleFactor)),
			height: Math.max(1, Math.round(display.size.height * display.scaleFactor)),
		};
		const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
		const source = sources.find((entry) => String(entry.display_id) === String(display.id)) ?? sources[0];
		if (!source) throw new Error("No screen could be captured.");
		return source.thumbnail.toDataURL();
	});

	installMenu();

	// Open at login (T05a): the OS login item is the single source of truth
	// (Task Manager can change it behind our back), so there is no mirror in
	// settings.json. Never touch it at boot — that is the user's OS choice.
	ipcMain.handle("lh:login-item:get", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		return process.platform === "linux" ? false : app.getLoginItemSettings().openAtLogin;
	});
	ipcMain.handle("lh:login-item:set", (event, enabled) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		if (typeof enabled !== "boolean") throw new Error("Invalid login-item setting.");
		if (process.platform === "linux") return false;
		app.setLoginItemSettings({ openAtLogin: enabled });
		log(`login item: ${enabled ? "on" : "off"}`);
		return app.getLoginItemSettings().openAtLogin;
	});

	// Auto-update (Wave C/T165): wiring, the first check and the 24h interval
	// are all deferred until after first paint — the updater's module graph is
	// large enough to sit between the app's first paint and its first load.
	// The snapshot channels are already live and return "idle" until then.
	// Preload runs in every frame, including cross-origin iframes. Only the
	// app window's own main frame may kill the server and quit-and-install.
	ipcMain.on("lh:update-install", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) {
			log("update install rejected: untrusted sender");
			return;
		}
		installUpdateNow();
	});
	ipcMain.handle("lh:update:get", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		return updateState;
	});
	ipcMain.handle("lh:update:check", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		checkForUpdates({ manual: true });
	});

	// Sidebar-at-narrow-window (owner, 2026-09-17): the renderer auto-closes
	// the sidebar below SIDEBAR_AUTOCLOSE (928px); opening it again at that
	// width asks the window to widen instead — the layout never has to
	// accommodate a narrow window + open sidebar. Top-left stays fixed, the
	// window grows right. No-op when already wide.
	// The renderer's first paint can race did-finish-load — it asks for
	// the current factor itself (mirrors "lh:zoom" pushes).
	ipcMain.handle("lh:zoom:get", (event) => BrowserWindow.fromWebContents(event.sender)?.webContents.getZoomFactor() ?? 1);
	// Power snapshot for a renderer that subscribed after the last push.
	ipcMain.handle("lh:power:get", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) throw new Error("Untrusted desktop request.");
		return powerState;
	});
	ipcMain.on("lh:expand-window", (event) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) return;
		const win = BrowserWindow.fromWebContents(event.sender);
		if (!win) return;
		const { x, y, width, height } = win.getBounds();
		const target = SIDEBAR_AUTOCLOSE;
		if (width < target) win.setBounds({ x, y, width: target, height });
	});
	// The renderer reports every appearance write (and the record on load):
	// the chrome follows without a restart.
	ipcMain.on("lh:appearance", (event, next) => {
		if (!trustedDesktopSender(event, (appUrlOrigin ?? new URL(url).origin))) return;
		appearance = normalizeAppearance(next);
		nativeTheme.themeSource = themeSourceFor(appearance.mode);
		for (const win of BrowserWindow.getAllWindows()) applyChrome(win);
	});
	reopenWindow = () => {
		chatgpt?.resume();
		subscriptions?.resume();
		// Reuse the SAME server child; only the window is recreated on macOS.
		const win = createWindow(url);
		loadAppWindow(win, url);
		return win;
	};
	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) reopenWindow();
		// A link that arrived while macOS was resident with no window is
		// buffered; deliver it as soon as a window exists again.
		flushPendingDeepLinks();
	});
	// Startup + 24h checks stay main-owned and read the current preference.
	// They are deliberately the LAST work of boot: a feed request must never
	// compete with the app's first paint. No renderer subscription is required;
	// late loads retrieve the snapshot.
	afterFirstPaint(() => {
		setupAutoUpdater();
		if (autoUpdater) {
			checkForUpdates();
			setInterval(() => checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
		}
	});
}