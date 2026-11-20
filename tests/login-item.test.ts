/** Native login-item IPC with a fake Electron app/filesystem (no OS login
 * item is read or written, no server, window, timer or updater download). */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, it } from "node:test";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

function fixture({ platform = "darwin" } = {}) {
	const settings = JSON.stringify({ version: 1, general: { autoUpdate: true } });
	const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const windows: FakeWindow[] = [];
	const loginCalls: object[] = [];
	const writes: string[] = [];
	const logLines: string[] = [];
	let openAtLogin = false;
	let mirrorSet = true;
	class FakeUpdater extends EventEmitter {
		autoDownload = false;
		autoInstallOnAppQuit = false;
		checkForUpdates() { return Promise.resolve({ updateInfo: { version: "0.3.7" } }); }
		quitAndInstall() {}
	}
	const updater = new FakeUpdater();
	class FakeWebContents extends EventEmitter {
		mainFrame = { url: "http://127.0.0.1:9000/" };
		messages: { channel: string; value: unknown }[] = [];
		loading = false;
		send(channel: string, value: unknown) { this.messages.push({ channel, value }); }
		isLoadingMainFrame() { return this.loading; }
		setWindowOpenHandler() {}
		getZoomFactor() { return 1; }
	}
	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		constructor() { super(); windows.push(this); }
		loadURL() { this.webContents.loading = true; }
		isMinimized() { return false; }
		restore() {}
		focus() {}
		show() {}
		getBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
		setBounds() {}
		static getAllWindows() { return windows; }
		static fromWebContents(contents: FakeWebContents) { return windows.find(win => win.webContents === contents); }
	}
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true,
		name: "LearnHarness",
		setName() {},
		getPath: () => "/fixture/custom-user-data",
		setPath() {},
		requestSingleInstanceLock: () => false,
		quit() {},
		whenReady: async () => {},
		getLoginItemSettings: () => ({ openAtLogin }),
		setLoginItemSettings: (value: object) => {
			loginCalls.push(JSON.parse(JSON.stringify(value)));
			if (mirrorSet) openAtLogin = (value as { openAtLogin: boolean }).openAtLogin;
		},
	});
	const electron = {
		app, BrowserWindow: FakeWindow,
		Menu: { buildFromTemplate: (value: unknown) => value, setApplicationMenu() {} },
		ipcMain: { on() {}, handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handles.set(channel, fn) },
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
			if (id === "electron-updater") return { autoUpdater: updater };
			if (id === "node:fs") return {
				readFileSync: () => settings,
				mkdirSync() {}, appendFileSync: (_file: string, line: string) => logLines.push(line),
				writeFileSync: (file: string) => writes.push(file), existsSync: () => false,
			};
			return mainRequire(id);
		},
		process: { argv: [], env: { LH_DEV_URL: "http://127.0.0.1:9000" }, platform, on() {} },
		__dirname: path.dirname(mainFile), URL, AbortController,
		setInterval() { return 0; }, setTimeout() {},
	});
	runInContext(mainSource, context, { filename: mainFile });
	const run = (code: string) => runInContext(code, context);
	return {
		run, handles, windows, loginCalls, writes, logLines,
		start: async () => { await run("main()"); },
		event: () => {
			const sender = windows[0]!.webContents;
			return { sender, senderFrame: sender.mainFrame };
		},
		native: (value: boolean) => { openAtLogin = value; },
		noMirror: () => { mirrorSet = false; },
		get: (event: unknown) => handles.get("lh:login-item:get")!(event),
		set: (event: unknown, value: unknown) => handles.get("lh:login-item:set")!(event, value),
	};
}

describe("native Open at login IPC", () => {
	it("get reads the native state without writing, and boot never mutates it", async () => {
		const f = fixture(); await f.start();
		const event = f.event();
		assert.deepEqual(f.loginCalls, []);
		assert.ok(!f.logLines.some(line => line.includes("login item:")));
		f.native(true); assert.equal(f.get(event), true);
		f.native(false); assert.equal(f.get(event), false);
		assert.deepEqual(f.loginCalls, []);
		assert.deepEqual(f.writes, []);
	});

	it("set(true)/set(false) call native once with exactly {openAtLogin}, log, and return the read-back value", async () => {
		const f = fixture(); await f.start();
		const event = f.event();
		assert.equal(f.set(event, true), true);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }]);
		assert.ok(f.logLines.some(line => line.includes("login item: on")));
		assert.equal(f.set(event, false), false);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }, { openAtLogin: false }]);
		assert.ok(f.logLines.some(line => line.includes("login item: off")));
		assert.deepEqual(f.writes, []);
	});

	it("set returns the value read back from the OS, not the argument echoed", async () => {
		const f = fixture(); await f.start();
		f.noMirror(); f.native(false);
		assert.equal(f.set(f.event(), true), false);
		assert.deepEqual(f.loginCalls, [{ openAtLogin: true }]);
	});

	for (const value of [undefined, null, "true", 1, {}, ["yes"]]) {
		it(`a non-boolean (${JSON.stringify(value)}) is rejected with no native call`, async () => {
			const f = fixture(); await f.start();
			assert.throws(() => f.set(f.event(), value), /Invalid login-item setting\./);
			assert.deepEqual(f.loginCalls, []);
		});
	}

	it("untrusted senders throw on both handlers and never touch the native login item", async () => {
		const f = fixture(); await f.start();
		const sender = f.windows[0]!.webContents;
		for (const bad of [
			{ sender: {}, senderFrame: sender.mainFrame },
			{ sender, senderFrame: { url: sender.mainFrame.url } },
		]) {
			assert.throws(() => f.get(bad), /Untrusted/);
			assert.throws(() => f.set(bad, true), /Untrusted/);
		}
		const event = f.event();
		sender.mainFrame.url = "https://untrusted.invalid/";
		assert.throws(() => f.get(event), /Untrusted/);
		assert.throws(() => f.set(event, true), /Untrusted/);
		assert.deepEqual(f.loginCalls, []);
	});

	it("on Linux get returns false and set is a no-op returning false, writing nothing", async () => {
		const f = fixture({ platform: "linux" }); await f.start();
		f.native(true);
		assert.equal(f.get(f.event()), false);
		assert.equal(f.set(f.event(), true), false);
		assert.deepEqual(f.loginCalls, []);
		assert.deepEqual(f.writes, []);
		assert.ok(!f.logLines.some(line => line.includes("login item:")));
	});
});
