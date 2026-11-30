/**
 * smoke-server.mjs — payload gate for the serverless backend.
 *
 * The old gate booted .next/standalone and probed it over HTTP. There is no
 * server now, so the gate imports the exact bundle Electron's utility process
 * loads and dispatches real Requests through it: a health-style read, the
 * settings record, and a streaming (SSE) route, with a throwaway LH_DATA_DIR
 * and an empty auth file. It also proves the desktop gate refuses a request
 * without the capability header. Any mismatch fails before electron-builder.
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

if (!fs.existsSync(BUNDLE)) {
	console.error("[smoke-server] backend bundle missing — run scripts/gen-api-routes.mjs + scripts/build-backend.mjs first.");
	process.exit(1);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-backend-"));
const secret = "b".repeat(64);
process.env.NODE_ENV = "production";
process.env.LH_DATA_DIR = path.join(home, "data");
process.env.LH_AUTH_FILE = path.join(home, "auth.json");
process.env.LH_DESKTOP_SERVER = "1";
process.env.LH_DESKTOP_API_SECRET = secret;
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n", "utf8");

function request(route, headers = {}) {
	return new Request(`app://lh${route}`, { headers: { [HEADER]: secret, ...headers } });
}

async function expect(route, status, headers = {}) {
	const response = await dispatch(request(route, headers));
	if (response.status !== status) throw new Error(`GET ${route} → ${response.status} (expected ${status})`);
	console.log(`[smoke-server] GET ${route} → ${status}`);
	return response;
}

let dispatch;
try {
	({ dispatch } = await import(pathToFileURL(BUNDLE).href));

	// 1) Health-style read: today's board is the cheapest real handler.
	const health = await expect("/api/today", 200);
	const body = await health.text();
	if (!body.startsWith("{")) throw new Error("health response is not JSON");

	// 2) Settings GET — the canonical read that used to fail on trace gaps.
	const settings = await expect("/api/settings", 200);
	if (!Object.hasOwn(await settings.json(), "settings")) throw new Error("settings payload missing");

	// 3) Streaming route: /api/events is a real SSE ReadableStream. Its first
	//    frame is a 25s heartbeat, so prove the stream is live and cancel it.
	const stream = await expect("/api/events", 200);
	if (!stream.headers.get("content-type")?.startsWith("text/event-stream")) throw new Error("stream content-type is not SSE");
	if (typeof stream.body?.getReader !== "function") throw new Error("SSE response has no ReadableStream body");
	const reader = stream.body.getReader();
	const first = await Promise.race([
		reader.read(),
		new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 1000)),
	]);
	await reader.cancel();
	if (!first.timeout && first.value && !(first.value instanceof Uint8Array)) throw new Error("SSE chunk is not bytes");
	console.log("[smoke-server] streaming SSE body OK");

	// 4) The desktop gate still refuses a request without the capability.
	await expect("/api/settings", 403, { [HEADER]: "" });
	console.log("[smoke-server] smoke passed — the in-process backend boots and serves");
} catch (error) {
	console.error(`[smoke-server] FAIL: ${error.message}`);
	process.exitCode = 1;
} finally {
	fs.rmSync(home, { recursive: true, force: true });
}
