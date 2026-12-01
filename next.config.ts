import { readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import type { NextConfig } from "next";
import { MAX_IMPORT_BODY_BYTES } from "./lib/notes-import-limits.ts";
import { isStaticExport } from "./src/lib/static-mode.ts";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string; homepage: string };

/**
 * 01-T169: the Electron renderer needs no server. `npm run build:static`
 * sets LH_STATIC_EXPORT=1, which writes a prerendered app to out/ instead
 * of the standalone server. The normal build/dev path is untouched.
 */
export { isStaticExport };

// This worktree shares node_modules through a junction outside its own
// root; Turbopack refuses to resolve `next/package.json` from ./app unless
// its root covers both the app and the linked package tree. Only the static
// build widens the root, so the normal build/dev config stays as it was.
function linkedModulesRoot(): string | undefined {
	try {
		const linked = realpathSync(new URL("./node_modules", import.meta.url));
		const project = realpathSync(new URL(".", import.meta.url)).replace(/[\\/]$/, "");
		return linked.startsWith(project) ? undefined : dirname(project);
	} catch { return undefined; }
}

/**
 * 01-T182: dynamic routes ship two thin page variants. Next reads route
 * segment config (`dynamicParams`) from the page file's AST, so it must be a
 * literal — a computed `isStaticExport ? false : true` is "unsupported" and
 * silently ignored. Only compound extensions let us pick one variant without
 * touching the plain `page.tsx` files used by every fixed route: in the
 * server build `page.server.tsx` is the page and `page.static.tsx` is ignored;
 * in the export the reverse holds. Both variants stay valid TS for typecheck.
 */
const pageExtensions = isStaticExport
	? ["static.tsx", "tsx", "ts", "jsx", "js"]
	: ["server.tsx", "tsx", "ts", "jsx", "js"];

