/** Shared fake-Electron VM fixture for main.cjs. Every shell/bridge test
 *  drives the real source in a VM with these fakes, so a change to how main.cjs
 *  boots, wires IPC or touches the filesystem only needs to be reflected here
 *  once. Nothing OS-level (app, window, timer, updater download) actually runs. */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

export function createElectronFixture({
	platform = "darwin", packaged = true, updaterMissing = false, powerMonitorMissing = false,
}: { platform?: string; packaged?: boolean; updaterMissing?: boolean; powerMonitorMissing?: boolean } = {}) {
	let settings: string | Error = JSON.stringify({ version: 1, general: { autoUpdate: true } });
	const settingsReads: string[] = [];
	const order: string[] = [];
	const intervals: { callback: () => void; delay: number }[] = [];
	const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const windows: FakeWindow[] = [];
	const loginCalls: object[] = [];
	const writes: string[] = [];
	/** T24: power-state signal writes are internal, not user records — kept
	 *  apart so existing "no settings write" assertions stay meaningful. */
	const powerWrites: { file: string; text: string }[] = [];
	const logLines: string[] = [];
	let openAtLogin = false;
	let mirrorSet = true;
	let enumerationFails = false;
	let userData = "/fixture/custom-user-data";
	let menu: { submenu?: { label?: string; click?: () => void }[] }[] = [];

	class FakeUpdater extends EventEmitter {
		checks = 0;
		autoDownload = false;
		autoInstallOnAppQuit = false;
		result: object | null = { updateInfo: { version: "0.3.7" } };
		failure: Error | null = null;
		checkForUpdates() {
			this.checks++;
			this.emit("checking-for-update");
			if (this.failure) return Promise.reject(this.failure);
			if (this.result) this.emit("update-not-available", { version: "0.3.7" });
			return Promise.resolve(this.result);
		}
		quitAndInstall() { order.push("install"); }
	}
	const updater = new FakeUpdater();

	class FakePowerMonitor extends EventEmitter {
		onBattery = false;
		isOnBatteryPower() { return this.onBattery; }
	}
	const powerMonitor = new FakePowerMonitor();

	class FakeWebContents extends EventEmitter {
		mainFrame = { url: "http://127.0.0.1:9000/" };
		messages: { channel: string; value: unknown }[] = [];
		loading = false;
		fails = false;
		send(channel: string, value: unknown) {
			if (this.fails) throw new Error("window destroyed");
			this.messages.push({ channel, value: JSON.parse(JSON.stringify(value)) });
		}
		isLoadingMainFrame() { return this.loading; }
		setWindowOpenHandler() {}
		getZoomFactor() { return 1; }
	}
	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		minimized = false;
		focused = false;
		constructor() { super(); windows.push(this); }
		loadURL() { this.webContents.loading = true; }
		isMinimized() { return this.minimized; }
		restore() { this.minimized = false; }
		focus() { this.focused = true; }
		show() {}
		getBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
		setBounds() {}
		static getAllWindows() {
			if (enumerationFails) throw new Error("window enumeration failed");
			return windows;
		}
		static fromWebContents(contents: FakeWebContents) { return windows.find(win => win.webContents === contents); }
	}
	const app = Object.assign(new EventEmitter(), {
		isPackaged: packaged,
		name: "LearnHarness",
		setName() {},
		getPath: () => userData,
		setPath: (_: string, value: string) => { userData = value; },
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
		...(powerMonitorMissing ? {} : { powerMonitor }),
		Menu: {
			buildFromTemplate: (value: typeof menu) => value,
			setApplicationMenu: (value: typeof menu) => { menu = value; },
		},
		ipcMain: {
			on() {},
			handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handles.set(channel, fn),
		},
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			// The actual dev readiness helper is tested separately; keep this
			// updater shell fixture entirely offline and already ready.
			if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
			if (id === "electron-updater") {
				if (updaterMissing) throw new Error("missing updater");
				return { autoUpdater: updater };
			}
			if (id === "node:fs") return {
				readFileSync: (file: string) => {
					settingsReads.push(file);
					if (settings instanceof Error) throw settings;
					return settings;
				},
				mkdirSync() {},
				appendFileSync: (_file: string, line: string) => logLines.push(line),
				writeFileSync: (file: string, text?: string) => {
					if (file.endsWith("power-state.json")) powerWrites.push({ file, text: String(text) });
					else writes.push(file);
				},
				existsSync: () => false,
			};
			return mainRequire(id);
		},
		process: { argv: [], env: { LH_DEV_URL: "http://127.0.0.1:9000" }, platform, on() {} },
		__dirname: path.dirname(mainFile), URL, AbortController,
		setInterval: (callback: () => void, delay: number) => intervals.push({ callback, delay }),
		setTimeout() {},
		fixtureChild: { kill: (signal: string) => order.push(signal) },
	});
	runInContext(mainSource, context, { filename: mainFile });
	const run = (code: string) => runInContext(code, context);
	return {
		run, updater, windows, intervals, handles, settingsReads, order, app,
		loginCalls, writes, powerWrites, logLines, powerMonitor,
		setSettings: (value: unknown) => { settings = JSON.stringify(value); },
		setSettingsFailure: (value: string | Error) => { settings = value; },
		setEnumerationFailure: (value: boolean) => { enumerationFails = value; },
		window: () => new FakeWindow(),
		state: () => JSON.parse(JSON.stringify(run("updateState"))),
		check: async (manual = false) => {
			run(`checkForUpdates({ manual: ${manual} })`);
			await Promise.resolve(); await Promise.resolve();
		},
		menuCheck: () => menu[0]!.submenu!.find(item => item.label === "Check for Updates…")!.click!(),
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
