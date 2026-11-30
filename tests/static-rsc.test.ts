/**
 * 01-T169 review fix 5 — the CB→CA RSC contract and theme boot script.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	STATIC_RSC_POLICY,
	isRscRequest,
	rewriteRscPayload,
	rscExportFor,
} from "../src/static-routes.ts";
import { SNAPSHOT_PREFIX, staticThemeBootScript } from "../src/lib/theme-boot-script.ts";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

describe("static RSC policy", () => {
	it("classifies Next prefetch queries and RSC headers", () => {
		assert.equal(STATIC_RSC_POLICY.strategy, "serve-rsc-payload");
		assert.equal(STATIC_RSC_POLICY.redirectsUseFullNavigation, true);
		assert.equal(isRscRequest("/settings?_rsc=abc"), true);
		assert.equal(isRscRequest("/settings", { RSC: "1" }), true);
		assert.equal(isRscRequest("/?_rsc=1#hash"), true);
		assert.equal(isRscRequest("/settings?view=map"), false);
		assert.equal(isRscRequest("/settings", { "X-Other": "1" }), false);
	});

	it("maps every router payload URL onto the exported .txt file", () => {
		const cases: ReadonlyArray<readonly [string, string, string]> = [
			["/", "/index.txt", "/"],
			["/index.txt?_rsc=abc", "/index.txt", "/"],
			["/workspace.txt?_rsc=abc", "/workspace/index.txt", "/workspace"],
			["/workspace/index.txt?_rsc=abc", "/workspace/index.txt", "/workspace"],
			["/workspace/__next.workspace.__PAGE__.txt?_rsc=abc", "/workspace/__next.workspace.__PAGE__.txt", "/workspace"],
			["/subjects/index.txt?_rsc=abc", "/subjects/index.txt", "/subjects"],
			["/subjects/s1/index.txt?_rsc=abc", "/subjects/_/index.txt", "/subjects/s1"],
			["/subjects/s1/read/m2/index.txt?_rsc=abc", "/subjects/_/read/_/index.txt", "/subjects/s1/read/m2"],
			["/subjects/s1/__next._tree.txt?_rsc=abc", "/subjects/_/__next._tree.txt", "/subjects/s1"],
			["/chat/c1/index.txt?_rsc=abc", "/chat/_/index.txt", "/chat/c1"],
		];
		for (const [url, file, pathname] of cases) {
			assert.deepEqual(rscExportFor(url), { file, pathname }, url);
		}
	});

	it("fills baked `_` params and the canonical path from the real pathname", () => {
		const payload = [
			`1e:[["children",{"s":{"n":"materialId","t":"d","k":"_","s":["read"]}}]]`,
			`1d:[["children",{"s":{"n":"subjectId","t":"d","k":"_","s":[]}}]]`,
			`0:{"P":null,"c":["","subjects","_","read","_",""],"q":""}`,
		].join("\n");
		// The reader route wins over the topic route, so its two ids land in
		// order (subjectId then materialId), not in the payload's line order.
		const reader = rewriteRscPayload(payload, "/subjects/phys-1/read/ch-2");
		assert.match(reader, /"n":"subjectId","t":"d","k":"phys-1"/);
		assert.match(reader, /"n":"materialId","t":"d","k":"ch-2"/);
		assert.match(reader, /"c":\["","subjects","phys-1","read","ch-2",""\]/);
		const topic = rewriteRscPayload(payload.replace(/materialId/g, "topicId"), "/subjects/phys-1/top-1");
		assert.match(topic, /"c":\["","subjects","phys-1","top-1",""\]/);
		// Fixed pages and placeholder URLs are left untouched.
		assert.equal(rewriteRscPayload(payload, "/workspace"), payload);
		assert.equal(rewriteRscPayload(payload, "/subjects/_"), payload);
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
