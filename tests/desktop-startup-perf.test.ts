/** T165 startup orchestration. The REAL electron/main.cjs runs in a VM with
 *  stubbed Electron/HTTP/child processes — node:test only, no jsdom, no
 *  display, no Next build. Covers the fast "listening" readiness signal, the
 *  bounded poll fallback, the first-paint barrier for deferred work, and the
 *  hidden/background-coloured window with a single reusable server. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

type HttpCall = { url: string; options?: Record<string, unknown> };

/** Boot the packaged branch. `reply` decides whether each readiness probe
 *  succeeds; `emitListening` controls the child's stdout signal. */
function boot({
	reply = () => true,
	emitListening = true,
	withUpdater = true,
} : {
	reply?: (n: number) => boolean;
	emitListening?: boolean;
	withUpdater?: boolean;
} = {}) {
	const calls: HttpCall[] = [];
	const created: string[] = [];
	const spawned: { env: Record<string, string> }[] = [];
	let checks = 0;
	const streamListeners: Record<string, unknown> = {};
	const streamRegistrations = { before: 0, completed: 0, failed: 0 };
	const windows: { options: Record<string, any>; urls: string[]; contents: FakeWebContents }[] = [];
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true, name: "LearnHarness",
		setName() {}, getPath: () => "/fixture/userData", setPath() {},
		// False keeps main.cjs's module-level auto-boot from running; each test
		// starts the shell exactly once through f.start().
		requestSingleInstanceLock: () => false, quit() {}, exit() {},
		whenReady: async () => {},
	});
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(), stderr: new EventEmitter(), connected: true,
		send(_: unknown, callback?: () => void) { callback?.(); }, kill() { return true; },
	});
	class FakeWebContents extends EventEmitter {
		mainFrame = { url: "http://127.0.0.1:41234/" };
		throttling: boolean[] = [];
		send() {}
		getZoomFactor() { return 1; }
		setZoomFactor() {}
		setBackgroundThrottling(value: boolean) { this.throttling.push(value); }
		setWindowOpenHandler() {}
	}
	class FakeWindow extends EventEmitter {
		options: Record<string, any>;
		urls: string[] = [];
		contents = new FakeWebContents();
		constructor(options: Record<string, any>) {
			super();
			this.options = options;
			windows.push(this as any);
		}
		get webContents() { return this.contents; }
		isDestroyed() { return false; }
		setBackgroundColor() {}
		setTitleBarOverlay() {}
		show() {}
		loadURL(url: string) { this.urls.push(url); return Promise.resolve(); }
		static getAllWindows() { return windows; }
		static fromWebContents(contents: EventEmitter) { return windows.find(w => w.contents === contents) as any; }
	}
	const webRequest = {
		onBeforeSendHeaders() {},
		onBeforeRequest(_filter: unknown, listener: unknown) { streamRegistrations.before++; streamListeners.before = listener; },
		onCompleted(_filter: unknown, listener: unknown) { streamRegistrations.completed++; streamListeners.completed = listener; },
		onErrorOccurred(_filter: unknown, listener: unknown) { streamRegistrations.failed++; streamListeners.failed = listener; },
	};
	const electron = {
		app, BrowserWindow: FakeWindow,
		powerMonitor: { isOnBatteryPower: () => false, on() {} },
		nativeTheme: { themeSource: "system" },
		Menu: { buildFromTemplate: (value: unknown) => value, setApplicationMenu() {} },
		ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
		session: { defaultSession: {
			webRequest,
			setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
		} },
		shell: {}, dialog: {}, desktopCapturer: {}, screen: {},
	};
	const httpStub = {
		get(url: string, optionsOrCallback?: unknown, callback?: (res: EventEmitter) => void) {
			const respond = typeof optionsOrCallback === "function" ? optionsOrCallback as (res: EventEmitter) => void : callback;
			const options = typeof optionsOrCallback === "object" ? optionsOrCallback as Record<string, unknown> : undefined;
			calls.push({ url, options });
			const request = Object.assign(new EventEmitter(), { destroy() {} });
			queueMicrotask(() => {
				const n = calls.length;
				if (!reply(n)) request.emit("error", new Error("ECONNREFUSED"));
				else respond?.(Object.assign(new EventEmitter(), { statusCode: 200, resume() {}, on() {} }));
			});
			return request;
		},
	};
	const stubs: Record<string, unknown> = {
		electron,
		"node:http": httpStub,
		"node:fs": {
			mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, existsSync: () => false,
			readFileSync: () => "{}", promises: undefined,
		},
		"node:child_process": { spawn: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
			spawned.push({ env: options.env });
			if (emitListening) setTimeout(() => child.stdout.emit("data", Buffer.from("Listening on port 41234\n")), 1);
			return child;
		} },
		"./appearance-chrome.cjs": { ...mainRequire("./appearance-chrome.cjs"), readAppearance: () => ({ mode: "dark", background: "#050505" }) },
		"./dev-server-readiness.cjs": { waitForDevServer: async () => {} },
		"./chatgpt.cjs": { createChatGPT: () => { created.push("chatgpt"); return { close() {}, pause() {}, resume() {} }; }, fileStore: () => ({}) },
		"./subscriptions.cjs": { createSubscriptions: () => { created.push("subscriptions"); return { ready: Promise.resolve(), close() {}, pause() {}, resume() {} }; }, loadSubscriptionSDK: () => ({}) },
		// Keep the REAL trusted-sender check: the interactive IPC must fail
		// closed for untrusted frames, exactly like every other channel.
		"./chatgpt-ipc.cjs": { ...mainRequire("./chatgpt-ipc.cjs"), attachChatGPTChild: () => ({ send() {}, dispose() {} }) },
		"./subscription-ipc.cjs": { attachSubscriptionChild: () => ({ send() {}, dispose() {} }) },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron-updater") {
				if (!withUpdater) throw new Error("missing updater");
				return { autoUpdater: { on() {}, checkForUpdates: async () => { checks++; return {}; }, quitAndInstall() {} } };
			}
			return stubs[id] ?? mainRequire(id);
		},
		process: Object.assign(new EventEmitter(), {
			platform: "darwin", argv: [], env: {}, on() {},
			execPath: "/fixture/electron", resourcesPath: "/fixture/resources",
		}),
		console: { log() {}, error() {} },
		__dirname: dirname(mainFile), AbortController, URL, Buffer,
		setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, queueMicrotask,
	});
	runInContext(mainSource, context, { filename: mainFile });
	return {
		context, calls, created, spawned, windows, child, app, checks: () => checks,
		streamListeners, streamRegistrations,
		run: (code: string) => runInContext(code, context),
		start: () => runInContext("main()", context) as Promise<void>,
		marks: () => runInContext("perfMarks", context) as { name: string; ms: number }[],
		firstPaint: () => (windows[0] as unknown as EventEmitter | undefined)?.emit("ready-to-show"),
		interactive: () => {
			const win = windows[0];
			if (!win) return;
			const sender = win.contents;
			sender.mainFrame = { url: win.urls[0] ?? "http://127.0.0.1:41234/" };
			electron.ipcMain.emit("lh:interactive", { sender, senderFrame: sender.mainFrame });
		},
	};
}

