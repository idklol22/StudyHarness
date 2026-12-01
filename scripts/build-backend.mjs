/**
 * build-backend.mjs — one esbuild bundle replaces the traced Next standalone
 * server. The renderer is a static export (lane CB); every /api request is
 * dispatched from this bundle inside an Electron utility process.
 *
 * Only TRUE native addons are externalised (and copied with their platform
 * packages next to the bundle) — everything else is bundled, so no module
 * tree or .next/standalone payload ships. The route table is generated first
 * by scripts/gen-api-routes.mjs and committed.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import { validateCorePackages } from "./build-core-plugins.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "electron", "backend", "dist");
const SHIM = path.join(ROOT, "electron", "backend", "next-shims.ts");
/** Native addons cannot be bundled: they dlopen a .node binary at runtime.
 *  Their platform packages are copied verbatim beside the bundle. */
const NATIVE_EXTERNALS = [
	"@napi-rs/canvas",
	"@resvg/resvg-js",
	"@silvia-odwyer/photon-node",
];

const exists = (target) => fs.existsSync(target);
const copy = (from, to) => {
	if (!exists(from)) throw new Error(`[build-backend] missing runtime asset: ${path.relative(ROOT, from)}`);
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

/** The repo imports directory barrels (`@/src/server`) as well as explicit
 *  files; esbuild does not add extensions to an absolute onResolve result. */
function resolveSource(base) {
	for (const candidate of [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
		if (exists(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	return base;
}

const aliasPlugin = {
	name: "lh-backend-aliases",
	setup(build) {
		build.onResolve({ filter: /^@\// }, (args) => ({ path: resolveSource(path.join(ROOT, args.path.slice(2))) }));
		build.onResolve({ filter: /^next\/(server|headers)$/ }, () => ({ path: SHIM }));
	},
};

const nativePlugin = {
	name: "lh-native-externals",
	setup(build) {
		build.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, external: true }));
		build.onResolve({ filter: /^@napi-rs\/canvas|^@resvg\/resvg-js|^@silvia-odwyer\/photon-node/ }, (args) => ({ path: args.path, external: true }));
	},
};

if (!exists(path.join(ROOT, "electron", "backend", "routes.gen.ts"))) {
	console.error("[build-backend] routes.gen.ts missing — run `node scripts/gen-api-routes.mjs` first.");
	process.exit(1);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

await esbuild.build({
	entryPoints: [path.join(ROOT, "electron", "backend", "dispatch.ts")],
	outfile: path.join(OUT, "dispatch.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	minify: true,
	sourcemap: "external",
	sourcesContent: false,
	legalComments: "none",
	// A few CJS dependencies call require() dynamically at runtime. In an ESM
	// bundle there is no ambient `require`, so give esbuild's CJS wrapper one.
	banner: { js: 'import { createRequire as __lhCreateRequire } from "node:module"; const require = __lhCreateRequire(import.meta.url);' },
	plugins: [aliasPlugin, nativePlugin],
	logLevel: "warning",
});

// PDF pages rasterize in a worker thread, loaded from the same cwd-relative
// path as in dev; here it is bundled (pdfjs inlined, canvas from dist/node_modules).
const RENDER_WORKER = "src/agent/pdf-render/render-worker.mjs";
await esbuild.build({
	entryPoints: [path.join(ROOT, RENDER_WORKER)],
	outfile: path.join(OUT, RENDER_WORKER),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	minify: true,
	legalComments: "none",
	banner: { js: 'import { createRequire as __lhCreateRequire } from "node:module"; const require = __lhCreateRequire(import.meta.url);' },
	plugins: [nativePlugin],
	logLevel: "warning",
});

// Read-only assets, resolved from the utility process's cwd exactly as the
// standalone server did (config.PATHS.root / process.cwd()).
for (const asset of [
	"scripts/plugin-loader.cjs",
	"src/agent/system-prompt.md",
	"src/agent/study-chat-prompt.md",
]) copy(path.join(ROOT, asset), path.join(OUT, asset));
for (const directory of ["src/agent/prompts", "src/agent/skills", "src/agent/image-processing"]) {
	// The image-processing .mjs workers are loaded by `new Worker(path.join(
	// process.cwd(), "src/agent/image-processing/…"))` — never bundled by
	// esbuild, and the standalone server traced them as runtime assets.
	copy(path.join(ROOT, directory), path.join(OUT, directory));
}
// pdfjs's node fake worker is a runtime dynamic import, invisible to esbuild.
// Without these the packaged upload route 400s with "No GlobalWorkerOptions.workerSrc".
copy(path.join(ROOT, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.mjs"), path.join(OUT, "pdfjs", "pdf.worker.mjs"));
copy(path.join(ROOT, "node_modules", "pdfjs-dist", "standard_fonts"), path.join(OUT, "pdfjs", "standard_fonts"));

const core = path.join(ROOT, "core-plugins");
if (exists(core)) {
	validateCorePackages(ROOT, core);
	copy(core, path.join(OUT, "core-plugins"));
	validateCorePackages(ROOT, path.join(OUT, "core-plugins"));
}
for (const asset of ["plugin-authoring", "public/plugin-loader.js"]) {
	if (exists(path.join(ROOT, asset))) copy(path.join(ROOT, asset), path.join(OUT, asset));
}

for (const name of NATIVE_EXTERNALS) {
	const scope = path.dirname(name);
	const source = path.join(ROOT, "node_modules", name);
	if (!exists(source)) continue;
	const target = path.join(OUT, "node_modules", name);
	copy(source, target);
	if (scope !== ".") {
		for (const sibling of fs.readdirSync(path.join(ROOT, "node_modules", scope))) {
			if (!sibling.startsWith(path.basename(name) + "-")) continue;
			copy(path.join(ROOT, "node_modules", scope, sibling), path.join(OUT, "node_modules", scope, sibling));
		}
	}
}

// The same runtime-read assets build-server.mjs sanity-checked, now rooted
// in dist/ (host.cjs chdir's there and config.ROOT is the bundle's dir).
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
	"pdfjs/pdf.worker.mjs",
	RENDER_WORKER,
]) {
	if (!exists(path.join(OUT, asset))) throw new Error(`[build-backend] runtime asset missing: ${asset}`);
}
if (!exists(path.join(OUT, "pdfjs", "standard_fonts"))) throw new Error("[build-backend] runtime asset missing: pdfjs/standard_fonts");

const bytes = size(OUT);
console.log(`[build-backend] dispatch bundle + runtime assets: ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(1)} MiB)`);
console.log(`[build-backend] externalised native addons: ${NATIVE_EXTERNALS.join(", ")}`);