const nextConfig: NextConfig = {
	// The dev-only Next.js badge sits bottom-right so it never covers the
	// 64px app rail (Today / Subjects / Settings) on the left.
	devIndicators: { position: "bottom-right" },
	pageExtensions,
	// Public build metadata only; no new runtime Electron version API.
	// LH_STATIC_EXPORT is inlined into the client bundle only for the export,
	// so the redirect seam can choose window.location.replace on app://lh/.
	env: { LH_VERSION: pkg.version, LH_HOMEPAGE: pkg.homepage, ...(isStaticExport ? { LH_STATIC_EXPORT: "1" } : {}) },
	// Leave multipart headroom above the 25 MiB file allowance. This is a
	// proxy buffer, not a rejection gate: the import route also bounds reads,
	// validates actual file bytes and handles incomplete multipart bodies.
	experimental: { proxyClientMaxBodySize: MAX_IMPORT_BODY_BYTES, agentUpgrade: "security" },
	turbopack: isStaticExport && linkedModulesRoot() ? { root: linkedModulesRoot() } : undefined,
	// The renderer export does not bundle the authoring plugins; their type
	// packages are only installed by the full `npm run build` prep. `npm run
	// typecheck` (and the lane CHECK) still type-checks the whole tree.
	typescript: isStaticExport ? { ignoreBuildErrors: true } : undefined,
	// Desktop target (Electron wrapper, 2026-09-17): standalone output = a
	// self-contained .next/standalone/server.js the Electron shell spawns
	// on 127.0.0.1. Harmless for plain web deploys (extra build output).
	// The manual copies the docs require — public/ and .next/static — are
	// done by scripts/build-server.mjs.
	// Static export (renderer for app://lh/): prerender every page into out/.
	// `trailingSlash` gives the stable .../index.html filenames the protocol
	// rewrite in src/static-routes.ts maps real ids onto. `unoptimized` keeps
	// next/image from needing the server-side optimizer. Both are no-ops in
	// the normal server build, which keeps standalone output.
	output: isStaticExport ? "export" : "standalone",
	trailingSlash: isStaticExport ? true : undefined,
	images: isStaticExport ? { unoptimized: true } : undefined,
	// SAFETY (empirically verified 2026-09-17): without this, output file
	// tracing sweeps the repo's real data/ — chat records, graph ledgers —
	// INTO the standalone bundle. A shipped desktop app would carry the
	// developer's session data inside it.
	//
	// SECRETS (2026-10-08, caught in the payload audit): the same sweep
	// ships the repo-root auth.json — the DEV BYOK key store — byte-identical
	// into the DMG (the packaged app never reads it: the shell passes
	// LH_AUTH_FILE → userData). Excluded here; build-server.mjs also REFUSES
	// to package any standalone still containing it. .env* belt-and-braces
	// the same class. Next also copies loaded bare .env after tracing;
	// the build-server refusal remains required even with these excludes.
	//
	// ⚠ EXCLUDE PATTERNS ARE LOAD-BEARING IN WAYS THE DOCS DON'T DESCRIBE
	// (empirically established 2026-10-08): adding dir excludes like
	// "dist/**/*" / "./dist/**/*" for repo-root output dirs STRIPPED THE
	// server-external packages (pi-ai / pi-agent-core lost everything
	// under their dist/ — the traced copy collapsed to a bare package.json
	// and the packaged server died on ERR_MODULE_NOT_FOUND; openai/
	// @anthropic-ai — pi-ai's deps — vanished from the trace entirely).
	// Anchored "./"-prefixed forms behave the same. **/data/**/* fixes
	// suffix matching in Next's JavaScript collector, but NOT its native
	// Turbopack tracer: that still prunes gcp-metadata and its private deps.
	// Keep the narrow closure workaround below AND the native runtime gate.
	// Real SDK data/ directories still need their explicit includes too.
	// The recursive-DMG payload (repo dist/ swept into the bundle, shipping
	// the previous build inside the next) is instead prevented by the
	// desktop:dist clean step AND targeted post-trace curation in
	// scripts/build-server.mjs (2026-10-11): remove standalone-root dist/
	// and node_modules/electron/ (the demo helper's DEV runtime; packaged
	// helpers use the app's own binary). Runtime dependencies' dist/ dirs
	// stay intact, and the script guards against leaked data/keys.
	outputFileTracingExcludes: {
		"*": [
			// Tauri's Rust build output can contain a copy of the standalone
			// server from an earlier build; tracing it back in causes recursive
			// bundling and WiX errors for files that are not in the final tree.
			"src-tauri/target/**/*",
			"src-tauri/gen/**/*",
			"**/data/**/*",
			"auth.json",
			"chatgpt-credentials.json*",
			"github-copilot-credentials.json*",
			"xai-credentials.json*",
			".env*",
		],
	},
	// Empirically verified gaps (2026-09-17 standalone smoke): the tracer
	// misses JSON loaded via `import ... with { type: "json" }` attributes —
	// pi-ai's provider catalog (39 JSON files) vanished from the trace and
	// the server 500s on module load. Include the whole data dirs of the
	// runtime-loaded engine packages.
	// pdfjs-dist (sources v0 live smoke, 2026-09-19): its legacy build loads
	// the node fake worker (pdf.worker.mjs) and our standard_fonts dir via
	// runtime-resolved paths — invisible to the tracer. Bundling (without
	// serverExternalPackages below) additionally breaks the worker's
	// import.meta.url resolution inside .next/dev chunks — the live smoke
	// caught it; unit tests run unbundled and never see it.
	outputFileTracingIncludes: {
		"*": [
			// The standalone trace omitted this entire runtime-imported directory
			// in 0.3.0, so importing puppeteer-core failed before browser startup.
			"node_modules/@puppeteer/browsers/lib/browser-data/**/*.js",
			"node_modules/pdfjs-dist/legacy/**/*",
			"node_modules/pdfjs-dist/standard_fonts/**/*",
			// Wave E (2026-10-10): pdf_render paints via @napi-rs/canvas — its
			// platform binary (@napi-rs/canvas-<platform>-<arch>) is a dynamic
			// optional-dep require the tracer cannot see. Builds run per-OS and
			// npm installs only the current platform's binary, so this glob
			// resolves to exactly one Skia binary per build.
			"node_modules/@napi-rs/canvas-*/**/*",
			// Pi-compatible image resizing runs in an unbundled worker. Photon
			// loads its colocated WASM through Node, also in packaged Electron.
			// Side questions (2026-11-02): the side model's base prompt is read
			// from disk per ask — a directory no agent-composition read names.
			"src/agent/prompts/side-chat/*.md",
			// Diagram Design is discovered with fs.readdirSync/readFileSync at
			// request time (src/agent/skills/diagram-design.ts), not imported.
			"src/agent/skills/diagram-design/**/*",
			"src/agent/image-processing/*.mjs",
			"src/agent/pdf-render/*.mjs",
			"node_modules/pdfjs-dist/legacy/build/pdf.mjs",
			"node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
			"src/agent/image-processing/LICENSE",
			"node_modules/@silvia-odwyer/photon-node/**/*",
			// Wave E stage 2: resvg rasterizes visual-maker SVGs natively; same
			// per-platform-binary story as the canvas above (one per build).
			"node_modules/@resvg/resvg-js-*/**/*",
			"node_modules/@earendil-works/pi-ai/dist/providers/data/**/*",
			// Public native OAuth factories load these flows through variable imports.
			// Electron main uses the same standalone SDK; the offline runtime gate
			// evaluates their real toAuth paths without login or provider requests.
			"node_modules/@earendil-works/pi-ai/dist/auth/oauth/{load,github-copilot,xai,device-code}.js",
			"node_modules/@earendil-works/pi-ai/dist/utils/sleep.js",
			"node_modules/@earendil-works/pi-agent-core/dist/**/*.json",
			// Next 16.3.2 native Turbopack applies unanchored excludes while
			// traversing modules; **/data/**/* still prunes gcp-metadata and
			// its private runtime chain. Includes are applied after traversal.
			// This is the verified GoogleAuth closure, not a general dep copy;
			// the offline native Pi gate must catch future SDK closure changes.
			"node_modules/gcp-metadata/**/*",
			"node_modules/json-bigint/**/*",
			"node_modules/bignumber.js/**/*",
		],
	},
	// Framework-free core lives in src/ (plain TS, imported by routes and CLI alike).
	// The pi engine must stay external: its providers are runtime-loaded Node
	// code (undici streams, catalog data) that breaks when bundled into routes.
	serverExternalPackages: [
		"@earendil-works/pi-ai",
		"@earendil-works/pi-agent-core",
		"pdfjs-dist", // sources v0: bundling breaks its node fake-worker path
		"@napi-rs/canvas", // native binding — bundling breaks the .node require
		"@silvia-odwyer/photon-node", // CJS loads its adjacent WASM from disk
		"@resvg/resvg-js", // native binding — same
	],
};

export default nextConfig;