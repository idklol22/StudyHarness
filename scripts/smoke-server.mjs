/**
 * smoke-server.mjs — payload gate for the serverless backend.
 *
 * There is no server process. This gate imports the EXACT bundle Electron's
 * utility process loads, from the same cwd (dist/), and dispatches real
 * Requests through it with a throwaway LH_DATA_DIR and empty auth file:
 * health, settings, graph, models (provider surface), plugins (core-plugin
 * and demo surface), a real SSE frame, and the desktop capability gate.
 * A tiny loopback adapter also runs the old core-plugin gate over HTTP.
 */
import * as fs from "node:fs";
import { fork } from "node:child_process";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { verifyCorePlugins } from "./smoke-core-plugins.mjs";
import { createPluginSmokeFixture } from "./smoke-plugin-runtime.mjs";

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
createPluginSmokeFixture(home);
// host.cjs chdirs here, and config.ROOT is the bundle's directory: probe from
// the SAME root so cwd-relative workers/assets are covered by this gate.
process.chdir(path.dirname(BUNDLE));

const request = (route, headers = {}, method = "GET", body) => new Request(`app://lh${route}`, {
	method, headers: { [HEADER]: secret, ...headers }, body,
});

async function verifyHostBoots() {
	const bootHome = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-host-"));
	fs.mkdirSync(path.join(bootHome, "data"), { recursive: true });
	const child = fork(path.join(ROOT, "electron", "backend", "host.cjs"), [], {
		env: { ...process.env, LH_DATA_DIR: path.join(bootHome, "data") },
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	let stderr = "";
	child.stderr.on("data", (chunk) => { stderr += chunk; });
	try {
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("host.cjs did not report ready within 20s")), 20000);
			child.on("message", (m) => {
				if (m?.type === "ready") { clearTimeout(timer); resolve(); }
				else if (m?.type === "fatal") { clearTimeout(timer); reject(new Error(m.message)); }
			});
			child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`host.cjs exited (code=${code}) before ready: ${stderr.trim()}`)); });
		});
		console.log("[smoke-server] host.cjs boots and reports ready");
	} finally {
		child.removeAllListeners("exit");
		child.kill();
		fs.rmSync(bootHome, { recursive: true, force: true });
	}
}

let dispatch;
let adapter;
try {
	({ dispatch } = await import(pathToFileURL(BUNDLE).href));

	async function expect(route, status, { headers = {}, method = "GET", body } = {}) {
		const response = await dispatch(request(route, headers, method, body));
		if (response.status !== status) throw new Error(`${method} ${route} → ${response.status} (expected ${status}): ${await response.text()}`);
		console.log(`[smoke-server] ${method} ${route} → ${status}`);
		return response;
	}

	// 1) Health-style read and the canonical settings record.
	const health = await expect("/api/today", 200);
	if (!(await health.text()).startsWith("{")) throw new Error("health response is not JSON");
	const settings = await expect("/api/settings", 200);
	if (!Object.hasOwn(await settings.json(), "settings")) throw new Error("settings payload missing");

	// 2) The old GET-only surface: graph, models (provider runtime) and
	//    plugins (demo/core-plugin runtime) must boot from the bundle alone.
	for (const route of ["/api/graph", "/api/models", "/api/plugins"]) {
		const payload = await (await expect(route, 200)).json();
		if (!payload || typeof payload !== "object") throw new Error(`${route} payload missing`);
	}

	// 3) Streaming: require a REAL SSE data frame, never a timeout pass.
	const stream = await expect("/api/events", 200);
	if (!stream.headers.get("content-type")?.startsWith("text/event-stream")) throw new Error("stream content-type is not SSE");
	const reader = stream.body.getReader();
	// This route emits sources-changed/chats-changed on the real event bus in
	// a finally block; its own status is irrelevant, only the frame is.
	const emitted = await dispatch(request("/api/graph/sources", { "content-type": "application/json" }, "DELETE", "{}"));
	await emitted.arrayBuffer();
	let timer;
	let frame;
	try {
		frame = await Promise.race([
			reader.read(),
			new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("SSE stream produced no frame")), 5000); }),
		]);
	} finally {
		clearTimeout(timer);
		await reader.cancel();
	}
	const text = new TextDecoder().decode(frame.value ?? new Uint8Array());
	if (frame.done || !/^(event:|data:|:)/.test(text) || !text.includes("\n\n")) throw new Error(`unexpected SSE frame: ${JSON.stringify(text)}`);
	console.log(`[smoke-server] real SSE frame received (${text.split("\n")[0]})`);

	// 4) Desktop gate: no header and a wrong secret are refused even though
	//    every probe above carried the per-launch capability.
	await expect("/api/settings", 403, { headers: { [HEADER]: "" } });
	await expect("/api/settings", 403, { headers: { [HEADER]: "wrong" + "a".repeat(10) } });

	// 5) Core-plugin gate over a loopback adapter. The adapter exists only in
	//    this smoke: it is NOT the protocol's forward() path and injects the
	//    capability exactly as main's onBeforeSendHeaders does.
	adapter = http.createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const headers = new Headers();
		for (const [name, value] of Object.entries(req.headers)) {
			if (value === undefined) continue;
			for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
		}
		headers.set(HEADER, secret);
		const response = await dispatch(new Request(`app://lh${req.url}`, {
			method: req.method, headers,
			body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
		}));
		res.writeHead(response.status, Object.fromEntries(response.headers));
		res.end(Buffer.from(await response.arrayBuffer()));
	});
	await new Promise((resolve) => adapter.listen(0, "127.0.0.1", resolve));
	const address = adapter.address();
	const url = `http://127.0.0.1:${address.port}`;
	await verifyCorePlugins({ root: ROOT, standalone: path.dirname(BUNDLE), dataDirectory: path.join(home, "data"), url });

	// 6) The real utility-process entry (host.cjs), not just the bundle: it must
	// boot and announce ready. A crash in the shell around the bundle (data
	// lock, missing require) otherwise ships as a 503 on every /api request.
	await verifyHostBoots();

	console.log("[smoke-server] smoke passed — the in-process backend boots and serves");
} catch (error) {
	console.error(`[smoke-server] FAIL: ${error.message}`);
	process.exitCode = 1;
} finally {
	if (adapter) await new Promise((resolve) => adapter.close(resolve));
	fs.rmSync(home, { recursive: true, force: true });
}
