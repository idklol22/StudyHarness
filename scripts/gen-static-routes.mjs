/**
 * gen-static-routes.mjs — compile CB's machine-readable rewrite contract
 * (`src/static-routes.ts`) into the CJS module the Electron main process can
 * require. Deterministic and committed, like gen-api-routes.mjs's table:
 * the TS file is the single source of truth; this is only its build artifact.
 */
import * as path from "node:path";
import * as esbuild from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCE = path.join(ROOT, "src", "static-routes.ts");
const OUT = path.join(ROOT, "electron", "backend", "static-routes.gen.cjs");

await esbuild.build({
	entryPoints: [SOURCE],
	outfile: OUT,
	bundle: true,
	platform: "node",
	format: "cjs",
	target: "node22",
	minify: false,
	legalComments: "none",
	banner: { js: "/* GENERATED from src/static-routes.ts by scripts/gen-static-routes.mjs — do not edit. */" },
	logLevel: "warning",
});
console.log(`[gen-static-routes] ${path.relative(ROOT, OUT)}`);
