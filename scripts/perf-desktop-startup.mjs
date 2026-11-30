/**
 * perf-desktop-startup.mjs — cold-start measurement for the serverless path.
 *
 * Offline and deterministic: imports the exact backend bundle the utility
 * process loads (with a throwaway data dir), times the cold import and the
 * first real API request, and reports the shipped payload sizes. `out/` is
 * lane CB's static export and is measured when present.
 *
 *   node scripts/perf-desktop-startup.mjs
 *   LH_PERF_SIZE_PATH=<install-dir> node scripts/perf-desktop-startup.mjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const BUNDLE = path.join(ROOT, "electron", "backend", "dist", "dispatch.mjs");
const require = createRequire(import.meta.url);
const { HEADER } = require(path.join(ROOT, "electron", "desktop-api.cjs"));
const protocol = require(path.join(ROOT, "electron", "backend", "app-protocol.cjs"));
const { bridge } = require(path.join(ROOT, "electron", "backend", "bridge.cjs"));

function directorySize(directory) {
	let bytes = 0;
	const walk = (current) => {
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const target = path.join(current, entry.name);
			if (entry.isDirectory()) walk(target);
			else if (entry.isFile()) bytes += fs.statSync(target).size;
		}
	};
	walk(directory);
	return bytes;
}

const ms = (start) => Number(process.hrtime.bigint() - start) / 1e6;
if (!fs.existsSync(BUNDLE)) {
	console.error("[perf] backend bundle missing — run scripts/build-backend.mjs first.");
	process.exit(1);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-perf-backend-"));
process.env.LH_DATA_DIR = path.join(home, "data");
process.env.LH_AUTH_FILE = path.join(home, "auth.json");
process.env.LH_DESKTOP_SERVER = "1";
process.env.LH_DESKTOP_API_SECRET = "c".repeat(64);
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n", "utf8");

const start = process.hrtime.bigint();
const { dispatch } = await import(pathToFileURL(BUNDLE).href);
const importMs = ms(start);

const requestStart = process.hrtime.bigint();
const response = await dispatch(new Request("app://lh/api/settings", { headers: { [HEADER]: process.env.LH_DESKTOP_API_SECRET } }));
await response.arrayBuffer();
const firstRequestMs = ms(requestStart);

// The renderer's first paint comes from CB's export through protocol.handle,
// not from a server. Measure that path on the same machine as the bundle.
const outDir = path.join(ROOT, "out");
if (fs.existsSync(path.join(outDir, "index.html"))) {
	protocol.configureStaticDir(outDir);
	const url = new URL("app://lh/");
	const paintStart = process.hrtime.bigint();
	const shell = protocol.serveFile(new Request(url), url);
	await shell.arrayBuffer();
	console.log(`first shell HTML (app://lh/ → out/index.html): ${ms(paintStart).toFixed(1)} ms (status ${shell.status})`);
} else {
	console.log("first shell HTML: out/index.html missing — run npm run build:static first");
}

// First API through the SAME MessagePort bridge the utility process uses,
// rather than a bare dispatch() call: this is what the UI actually waits on.
const bridgeStart = process.hrtime.bigint();
let bridgedStatus = 0;
await bridge(dispatch, {
	id: 1, method: "GET", url: "app://lh/api/settings", headers: [[HEADER, process.env.LH_DESKTOP_API_SECRET]],
}, { postMessage(message) { if (message.type === "meta") bridgedStatus = message.status; } });
console.log(`first API via MessagePort bridge (/api/settings): ${ms(bridgeStart).toFixed(1)} ms (status ${bridgedStatus})`);

console.log(`cold backend import: ${importMs.toFixed(1)} ms`);
console.log(`first API response (/api/settings): ${firstRequestMs.toFixed(1)} ms (status ${response.status})`);
const backendBytes = directorySize(path.dirname(BUNDLE));
console.log(`backend payload: ${backendBytes} bytes (${(backendBytes / 1024 / 1024).toFixed(1)} MiB)`);
if (fs.existsSync(path.join(ROOT, "out"))) {
	const staticBytes = directorySize(path.join(ROOT, "out"));
	console.log(`static export payload: ${staticBytes} bytes (${(staticBytes / 1024 / 1024).toFixed(1)} MiB)`);
}
if (process.env.LH_PERF_SIZE_PATH && fs.existsSync(process.env.LH_PERF_SIZE_PATH)) {
	const bytes = directorySize(process.env.LH_PERF_SIZE_PATH);
	console.log(`installed size [${process.env.LH_PERF_SIZE_PATH}]: ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(1)} MiB)`);
}
fs.rmSync(home, { recursive: true, force: true });
