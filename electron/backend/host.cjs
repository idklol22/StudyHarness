"use strict";

/**
 * utilityProcess entry point. It owns the compiled backend bundle (never the
 * UI thread): main sends one message per API request with a MessagePort, and
 * this process answers with a meta frame, body chunks, then an end frame.
 *
 * The V8 compile cache lives under userData (passed by the shell) so a cold
 * launch does not recompile the whole module graph on every start.
 */
const fs = require("node:fs");
const path = require("node:path");

try {
	const { enableCompileCache } = require("node:module");
	if (typeof enableCompileCache === "function") {
		const directory = process.env.LH_COMPILE_CACHE || process.env.NODE_COMPILE_CACHE;
		if (directory) enableCompileCache(directory);
	}
} catch { /* older Node: the cache is an optimisation, never a boot gate */ }

// Handlers resolve read-only assets (prompts, skills, plugins, image workers)
// from cwd, as the standalone server did. config.ROOT is import.meta.url of
// the bundle in dist/, so every cwd-relative read must share that root.
try { process.chdir(path.join(__dirname, "dist")); } catch { /* already there */ }

const { pathToFileURL } = require("node:url");
const { bridge } = require("./bridge.cjs");
const bundle = path.join(__dirname, "dist", "dispatch.mjs");

// T171: the native app uses the SAME data dir and the SAME lock file. First
// one in owns the library; a stale lock left by a killed process is reclaimed
// once by checking its pid. A second live owner gets a clear fatal message.
function acquireDataLock() {
	const dir = process.env.LH_DATA_DIR;
	if (!dir) return null;
	const file = path.join(dir, ".lh-data.lock");
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = fs.openSync(file, "wx");
			fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, app: "electron", at: Date.now() }));
			return { file, fd };
		} catch (error) {
			if (error?.code !== "EEXIST") throw error;
			let owner;
			try { owner = JSON.parse(fs.readFileSync(file, "utf8")).pid; } catch { /* corrupt lock */ }
			let alive = typeof owner === "number";
			if (alive) { try { process.kill(owner, 0); } catch { alive = false; } }
			if (!alive && attempt === 0) {
				try { fs.unlinkSync(file); } catch { /* raced with the owner */ }
				continue;
			}
			throw new Error(`data directory is locked by another LearnHarness app (pid ${owner ?? "unknown"}) at ${file}; close it before starting Electron`);
		}
	}
	throw new Error("could not acquire the data-directory lock");
}

let dataLock = null;
try {
	dataLock = acquireDataLock();
} catch (error) {
	console.error(`[backend] ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
process.on("exit", () => {
	if (!dataLock) return;
	try {
		const record = JSON.parse(fs.readFileSync(dataLock.file, "utf8"));
		if (record.pid === process.pid) {
			fs.closeSync(dataLock.fd);
			fs.unlinkSync(dataLock.file);
		}
	} catch { /* best-effort cleanup */ }
});

const portOf = (event) => (event && event.ports && event.ports[0]) || null;
const messageSource = () => (process.parentPort ?? process);
// utilityProcess has parentPort.postMessage; a plain forked node (the smoke gate) has process.send.
const post = (message) => { const source = messageSource(); if (source.postMessage) source.postMessage(message); else process.send?.(message); };

async function main() {
	const { dispatch } = await import(pathToFileURL(bundle).href);
	const active = new Map();
	messageSource().on("message", (event) => {
		const message = event.data ?? event;
		const port = portOf(event);
		if (!message || typeof message !== "object") return;
		if (message.type === "request") {
			if (!port) return;
			void bridge(dispatch, message, port, { active });
			return;
		}
		if (message.type === "cancel" && active.has(message.id)) {
			void active.get(message.id).cancel().catch(() => {});
			active.delete(message.id);
		}
	});
	post({ type: "ready" });
}

main().catch((error) => {
	try { post({ type: "fatal", message: error instanceof Error ? error.message : String(error) }); }
	catch { /* nothing left to tell */ }
	process.exitCode = 1;
});
