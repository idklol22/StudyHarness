/**
 * T182 — source/config regression for the two dynamic-route page variants.
 *
 * Next reads route segment config from the page file's AST and only accepts
 * literals, so `dynamicParams` cannot be computed from LH_STATIC_EXPORT at
 * runtime. `next.config.ts` selects one of two thin page files instead: the
 * static variant pins every id to `_` and closes the route; the server
 * variant has no segment config, so dev and `next start` render real ids.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { DYNAMIC_ROUTES } from "../src/static-routes.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP = path.join(ROOT, "app");

function sourceFiles(directory: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) found.push(...sourceFiles(full));
		else if (/\.(ts|tsx)$/.test(entry.name)) found.push(full);
	}
	return found;
}

function isDynamicSegment(name: string): boolean {
	return name.startsWith("[") && name.endsWith("]");
}

/** Read next.config.ts in a fresh process so the static flag is re-evaluated. */
function pageExtensionsFor(staticExport: boolean): string[] {
	const script = "import('./next.config.ts').then((m) => console.log(JSON.stringify(m.default.pageExtensions)))";
	const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
	if (staticExport) env.LH_STATIC_EXPORT = "1";
	else delete env.LH_STATIC_EXPORT;
	const output = execFileSync(process.execPath, ["--import", "tsx", "-e", script], {
		cwd: ROOT, env, encoding: "utf8",
	});
	return JSON.parse(output.trim().split(/\r?\n/).at(-1) ?? "[]") as string[];
}

describe("T182 dynamic route variants", () => {
	it("selects the literal page variant through pageExtensions, keyed by the static flag", () => {
		assert.deepEqual(pageExtensionsFor(false), ["server.tsx", "tsx", "ts", "jsx", "js"]);
		assert.deepEqual(pageExtensionsFor(true), ["static.tsx", "tsx", "ts", "jsx", "js"]);
	});

	it("every contract dynamic route has both variants and follows the rule", () => {
		for (const route of DYNAMIC_ROUTES) {
			const dir = path.join(APP, ...route.template.replace(/^\//, "").split("/"));
			assert.ok(statSync(path.join(dir, "page.server.tsx")).isFile(), `${route.template} needs a server variant`);
			assert.ok(statSync(path.join(dir, "page.static.tsx")).isFile(), `${route.template} needs a static variant`);
			const server = readFileSync(path.join(dir, "page.server.tsx"), "utf8");
			const exported = readFileSync(path.join(dir, "page.static.tsx"), "utf8");
			// Without the flag the route stays open: no segment config at all.
			assert.doesNotMatch(server, /dynamicParams\s*=/, `${route.template} server variant closes dynamic params`);
			assert.doesNotMatch(server, /generateStaticParams\s*\(/, `${route.template} server variant pins placeholder params`);
			// With the flag every id must come from the single baked `_` HTML.
			assert.match(exported, /export\s+const\s+dynamicParams\s*=\s*false\s*;/, `${route.template} static variant must be closed`);
			assert.match(exported, /export\s+function\s+generateStaticParams\s*\(/, `${route.template} static variant must bake the placeholder`);
		}
	});

	it("no other file under app/ sets dynamicParams", () => {
		for (const file of sourceFiles(APP)) {
			if (path.basename(file) === "page.static.tsx") continue;
			assert.doesNotMatch(readFileSync(file, "utf8"), /dynamicParams\s*=/, `${path.relative(ROOT, file)} sets dynamicParams`);
		}
	});

	it("every dynamic page under app/ is one of the two variants", () => {
		const pages = sourceFiles(APP).filter((file) => /^page\..*\.tsx$/.test(path.basename(file)));
		const dynamicPages = pages.filter((file) =>
			path.relative(APP, path.dirname(file)).split(/[\\/]/).some(isDynamicSegment));
		assert.ok(dynamicPages.length >= 10, "expected both variants for every dynamic route");
		for (const file of dynamicPages) {
			assert.match(path.basename(file), /^page\.(server|static)\.tsx$/, `${path.relative(ROOT, file)} is an unmanaged dynamic page`);
		}
	});
});
