"use strict";

/**
 * The main-process side of `app://lh/`: scheme registration, API forwarding
 * to the backend utility process over a MessagePort, and file serving from
 * CB's static export. Kept in its own file so electron/main.cjs only needs a
 * require and two calls (merge-friendly with the startup-polish lane).
 */
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { timingSafeEqual } = require("node:crypto");
const { APP_ORIGIN, isSameOrigin } = require("../app-origin.cjs");
const {
	safeStaticPath, rewriteStaticPath, rscPathname, rscExportFor,
	rewriteRscPayload, isRscRequest, isRscPayloadRequest, mimeType, cacheControl,
} = require("./static-files.cjs");
const { HEADER } = require("../desktop-api.cjs");

function electron() {
	if (electronOverride) return electronOverride;
	try { return require("electron"); } catch { return null; }
}
/** Test seam: drive the real protocol handler without booting Electron. */
let electronOverride = null;
function configureElectron(api) { electronOverride = api ?? null; }

/** Must be called before app.whenReady(). No-op outside Electron (VM tests). */
function registerAppScheme() {
	const api = electron();
	if (!api?.protocol?.registerSchemesAsPrivileged) return;
	api.protocol.registerSchemesAsPrivileged([{
		scheme: "app",
		privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
	}]);
}

let backend = null;
let secret = null;
let outDir = null;
let nextId = 0;
let ready = false;
const pending = new Map();
const readyWaiters = new Set();

/** The backend posts `ready` only AFTER its bundle import has completed.
 *  Requests arriving during the cold import wait here (fail-closed as 503
 *  if the host exits) instead of being posted into a process that isn't
 *  listening yet. */
function setReady(value) {
	ready = value;
	for (const waiter of [...readyWaiters]) {
		readyWaiters.delete(waiter);
		waiter.send ? waiter.send() : waiter.fail();
	}
}

function stop() {
	setReady(false);
	for (const entry of pending.values()) entry.close?.();
	pending.clear();
	if (backend) {
		try { backend.kill("SIGTERM"); } catch { /* already gone */ }
		backend = null;
	}
}

function startBackend({ backendDir, dataDir, authFile, desktopSecret, log = () => {} }) {
	const api = electron();
	if (!api?.utilityProcess?.fork) return null;
	secret = desktopSecret;
	const cacheDir = path.join(dataDir, "v8-code-cache");
	try { fs.mkdirSync(cacheDir, { recursive: true }); } catch { /* best effort */ }
	const child = api.utilityProcess.fork(path.join(backendDir, "host.cjs"), [], {
		cwd: backendDir,
		serviceName: "learnharness-backend",
		env: {
			...process.env,
			NODE_ENV: "production",
			LH_DATA_DIR: dataDir,
			LH_AUTH_FILE: authFile,
			LH_DESKTOP_SERVER: "1",
			LH_DESKTOP_API_SECRET: desktopSecret,
			LH_APP_ORIGIN: APP_ORIGIN,
			LH_COMPILE_CACHE: cacheDir,
			NODE_COMPILE_CACHE: cacheDir,
		},
	});
	child.on("message", (message) => {
		if (!message || typeof message !== "object") return;
		if (message.type === "ready") setReady(true);
		else if (message.type === "fatal") log(`backend fatal: ${message.message}`);
		else log(`backend: ${JSON.stringify(message)}`);
	});
	child.on("exit", (code) => {
		log(`backend exited (code=${code})`);
		backend = null;
		setReady(false);
		for (const entry of pending.values()) entry.fail?.(new Error("backend exited"));
		pending.clear();
	});
	backend = child;
	return child;
}

/** Constant-time check of the capability supplied by onBeforeSendHeaders.
 *  This is a SECOND gate: desktopAPIHeaders() is the only injector, and the
 *  dispatcher re-checks the same secret. No request is ever authorised here
 *  by the absence of a header or by an Origin alone. */
