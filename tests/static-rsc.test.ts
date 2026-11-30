/**
 * 01-T169 review fix 5 — the CB→CA RSC contract and theme boot script.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STATIC_RSC_POLICY, isRscRequest } from "../src/static-routes.ts";
import { SNAPSHOT_PREFIX, staticThemeBootScript } from "../src/lib/theme-boot-script.ts";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

describe("static RSC policy", () => {
	it("classifies Next prefetch queries and RSC headers", () => {
		assert.equal(STATIC_RSC_POLICY.strategy, "serve-html");
		assert.equal(STATIC_RSC_POLICY.redirectsUseFullNavigation, true);
		assert.equal(isRscRequest("/settings?_rsc=abc"), true);
		assert.equal(isRscRequest("/settings", { RSC: "1" }), true);
		assert.equal(isRscRequest("/?_rsc=1#hash"), true);
		assert.equal(isRscRequest("/settings?view=map"), false);
		assert.equal(isRscRequest("/settings", { "X-Other": "1" }), false);
	});
});

describe("pre-paint theme boot", () => {
	it("reads the versioned settings + theme-boot snapshots before first paint", () => {
		const script = staticThemeBootScript();
		assert.match(script, /localStorage\.getItem\(/);
		assert.ok(script.includes(JSON.stringify(SNAPSHOT_PREFIX)), "the snapshot prefix is inlined");
		assert.match(script, /\+ ?"settings"/);
		assert.match(script, /\+ ?"theme-boot"/);
		for (const call of ["classList.remove", "setAttribute", "style.setProperty"]) {
			assert.ok(script.includes(call), `the head script must apply ${call}`);
		}
	});

	// The HTML-side assertion needs an exported out/ (npm run build:static);
	// skip it in a source-only checkout, as the other build-dependent suites do.
	const built = existsSync(`${root}out/index.html`);
	(built ? it : it.skip)("is embedded in the static root layout but absent from page shells", () => {
		const layout = readFileSync(`${root}app/layout.tsx`, "utf8");
		assert.match(layout, /<head>[\s\S]*staticThemeBootScript\(\)/);
		assert.match(layout, /isStaticExport && \(/);
		const html = readFileSync(`${root}out/index.html`, "utf8");
		const headEnd = html.indexOf("</head>");
		const script = html.indexOf('id="lh-static-theme-boot"');
		assert.ok(script >= 0 && script < headEnd, "the blocking theme script must be inside <head>");
	});
});
