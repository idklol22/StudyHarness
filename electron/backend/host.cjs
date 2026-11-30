"use strict";

/**
 * utilityProcess entry point. It owns the compiled backend bundle (never the
 * UI thread): main sends one message per API request with a MessagePort, and
 * this process answers with a meta frame, body chunks, then an end frame.
 *
 * The V8 compile cache lives under userData (passed by the shell) so a cold
 * launch does not recompile the whole module graph on every start.
 */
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

const portOf = (event) => (event && event.ports && event.ports[0]) || null;
const messageSource = () => (process.parentPort ?? process);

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
	messageSource().postMessage?.({ type: "ready" });
}

main().catch((error) => {
	try { messageSource().postMessage?.({ type: "fatal", message: error instanceof Error ? error.message : String(error) }); }
	catch { /* nothing left to tell */ }
	process.exitCode = 1;
});