describe("T165 server readiness", () => {
	it("resolves on the stdout listening signal before the poll backoff", async () => {
		const f = boot({ reply: (n) => n >= 2 });
		let release!: () => void;
		const listening = new Promise<void>((resolve) => { release = resolve; });
		f.context.listening = listening;
		const started = Date.now();
		const waiting = f.run('waitUntilUp("http://127.0.0.1:41234/", { tries: 10, timeoutMs: 2000, retryMs: 600, listening })') as Promise<boolean>;
		await delay(10);
		assert.equal(f.calls.length, 1, "the first probe failed and scheduled a long backoff");
		release();
		assert.equal(await waiting, true);
		assert.ok(Date.now() - started < 400, "the listening signal skipped the 600ms backoff");
		assert.ok(f.calls.length >= 2, "the signal triggered an immediate re-probe");
		assert.ok(f.marks().some(m => m.name === "listening-signal-consumed"));
		assert.ok(f.marks().some(m => m.name === "server-listening"));
	});

	it("falls back to the bounded poll when no listening signal arrives", async () => {
		const f = boot({ reply: (n) => n >= 3 });
		const waiting = f.run('waitUntilUp("http://127.0.0.1:41234/", { tries: 10, timeoutMs: 2000, retryMs: 10 })') as Promise<boolean>;
		assert.equal(await waiting, true);
		assert.ok(f.calls.length >= 3, "the poll retried until the server answered");
		assert.ok(f.marks().some(m => m.name === "server-listening"));
	});
});

