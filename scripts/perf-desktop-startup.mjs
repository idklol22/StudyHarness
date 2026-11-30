/**
 * perf-desktop-startup.mjs — timestamp the Electron shell's real boot path.
 *
 * Two modes:
 *   LH_PERF_APP=/path/to/Installed.exe node scripts/perf-desktop-startup.mjs
 *       Launches a packaged Electron app (or a repo checkout, see below) with
 *       LH_PERF=1 and parses the "[lh perf] <milestone> <ms>ms" lines the
 *       shell prints. Set LH_DEV_URL to measure the external-dev path too.
 *       LH_PERF_SIZE_PATH=<install dir> additionally reports its byte size.
 *
 *   node scripts/perf-desktop-startup.mjs
 *       Offline mode: drives the REAL electron/main.cjs in a VM with a stub
 *       Electron process, child server and HTTP endpoint. It measures the
 *       orchestration itself (boot order, readiness signal, paint, warm-up)
 *       without needing a built .next/standalone, a display or an installer —
 *       useful on a dev checkout and in CI.
 *
 * Both modes print the same milestone table. The shell exposes the raw marks
 * as `perfMarks` in its main process; nothing is logged unless LH_PERF is set.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAIN = process.env.LH_PERF_MAIN ? path.resolve(process.env.LH_PERF_MAIN) : path.join(ROOT, "electron", "main.cjs");
// Approximate the OLD orchestration in the offline harness: suppress the
// child's stdout "listening" line so the shell falls back to its bounded 200ms
// poll. This is NOT a pre-T165 packaged build — it only models the readiness
// path; real packaged numbers need LH_PERF_APP against an installed app.
const NO_SIGNAL = process.env.LH_PERF_NO_SIGNAL === "1";
const ORDER = [
	"process-start", "app-ready", "window-created", "server-spawned",
	"server-listening", "first-paint", "did-finish-load", "first-interactive-route",
];

function table(marks, label) {
	const byName = new Map(marks.map(m => [m.name, m.ms]));
	console.log(`\nDesktop startup (${label})`);
	console.log("milestone".padEnd(26) + "t (ms)".padStart(9) + "delta (ms)".padStart(13));
	console.log("-".repeat(48));
	let previous = 0;
	for (const name of ORDER) {
		const ms = byName.get(name);
		console.log(name.padEnd(26) + String(ms ?? "-").padStart(9) + (ms === undefined ? "-".padStart(13) : String(ms - previous).padStart(13)));
		if (ms !== undefined) previous = ms;
	}
	const missing = marks.filter(m => !ORDER.includes(m.name));
	for (const mark of missing) console.log(mark.name.padEnd(26) + String(mark.ms).padStart(9));
	console.log("-".repeat(48));
	console.log(`total to interactive route: ${byName.get("first-interactive-route") ?? "n/a"} ms`);
	return byName;
}

function directorySize(directory) {
	let bytes = 0;
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const target = path.join(directory, entry.name);
		bytes += entry.isDirectory() ? directorySize(target) : fs.statSync(target).size;
	}
	return bytes;
}

/** Real Electron: launch the installed app (or `electron .` for a checkout)
 *  and read the same marks the shell prints to stdout. */
