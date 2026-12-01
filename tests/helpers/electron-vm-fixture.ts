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
	stubCredentialHubs = false,
}: {
	platform?: string; packaged?: boolean; updaterMissing?: boolean; powerMonitorMissing?: boolean;
	stubCredentialHubs?: boolean;
} = {}) {
	let settings: string | Error = JSON.stringify({ version: 1, general: { autoUpdate: true } });
	const settingsReads: string[] = [];
	const order: string[] = [];
	const intervals: { callback: () => void; delay: number }[] = [];
	const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	/** Fire-and-forget IPC ("lh:update-install", "lh:expand-window", …) is
	 *  registered with ipcMain.on, not handle — capture both in one fixture. */
	const listeners = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const windows: FakeWindow[] = [];
	const exits: number[] = [];
	const loginCalls: object[] = [];
	const writes: string[] = [];
	/** T24: power-state signal writes are internal, not user records — kept
	 *  apart so existing "no settings write" assertions stay meaningful. */
	const powerWrites: { file: string; text: string }[] = [];
	const logLines: string[] = [];
	/** Opt-in seam: capture the shell's credential-hub onChange callbacks so a
	 *  test can fire a real state change without signing into an OS browser. */
	const credentialChanges: Record<string, (value: unknown) => void> = {};
	let feedConfig: { provider: string; owner: string; repo: string } | Error = { provider: "github", owner: "idklol22", repo: "StudyHarness" };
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
		send(channel: string, value?: unknown) {
			if (this.fails) throw new Error("window destroyed");
			this.messages.push({ channel, value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) });
		}
		isLoadingMainFrame() { return this.loading; }
		setWindowOpenHandler() {}
		zoom = 1;
		setZoomFactor(factor: number) { this.zoom = factor; }
		getZoomFactor() { return this.zoom; }
	}
	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		minimized = false;
		focused = false;
		constructor() { super(); windows.push(this); }
		// Mirror the real window's post-load paint event so post-paint boot
		// work (power monitor, updater, credential hubs) runs in fixtures.
		loadURL() { this.webContents.loading = true; queueMicrotask(() => this.emit("ready-to-show")); }
		isMinimized() { return this.minimized; }
		restore() { this.minimized = false; }
		focus() { this.focused = true; }
		show() {}
		bounds = { x: 0, y: 0, width: 1280, height: 800 };
		getBounds() { return { ...this.bounds }; }
		setBounds(next: Partial<typeof this.bounds>) { Object.assign(this.bounds, next); }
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
		exit: (code: number) => exits.push(code),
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
			on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => listeners.set(channel, fn),
			handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handles.set(channel, fn),
		},
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: {
			setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
			webRequest: { onBeforeSendHeaders() {} },
		} },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			// The actual dev readiness helper is tested separately; keep this
			// updater shell fixture entirely offline and already ready.
			if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
			if (stubCredentialHubs && id === "./chatgpt.cjs") return {
				createChatGPT: (options: { onChange: (value: unknown) => void }) => {
					credentialChanges.chatgpt = options.onChange;
					return { close() {}, pause() {}, resume() {} };
				},
				fileStore: () => ({}),
			};
			if (stubCredentialHubs && id === "./subscriptions.cjs") return {
				createSubscriptions: (options: { onChange: (value: unknown) => void }) => {
					credentialChanges.subscriptions = options.onChange;
					return { ready: Promise.resolve(), close() {}, pause() {}, resume() {} };
				},
				loadSubscriptionSDK: () => ({}),
			};
			if (id === "electron-updater") {
				if (updaterMissing) throw new Error("missing updater");
				return { autoUpdater: updater };
			}
			if (id === "node:fs") return {
				readFileSync: (file: string) => {
					if (file.endsWith("app-update.yml")) {
						if (feedConfig instanceof Error) throw feedConfig;
						return `owner: ${feedConfig.owner}
repo: ${feedConfig.repo}
provider: ${feedConfig.provider}
`;
					}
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
			if (id === "./main-log.cjs") return { createLogger: () => (line: string) => logLines.push(line) };
			return mainRequire(id);
		},
		process: { resourcesPath: "/fixture/resources", argv: [], env: { LH_DEV_URL: "http://127.0.0.1:9000" }, platform, on() {} },
		__dirname: path.dirname(mainFile), URL, AbortController,
		setInterval: (callback: () => void, delay: number) => intervals.push({ callback, delay }),
		setTimeout,
		fixtureChild: { kill: (signal: string) => order.push(signal) },
	});
	runInContext(mainSource, context, { filename: mainFile });
	const run = (code: string) => runInContext(code, context);
	return {
		run, updater, windows, intervals, handles, listeners, exits, settingsReads, order, app,
		loginCalls, writes, powerWrites, logLines, powerMonitor,
		setSettings: (value: unknown) => { settings = JSON.stringify(value); },
		setFeedConfig: (value: { provider: string; owner: string; repo: string } | Error) => { feedConfig = value; },
		setSettingsFailure: (value: string | Error) => { settings = value; },
		setEnumerationFailure: (value: boolean) => { enumerationFails = value; },
		window: () => new FakeWindow(),
		state: () => JSON.parse(JSON.stringify(run("updateState"))),
		check: async (manual = false) => {
			await run(`checkForUpdates({ manual: ${manual} })`);
			await Promise.resolve(); await Promise.resolve();
		},
		menuCheck: () => menu[0]!.submenu!.find(item => item.label === "Check for Updates…")!.click!(),
		menuClick: (label: string, group = 2) => menu[group]!.submenu!.find(item => item.label === label)!.click!(),
		fire: (channel: string, event: unknown, ...args: unknown[]) => listeners.get(channel)!(event, ...args),
		// Deferred boot work runs a macrotask after first paint; let it settle.
		start: async () => { await run("main()"); await new Promise(resolve => setTimeout(resolve, 5)); },
		event: () => {
			const sender = windows[0]!.webContents;
			return { sender, senderFrame: sender.mainFrame };
		},
		native: (value: boolean) => { openAtLogin = value; },
		noMirror: () => { mirrorSet = false; },
		get: (event: unknown) => handles.get("lh:login-item:get")!(event),
		set: (event: unknown, value: unknown) => handles.get("lh:login-item:set")!(event, value),
		change: (name: "chatgpt" | "subscriptions") => credentialChanges[name]!,
	};
}
