/**
 * gate-desktop-payload.mjs — fail packaging unless BOTH halves of the
 * serverless desktop payload exist: CB's prerendered renderer (out/) and the
 * esbuild backend bundle (electron/backend/dist/). With extraResources
 * pointing at both, a missing half would otherwise ship a blank window.
 *
 *   node scripts/gate-desktop-payload.mjs                    # source tree
 *   node scripts/gate-desktop-payload.mjs --resources <dir>  # packaged app
 */
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const flag = args.indexOf("--resources");
const packaged = flag >= 0;
const base = packaged ? path.resolve(args[flag + 1] ?? "") : ROOT;
if (packaged && (!args[flag + 1] || !fs.existsSync(base))) {
	console.error(`[gate-desktop-payload] resources directory missing: ${base}`);
	process.exit(1);
}
const required = packaged
	? ["backend/host.cjs", "backend/bridge.cjs", "backend/dist/dispatch.mjs", "backend/dist/src/agent/pdf-render/render-worker.mjs", "out/index.html", "out/favicon.ico"]
	: ["electron/backend/host.cjs", "electron/backend/bridge.cjs", "electron/backend/static-routes.gen.cjs", "electron/backend/dist/dispatch.mjs", "electron/backend/dist/src/agent/pdf-render/render-worker.mjs", "out/index.html", "out/favicon.ico"];
let failed = false;
for (const relative of required) {
	const file = path.join(base, relative);
	if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
		console.error(`[gate-desktop-payload] MISSING: ${path.relative(ROOT, file)}`);
		failed = true;
	}
}
if (failed) process.exit(1);
console.log(`[gate-desktop-payload] renderer + backend payload present in ${path.relative(ROOT, base) || "."}`);
