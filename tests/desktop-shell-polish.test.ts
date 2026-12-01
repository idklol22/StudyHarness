/** Desktop shell lifecycle polish, driven against the REAL main.cjs in a
 *  fake Electron process: no display, server, updater download or OS action.
 *  Covers the window/menu, IPC trust and packaged-startup races that only
 *  show up on macOS's windowless-resident path or a broken server bundle. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

import { createElectronFixture as fixture } from "./helpers/electron-vm-fixture.ts";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

/** Boot the packaged branch (no LH_DEV_URL) with fake Electron objects. The
 *  serverless path must not spawn a process, open a port or poll for readiness. */
function packagedBoot() {
	const logs: string[] = [];
	const exits: number[] = [];
	const urls: string[] = [];
	const options: Record<string, unknown>[] = [];
	const windows: FakeWindow[] = [];
	const external: string[] = [];
	const permissions: {
		request?: (wc: unknown, permission: string, callback: (granted: boolean) => void, details: { requestingUrl?: string }) => void;
		check?: (wc: unknown, permission: string, origin: string) => boolean;
	} = {};
	let beforeSendHeaders: ((details: Record<string, unknown>, callback: (value: { requestHeaders: Record<string, string> }) => void) => void) | null = null;
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true, name: "LearnHarness", setName() {},
		getPath: () => "/fixture/user-data", setPath() {},
		requestSingleInstanceLock: () => false, quit() {}, exit: (code: number) => exits.push(code),
		whenReady: async () => {},
	});
	class FakeWindow extends EventEmitter {
		webContents = Object.assign(new EventEmitter(), {
			id: 11,
			mainFrame: { url: "app://lh/" },
			setWindowOpenHandler() {}, send() {},
			getZoomFactor: () => 1, setZoomFactor() {}, setBackgroundThrottling() {},
			isDestroyed: () => false, isLoadingMainFrame: () => false,
		});
		constructor(opts: Record<string, unknown>) { super(); options.push(opts); windows.push(this); }
		loadURL(url: string) { urls.push(url); }
		isDestroyed() { return false; }
		setBackgroundColor() {}
		setTitleBarOverlay() {}
		show() {}
		isMinimized() { return false; }
		static getAllWindows() { return windows.filter((win) => !win.isDestroyed()); }
		static fromWebContents(contents: unknown) { return windows.find((win) => win.webContents === contents) ?? null; }
	}
	let spawns = 0;
	let requests = 0;
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return {
				app,
				BrowserWindow: FakeWindow,
				nativeTheme: {}, powerMonitor: { isOnBatteryPower: () => false, on() {} },
				Menu: { buildFromTemplate: (value: unknown) => value, setApplicationMenu() {} },
				ipcMain: { on() {}, handle() {} },
				shell: { openExternal: (target: string) => { external.push(target); return Promise.resolve(); } },
				session: { defaultSession: {
					webRequest: {
						onBeforeSendHeaders(_filter: unknown, handler: NonNullable<typeof beforeSendHeaders>) {
							beforeSendHeaders = handler;
						},
					},
					setPermissionRequestHandler(handler: typeof permissions.request) { permissions.request = handler; },
					setPermissionCheckHandler(handler: typeof permissions.check) { permissions.check = handler; },
				} },
			};
			if (id === "node:child_process") return { spawn: () => { spawns++; return new EventEmitter(); } };
			if (id === "node:http") return { get: () => { requests++; return Object.assign(new EventEmitter(), { destroy() {} }); } };
			if (id === "node:fs") return { ...mainRequire(id), readFileSync: () => "{}", mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, existsSync: () => false };
			if (id === "./appearance-chrome.cjs") return { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#050505" }) };
			if (id === "./chatgpt.cjs") return { createChatGPT: () => ({ close() {}, pause() {}, resume() {} }), fileStore: () => ({}) };
			if (id === "./subscriptions.cjs") return { createSubscriptions: () => ({ ready: Promise.resolve(), pause() {}, resume() {}, close() {} }), loadSubscriptionSDK: () => ({}) };
			if (id === "./chatgpt-ipc.cjs") return { attachChatGPTChild: () => ({ send() {}, dispose() {} }) };
			if (id === "./subscription-ipc.cjs") return { attachSubscriptionChild: () => ({ send() {}, dispose() {} }) };
			if (id === "./main-log.cjs") return { createLogger: () => (line: string) => logs.push(line) };
			return mainRequire(id);
		},
		process: Object.assign(new EventEmitter(), {
			platform: "darwin", argv: [], env: {}, on() {},
			execPath: "/fixture/electron", resourcesPath: "/fixture/resources",
		}),
		console: { log: (line: string) => logs.push(line), error() {} },
		__dirname: dirname(mainFile), URL, AbortController, AbortSignal,
		setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
	});
	runInContext(mainSource, context, { filename: mainFile });
	const done = runInContext("main()", context) as Promise<void>;
	return { app, logs, exits, urls, options, windows, external, permissions, done,
		get beforeSendHeaders() { return beforeSendHeaders; },
		get spawns() { return spawns; }, get requests() { return requests; } };
}