async function runApp(appPath) {
	const isDirectory = fs.existsSync(appPath) && fs.statSync(appPath).isDirectory();
	const command = isDirectory ? path.join(ROOT, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron") : appPath;
	const args = isDirectory ? [appPath] : [];
	const child = spawn(command, args, {
		cwd: isDirectory ? appPath : ROOT,
		env: { ...process.env, LH_PERF: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	child.stdout.on("data", chunk => { output += chunk; process.stdout.write(chunk); });
	child.stderr.on("data", chunk => { output += chunk; process.stderr.write(chunk); });
	const timeout = setTimeout(() => child.kill(), 30_000);
	await new Promise(resolve => child.once("close", resolve));
	clearTimeout(timeout);
	const marks = [...output.matchAll(/\[lh perf\] (\S+) (\d+)ms/g)].map(([, name, ms]) => ({ name, ms: Number(ms) }));
	table(marks, `${appPath}${process.env.LH_DEV_URL ? " · dev" : " · packaged"}`);
}

/** Offline harness: main.cjs, the same stub shape the desktop tests use, and
 *  a child that prints its "listening" line after a few milliseconds. */
async function runStub() {
	const mainSource = fs.readFileSync(MAIN, "utf8");
	const mainRequire = createRequire(MAIN);
	const lines = [];
	const windows = [];
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true,
		name: "LearnHarness",
		setName() {},
		getPath: () => path.join(os.tmpdir(), "lh-perf-userdata"),
		setPath() {},
		requestSingleInstanceLock: () => true,
		quit() {},
		exit() {},
		whenReady: async () => {},
	});
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(), stderr: new EventEmitter(), connected: true,
		send(_message, callback) { callback?.(); },
		kill() { return true; },
	});
	class FakeWebContents extends EventEmitter {
		constructor(win) { super(); this.win = win; this.mainFrame = { url: "http://127.0.0.1/" }; }
		send() {}
		getZoomFactor() { return 1; }
		setZoomFactor() {}
		setBackgroundThrottling() {}
		setWindowOpenHandler() {}
		isDestroyed() { return false; }
		loadURL(url) {
			this.win.urls.push(url);
			this.mainFrame = { url };
			queueMicrotask(() => { this.emit("did-finish-load"); this.win.emit("ready-to-show"); });
			// The REAL app reports hydration through preload's IPC. A macrotask
			// lets main() finish registering its IPC handlers first.
			setTimeout(() => electron.ipcMain.emit("lh:interactive", { sender: this, senderFrame: this.mainFrame }), 0);
		}
	}
	class FakeWindow extends EventEmitter {
		constructor(options) {
			super();
			this.options = options;
			this.urls = [];
			this.webContents = new FakeWebContents(this);
			windows.push(this);
		}
		setBackgroundColor() {}
		setTitleBarOverlay() {}
		show() {}
		isDestroyed() { return false; }
		loadURL(url) { return this.webContents.loadURL(url); }
		static getAllWindows() { return windows; }
		static fromWebContents(contents) { return windows.find(win => win.webContents === contents); }
	}
	const requestHandler = () => {};
	const electron = {
		app, BrowserWindow: FakeWindow,
		powerMonitor: { isOnBatteryPower: () => false, on() {} },
		nativeTheme: { themeSource: "system" },
		Menu: { buildFromTemplate: value => value, setApplicationMenu() {} },
		ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
		session: { defaultSession: {
			webRequest: { onBeforeSendHeaders: requestHandler, onCompleted: requestHandler, onErrorOccurred: requestHandler },
			setPermissionRequestHandler: requestHandler, setPermissionCheckHandler: requestHandler,
		} },
		dialog: {}, screen: { getPrimaryDisplay: () => ({ size: { width: 1440, height: 900 }, scaleFactor: 1, id: 1 }) }, desktopCapturer: {},
	};
	// The stub server only answers once it is "up": immediately after the
	// child's listening line (new path), or after one 200ms poll retry when
	// that signal is suppressed (baseline path). This makes the before/after
	// numbers comparable instead of measuring an always-ready fake server.
	let serverUp = false;
	const http = mainRequire("node:http");
	const httpStub = {
		...http,
		get(url, optionsOrCallback, callback) {
			const reply = typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
			const request = Object.assign(new EventEmitter(), { destroy() {}, end() {} });
			queueMicrotask(() => {
				if (!serverUp) { request.emit("error", new Error("ECONNREFUSED")); return; }
				const response = Object.assign(new EventEmitter(), { statusCode: 200, resume() {} });
				reply?.(response);
				queueMicrotask(() => response.emit("end"));
			});
			return request;
		},
	};
	// No promises: log() takes its fixture fallback so the harness never does
	// real disk I/O while measuring orchestration.
	const fsStub = { ...fs, promises: undefined, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, existsSync: () => false, readFileSync: () => "{}" };
	const stubs = {
		electron,
		"node:child_process": { spawn: () => {
			if (NO_SIGNAL) setTimeout(() => { serverUp = true; }, 200);
			else setTimeout(() => { serverUp = true; child.stdout.emit("data", Buffer.from("Listening on port 41234\n")); }, 2);
			return child;
		} },
		"node:http": httpStub,
		"node:fs": fsStub,
		"./appearance-chrome.cjs": { ...mainRequire("./appearance-chrome.cjs"), readAppearance: () => ({ mode: "dark", background: "#050505" }) },
		"./dev-server-readiness.cjs": { waitForDevServer: async () => {} },
		"./chatgpt.cjs": { createChatGPT: () => ({ close() {}, pause() {}, resume() {} }), fileStore: () => ({}) },
		"./subscriptions.cjs": { createSubscriptions: () => ({ ready: Promise.resolve(), pause() {}, resume() {}, close() {} }), loadSubscriptionSDK: () => ({}) },
		// The real trusted-sender check must run for the interactive IPC.
		"./chatgpt-ipc.cjs": { ...mainRequire("./chatgpt-ipc.cjs"), attachChatGPTChild: () => ({ send() {}, dispose() {} }) },
		"./subscription-ipc.cjs": { attachSubscriptionChild: () => ({ send() {}, dispose() {} }) },
	};
	const context = createContext({
		require: id => stubs[id] ?? mainRequire(id),
		process: Object.assign(new EventEmitter(), {
			platform: process.platform, argv: [], env: { ...process.env, LH_PERF: "1" }, on() {},
			execPath: "/fixture/electron", resourcesPath: "/fixture/resources",
		}),
		console: { log: line => lines.push(String(line)), error() {} },
		__dirname: path.dirname(MAIN), AbortController, URL, Buffer,
		setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, queueMicrotask,
	});
	runInContext(mainSource, context, { filename: MAIN });
	await runInContext("main()", context);
	for (let i = 0; i < 100; i++) {
		const marks = runInContext("perfMarks", context);
		if (marks.some(mark => mark.name === "first-interactive-route")) break;
		await delay(5);
	}
	const marks = runInContext("perfMarks", context);
	table(marks, `offline VM · ${NO_SIGNAL ? "baseline poll" : "listening signal"} · ${process.env.LH_DEV_URL ? "dev" : "packaged"} layout`);
	return marks;
}

const appPath = process.env.LH_PERF_APP;
if (appPath) await runApp(appPath);
else await runStub();
if (process.env.LH_PERF_SIZE_PATH) {
	const bytes = directorySize(process.env.LH_PERF_SIZE_PATH);
	console.log(`installed size [${process.env.LH_PERF_SIZE_PATH}]: ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(1)} MiB)`);
}