describe("T165 deferred work and window reveal", () => {
	it("runs no non-critical boot work before first paint, then runs it", async () => {
		const f = boot();
		await f.start();
		assert.equal(f.windows.length, 1);
		assert.deepEqual(f.created, [], "credential hubs must wait for the paint barrier");
		assert.equal(f.checks(), 0, "the updater's network check must wait for the paint barrier");
		assert.equal(f.marks().some(m => m.name === "first-paint"), false);

		f.firstPaint();
		await delay(10);
		assert.deepEqual(f.created, ["chatgpt", "subscriptions"]);
		assert.ok(f.checks() >= 1, "the updater check runs once the app has painted");
		assert.ok(f.marks().some(m => m.name === "first-paint"));
	});

	it("creates one hidden themed window in parallel with boot and loads only the real app URL", async () => {
		// Hold the readiness signal AND the first probe so the window is
		// observable before the server can possibly be up.
		const f = boot({ emitListening: false, reply: (n) => n > 1 });
		const started = f.start();
		// The window is constructed while the server is still booting — before
		// the "listening" signal and the readiness probe have resolved.
		await delay(0);
		assert.equal(f.windows.length, 1, "the native surface is built in parallel with the child");
		assert.equal(f.windows[0]!.urls.length, 0, "no splash and no navigation before listening");
		await started;
		const win = f.windows[0]!;
		assert.equal(win.options.show, false, "the native surface is revealed only after its own paint");
		assert.ok(win.options.backgroundColor, "the themed background is set before first paint");
		assert.equal(win.options.webPreferences.contextIsolation, true);
		assert.equal(win.options.webPreferences.sandbox, true);
		assert.equal(win.options.webPreferences.nodeIntegration, false);
		assert.deepEqual(win.urls, win.urls.filter(url => url.startsWith("http://127.0.0.1:")));
		assert.equal(win.urls.length, 1, "exactly one app load — no splash, no swap");
		assert.equal(f.windows.length, 1, "no second window surface");
	});

	it("marks first-interactive-route from the renderer's trusted hydration signal", async () => {
		const f = boot();
		await f.start();
		assert.equal(f.marks().some(m => m.name === "first-interactive-route"), false, "did-finish-load is not interactive");
		f.windows[0]!.contents.emit("did-finish-load");
		assert.equal(f.marks().some(m => m.name === "first-interactive-route"), false);
		f.interactive();
		assert.ok(f.marks().some(m => m.name === "first-interactive-route"));
	});

	it("detects the live chat SSE stream and restores throttling when it ends", async () => {
		const f = boot();
		await f.start();
		const contents = f.windows[0]!.contents;
		assert.deepEqual(contents.throttling, [true], "default (battery-friendly) throttling at boot");
		const before = f.streamListeners.before as (details: unknown, callback: (result: unknown) => void) => void;
		const completed = f.streamListeners.completed as (details: unknown) => void;
		assert.ok(typeof before === "function" && typeof completed === "function");
		const details = { url: "http://127.0.0.1:41234/api/chats/chat-1/stream", method: "GET", webContentsId: 1 };
		let cancelled: unknown;
		before(details, (result) => { cancelled = result; });
		assert.equal((cancelled as { cancel?: boolean } | undefined)?.cancel, false, "the stream request is allowed through");
		assert.equal(contents.throttling.at(-1), false, "throttling is off while the SSE stream is active");
		completed(details);
		assert.equal(contents.throttling.at(-1), true, "throttling returns to its default after the stream");
		before({ ...details, url: "http://127.0.0.1:41234/api/today" }, () => {});
		assert.equal(contents.throttling.length, 3, "an ordinary request does not touch throttling");
	});

	it("registers stream listeners once at boot, not again on macOS reopen", async () => {
		const f = boot();
		await f.start();
		assert.deepEqual(f.streamRegistrations, { before: 1, completed: 1, failed: 1 });
		f.windows.length = 0;
		f.app.emit("activate");
		assert.ok(f.windows.length >= 1, "activate reopens a window");
		assert.deepEqual(f.streamRegistrations, { before: 1, completed: 1, failed: 1 }, "reopen adds no global listeners");
	});

	it("uses a userData V8 code cache and keeps a single server across reopen", async () => {
		const f = boot();
		await f.start();
		assert.equal(f.spawned.length, 1);
		assert.match(String(f.spawned[0]!.env.NODE_COMPILE_CACHE), /[\\/]v8-code-cache$/);
		assert.equal(f.spawned[0]!.env.ELECTRON_RUN_AS_NODE, "1");
		// macOS reopen (activate with zero windows) reuses the same child.
		f.windows.length = 0;
		f.app.emit("activate");
		assert.ok(f.windows.length >= 1, "activate reopens a window");
		assert.equal(f.spawned.length, 1, "reopen never spawns a second server");
	});

	it("warms the first route and the Today API with the desktop capability header", async () => {
		const f = boot();
		await f.start();
		await delay(10);
		const paths = f.calls.map(call => new URL(call.url).pathname);
		assert.ok(paths.includes("/"), "the first route is warmed");
		assert.ok(paths.includes("/api/today"), "the Today data API is warmed");
		const today = f.calls.find(call => new URL(call.url).pathname === "/api/today");
		assert.ok(today?.options?.headers, "the API warm carries the capability header");
	});
});