describe("desktop window and menu lifecycle", () => {
	it("second-instance/activate focus a window and reopen one when macOS has none", async () => {
		const f = fixture();
		await f.start();
		f.windows.length = 0;
		f.run("focusOrReopenWindow()");
		assert.equal(f.windows.length, 1, "a second launch never lands in a blank app");

		const win = f.windows[0]!;
		win.minimized = true;
		f.run("focusOrReopenWindow()");
		assert.equal(win.minimized, false);
		assert.equal(win.focused, true);
		assert.equal(f.windows.length, 1, "an existing window is reused, not duplicated");
	});

	it("native zoom menu reopens a window on macOS instead of zooming a missing webContents", async () => {
		const f = fixture();
		await f.start();
		f.windows.length = 0;

		f.menuClick("Zoom In");
		assert.equal(f.windows.length, 1);
		const zoomed = f.windows[0]!;
		assert.ok(zoomed.webContents.messages.some(m => m.channel === "lh:zoom" && m.value === 1.1));
		assert.equal(zoomed.webContents.zoom, 1.1);

		f.menuClick("Actual Size");
		assert.equal(zoomed.webContents.zoom, 1);
		f.menuClick("Zoom Out");
		assert.equal(zoomed.webContents.zoom, 0.9);
		assert.equal(f.windows.length, 1);
	});
});

describe("mutating IPC trust", () => {
	it("only the owned app main frame may quit-and-install", async () => {
		const f = fixture();
		await f.start();
		f.run("serverProcess = fixtureChild");
		f.fire("lh:update-install", f.event());
		assert.deepEqual(f.order, ["SIGTERM", "install"]);

		const win = f.windows[0]!;
		const foreignFrame = { sender: win.webContents, senderFrame: { url: win.webContents.mainFrame.url } };
		for (const event of [foreignFrame, { sender: f.window().webContents, senderFrame: win.webContents.mainFrame }]) {
			f.run("serverProcess = fixtureChild");
			f.fire("lh:update-install", event);
			assert.deepEqual(f.order, ["SIGTERM", "install"], "an untrusted frame cannot kill the server or install");
		}
		assert.ok(f.logLines.some(line => line.includes("update install rejected: untrusted sender")));
	});

	it("only the owned app main frame may resize the window", async () => {
		const f = fixture();
		await f.start();
		const win = f.windows[0]!;
		win.bounds.width = 800;
		f.fire("lh:expand-window", f.event());
		assert.equal(win.bounds.width, 928);

		win.bounds.width = 800;
		f.fire("lh:expand-window", { sender: win.webContents, senderFrame: { url: win.webContents.mainFrame.url } });
		assert.equal(win.bounds.width, 800, "a subframe cannot resize the app window");
	});
});

describe("packaged serverless startup", () => {
	it("loads app://lh/ with no spawned server, port or readiness poll", async () => {
		const f = packagedBoot();
		await f.done;
		assert.deepEqual(f.exits, []);
		assert.equal(f.spawns, 0, "no standalone server process");
		assert.equal(f.requests, 0, "no readiness poll");
		assert.deepEqual(f.urls, ["app://lh/"]);
		assert.ok(f.logs.some(line => line.includes("backend:")));
	});

	it("keeps the window hidden until ready-to-show, with no splash", async () => {
		const f = packagedBoot();
		await f.done;
		assert.equal(f.options[0]?.show, false);
		assert.deepEqual(f.urls, ["app://lh/"]);
		assert.ok(!f.urls.some(url => url.startsWith("data:")), "no splash navigation");
	});
});

describe("app:// origin trust in the packaged shell", () => {
	it("injects the capability only on the owned app main frame's API requests with Origin: null", async () => {
		const f = packagedBoot();
		await f.done;
		const inject = f.beforeSendHeaders;
		assert.ok(inject, "onBeforeSendHeaders is installed in packaged mode");
		const win = f.windows[0]!;
		const contents = win.webContents as unknown as { id: number; mainFrame: { url: string } };
		const details = {
			url: "app://lh/api/settings", webContentsId: contents.id, webContents: contents,
			frame: contents.mainFrame, initiatorOrigin: "null", requestHeaders: { Accept: "application/json" },
		};
		const headersFor = (mutation: Record<string, unknown> = {}) => new Promise<Record<string, string>>((resolve) => {
			inject({ ...details, ...mutation }, (value) => resolve(value.requestHeaders));
		});
		const granted = await headersFor();
		assert.equal(typeof granted["x-learnharness-desktop"], "string");
		assert.ok(granted["x-learnharness-desktop"]!.length >= 64);
		for (const mutation of [
			{ initiatorOrigin: "app://evil" },
			{ url: "app://evil/api/settings" },
			{ url: "app://lh/chat/new" },
			{ frame: { url: "app://lh/settings" } },
			{ webContentsId: 999 },
		]) {
			assert.equal((await headersFor(mutation))["x-learnharness-desktop"], undefined, JSON.stringify(mutation));
		}
	});

	it("grants permissions and in-app navigation at the app scheme, not at literal URL.origin", async () => {
		const f = packagedBoot();
		await f.done;
		const win = f.windows[0]!;
		const contents = win.webContents as unknown as { id: number; mainFrame: { url: string } };
		assert.ok(f.permissions.request && f.permissions.check);
		let granted = false;
		f.permissions.request(contents, "media", (value) => { granted = value; }, { requestingUrl: "app://lh/chat/new" });
		assert.equal(granted, true, "Origin: null from the owned app window is the app origin");
		assert.equal(f.permissions.check(contents, "clipboard-sanitized-write", "null"), true);
		assert.equal(f.permissions.check(null, "media", "null"), false, "an unowned null origin gains nothing");
		assert.equal(f.permissions.check(contents, "media", "https://thirdparty.invalid"), false);

		let prevented = false;
		const event = { preventDefault() { prevented = true; } };
		win.webContents.emit("will-navigate", event, "app://lh/subjects/physics");
		assert.equal(prevented, false, "in-app app:// navigation is allowed");
		win.webContents.emit("will-navigate", event, "https://thirdparty.invalid/");
		assert.equal(prevented, true, "external navigation still opens outside the app");
		assert.deepEqual(f.external, ["https://thirdparty.invalid/"]);
		assert.equal(contents.mainFrame.url, "app://lh/", "never mutate the owned main frame in the fixture");
	});
});
