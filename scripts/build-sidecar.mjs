/**
 * build-sidecar.mjs — the native app's real backend as one executable.
 *
 * CA's `dispatch` bundle (electron/backend/dispatch.ts, all 74 handlers) and
 * the stdio host (electron/backend/stdio-host.ts) are bundled into one ESM
 * file, then wrapped into a Node single-executable application:
 *   node --experimental-sea-config  →  sea-prep.blob
 *   postject                       →  native/dist/lh-sidecar.exe
 * Runtime assets that handlers read from cwd are copied BESIDE the exe, and
 * the host chdirs to its own directory, so config.ROOT (the bundle's
 * import.meta.url) and every relative read agree in a SEA.
 *
 * GNU toolchain only — this builds JavaScript, not a native addon. Nothing
 * here touches the renderer or components/workspace.tsx.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import * as esbuild from "esbuild";
import { inject } from "postject";
import { validateCorePackages } from "./build-core-plugins.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "native", "dist");
const SHIM = path.join(ROOT, "electron", "backend", "next-shims.ts");
const EXE = path.join(OUT, "lh-sidecar.exe");
const BLOB = path.join(OUT, "sea-prep.blob");
const BUNDLE = path.join(OUT, "stdio-host.mjs");
const SENTINEL_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

/** Native addons cannot be bundled: they dlopen a .node file at runtime. */
const NATIVE_EXTERNALS = [
	"@napi-rs/canvas",
	"@resvg/resvg-js",
	"@silvia-odwyer/photon-node",
];

const exists = (target) => fs.existsSync(target);
const copy = (from, to) => {
	if (!exists(from)) throw new Error(`[build-sidecar] missing runtime asset: ${path.relative(ROOT, from)}`);
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.cpSync(from, to, { recursive: true });
};

function size(directory) {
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

function resolveSource(base) {
	for (const candidate of [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
		if (exists(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	return base;
}

const aliasPlugin = {
	name: "lh-sidecar-aliases",
	setup(build) {
		build.onResolve({ filter: /^@\// }, (args) => ({ path: resolveSource(path.join(ROOT, args.path.slice(2))) }));
		build.onResolve({ filter: /^next\/(server|headers)$/ }, () => ({ path: SHIM }));
	},
};

const nativePlugin = {
	name: "lh-sidecar-native-externals",
	setup(build) {
		build.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, external: true }));
		build.onResolve({ filter: /^@napi-rs\/canvas|^@resvg\/resvg-js|^@silvia-odwyer\/photon-node/ }, (args) => ({ path: args.path, external: true }));
	},
};

if (!exists(path.join(ROOT, "electron", "backend", "routes.gen.ts"))) {
	console.error("[build-sidecar] routes.gen.ts missing — run `node scripts/gen-api-routes.mjs` first.");
	process.exit(1);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

await esbuild.build({
	entryPoints: [path.join(ROOT, "electron", "backend", "stdio-host.ts")],
	outfile: BUNDLE,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	minify: true,
	sourcemap: "external",
	sourcesContent: false,
	legalComments: "none",
	// A few CJS dependencies call require() at runtime; ESM has no ambient
	// require, so provide one for esbuild's CJS wrappers.
	banner: { js: 'import { createRequire as __lhCreateRequire } from "node:module"; const require = __lhCreateRequire(import.meta.url);' },
	plugins: [aliasPlugin, nativePlugin],
	logLevel: "warning",
});

// Same read-only payload as the Electron utility-process backend (host.cjs
// chdirs to dist/, config.ROOT is the bundle's import.meta.url). Here the
// bundle lives inside the SEA, so cwd is the executable's directory (OUT).
for (const asset of [
	"scripts/plugin-loader.cjs",
	"public/plugin-loader.js",
	"src/agent/system-prompt.md",
	"src/agent/study-chat-prompt.md",
]) copy(path.join(ROOT, asset), path.join(OUT, asset));
for (const directory of ["src/agent/prompts", "src/agent/skills", "src/agent/image-processing", "src/agent/pdf-render"]) {
	copy(path.join(ROOT, directory), path.join(OUT, directory));
}

const core = path.join(ROOT, "core-plugins");
if (exists(core)) {
	validateCorePackages(ROOT, core);
	copy(core, path.join(OUT, "core-plugins"));
	validateCorePackages(ROOT, path.join(OUT, "core-plugins"));
}

for (const name of NATIVE_EXTERNALS) {
	const scope = path.dirname(name);
	const source = path.join(ROOT, "node_modules", name);
	if (!exists(source)) continue;
	copy(source, path.join(OUT, "node_modules", name));
	if (scope !== ".") {
		for (const sibling of fs.readdirSync(path.join(ROOT, "node_modules", scope))) {
			if (!sibling.startsWith(path.basename(name) + "-")) continue;
			copy(path.join(ROOT, "node_modules", scope, sibling), path.join(OUT, "node_modules", scope, sibling));
		}
	}
}

for (const asset of [
	"scripts/plugin-loader.cjs",
	"public/plugin-loader.js",
	"src/agent/system-prompt.md",
	"src/agent/skills/diagram-design/references/type-flowchart.md",
	"src/agent/prompts/teacher/20-teaching.md",
	"src/agent/prompts/side-chat/00-base.md",
	"src/agent/prompts/side-chat/90-style.md",
	"src/agent/image-processing/resize-worker.mjs",
	"src/agent/image-processing/learner-image-worker.mjs",
	"src/agent/image-processing/photon.mjs",
]) {
	if (!exists(path.join(OUT, asset))) throw new Error(`[build-sidecar] runtime asset missing: ${asset}`);
}

// Node's SEA preparation blob, then inject it into a copy of Node itself.
const configPath = path.join(OUT, "sea-config.json");
fs.writeFileSync(configPath, JSON.stringify({
	main: BUNDLE,
	output: BLOB,
	mainFormat: "module",
	disableExperimentalSEAWarning: true,
	useSnapshot: false,
	useCodeCache: false,
}, null, "\t"));
execFileSync(process.execPath, ["--experimental-sea-config", configPath], { cwd: OUT, stdio: "inherit" });
fs.copyFileSync(process.execPath, EXE);
await inject(EXE, "NODE_SEA_BLOB", fs.readFileSync(BLOB), { sentinelFuse: SENTINEL_FUSE });

// The bundle, its sourcemap and the SEA config are build inputs, now embedded
// in the executable. Keep only what ships so the size report is honest.
for (const intermediate of [BLOB, BUNDLE, `${BUNDLE}.map`, configPath]) {
	fs.rmSync(intermediate, { force: true });
}

const mib = (bytes) => `${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MiB)`;
const exeBytes = fs.statSync(EXE).size;
const totalBytes = size(OUT);
console.log(`[build-sidecar] executable: ${mib(exeBytes)}`);
console.log(`[build-sidecar] runtime assets: ${mib(totalBytes - exeBytes)}`);
console.log(`[build-sidecar] shipped total: ${mib(totalBytes)}`);