function validSecret(supplied) {
	if (!secret || typeof supplied !== "string") return false;
	const actual = Buffer.from(supplied);
	const expected = Buffer.from(secret);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function unavailable() { return new Response("Backend unavailable", { status: 503, headers: { "Cache-Control": "no-store" } }); }
function forbidden() {
	return Response.json({ error: "Desktop API access requires the trusted LearnHarness window." }, {
		status: 403, headers: { "Cache-Control": "no-store" },
	});
}

/** One Request → one streaming Response. The renderer's own origin is the
 *  only one allowed to trigger the capability header; a forged Origin header
 *  is refused before anything reaches the dispatcher. */
function forward(request) {
	if (!backend) return Promise.resolve(unavailable());
	const origin = request.headers.get("origin");
	if (origin && origin !== "null" && !isSameOrigin(origin, APP_ORIGIN)) return Promise.resolve(forbidden());
	if (!validSecret(request.headers.get(HEADER))) return Promise.resolve(forbidden());
	// NEVER add/overwrite the header here: only main's onBeforeSendHeaders may
	// inject it, and only for the owned main frame's API requests.
	const headers = new Headers(request.headers);
	const method = request.method.toUpperCase();

	return new Promise((resolve) => {
		const send = async () => {
			// Reading the body is async and can reject (an aborted upload). It
			// sits OUTSIDE the promise's message-driven settle paths, so an
			// uncaught rejection here used to strand the renderer's fetch
			// forever. Fail the request explicitly instead.
			let payload;
			try {
				payload = method === "GET" || method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer());
			} catch {
				resolve(new Response("Bad Request", { status: 400, headers: { "Cache-Control": "no-store" } }));
				return;
			}
			const api = electron();
			let ports;
			try { ports = new api.MessageChannelMain(); }
			catch { resolve(unavailable()); return; }
			const { port1, port2 } = ports;
			const id = ++nextId;
			let controller;
			let meta;
			let settled = false;
			const stream = new ReadableStream({
				start(value) { controller = value; },
				cancel() { backend?.postMessage({ type: "cancel", id }); },
			});
			const finish = (error) => {
				if (settled) return;
				settled = true;
				pending.delete(id);
				try { port1.close(); } catch { /* already closed */ }
				if (!meta) resolve(unavailable());
				if (error) controller.error(error);
				else if (meta) {
					try { controller.close(); } catch { /* reader already gone */ }
				}
			};
			pending.set(id, {
				close: () => finish(),
				fail: (error) => finish(error),
			});
			port1.on("message", (event) => {
				const message = event.data ?? event;
				if (!message || message.id !== id) return;
				if (message.type === "meta") {
					meta = new Response(stream, { status: message.status, statusText: message.statusText, headers: message.headers });
					resolve(meta);
				} else if (message.type === "chunk") {
					try { controller.enqueue(new Uint8Array(message.data)); } catch { /* reader gone */ }
				} else if (message.type === "end") {
					try { controller.close(); } catch { /* already closed */ }
					finish();
				} else if (message.type === "error") {
					finish(new Error(message.message));
				}
			});
			// MessagePortMain does NOT emit messages until start() is called.
			// FakePorts in tests emit eagerly, so only a real Electron launch
			// exposed this: without it every /api fetch hung forever.
			port1.start?.();
			try {
				backend.postMessage({ type: "request", id, method, url: request.url, headers: [...headers.entries()], body: payload }, [port2]);
			} catch (error) {
				finish(error);
			}
		};
		if (ready) void send();
		else readyWaiters.add({ send, fail: () => resolve(unavailable()) });
	});
}

function serveFile(request, url) {
	// Soft navigation: hand the router the prerendered flight payload, NOT the
	// HTML document. Serving HTML here is exactly what forced the MPA fallback.
	if (isRscPayloadRequest(request, url)) {
		const rsc = rscExportFor(url.pathname);
		const payload = safeStaticPath(rsc.file, outDir);
		if (payload && fs.existsSync(payload) && fs.statSync(payload).isFile()) {
			const body = rewriteRscPayload(fs.readFileSync(payload, "utf8"), rsc.pathname);
			return new Response(body, {
				headers: {
					// Next's static-export router accepts text/plain flight
					// payloads (it appends .txt to the request URL itself).
					"Content-Type": mimeType(payload),
					"Cache-Control": cacheControl(payload),
					"X-Content-Type-Options": "nosniff",
				},
			});
		}
		// An older export without .txt files: keep the legacy HTML response so
		// navigation still lands on the page instead of a 404.
	}
	const pathname = rscPathname(url.pathname, isRscRequest(request));
	let file = safeStaticPath(pathname, outDir);
	if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
		file = safeStaticPath(rewriteStaticPath(pathname), outDir);
	}
	if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
		return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-cache" } });
	}
	const stream = Readable.toWeb(fs.createReadStream(file));
	return new Response(stream, {
		headers: {
			"Content-Type": mimeType(file),
			"Cache-Control": cacheControl(file),
			"X-Content-Type-Options": "nosniff",
		},
	});
}

/** Install the protocol handler; call once after app-ready, before the window. */
function installAppProtocol({ staticDir, backendDir, dataDir, authFile, desktopSecret, log = () => {} }) {
	const api = electron();
	if (!api?.protocol?.handle) return null;
	outDir = path.resolve(staticDir);
	const child = startBackend({ backendDir, dataDir, authFile, desktopSecret, log });
	api.protocol.handle("app", (request) => {
		let url;
		try { url = new URL(request.url); } catch { return new Response("Bad Request", { status: 400 }); }
		// Non-special schemes have URL.origin === "null" in WHATWG URL.
		if (url.protocol !== "app:" || url.host !== "lh" || url.username || url.password) return new Response("Forbidden", { status: 403 });
		if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return forward(request);
		return serveFile(request, url);
	});
	return { stop, child };
}

/** Test seams: install the file-serving root / fake Electron without booting. */
function configureStaticDir(directory) { outDir = path.resolve(directory); }

module.exports = {
	APP_ORIGIN, configureElectron, registerAppScheme, installAppProtocol,
	stop, serveFile, forward, configureStaticDir, setReady,
};
