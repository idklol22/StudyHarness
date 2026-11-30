/** 01-T169 — the CB→CA rewrite contract and client id extraction. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DYNAMIC_ROUTES,
	STATIC_PLACEHOLDER,
	chatParams,
	exportedHtmlFor,
	materialParams,
	pluginParams,
	rewriteToExportedHtml,
	routeIdsFromPathname,
	subjectParams,
	topicParams,
} from "../src/static-routes.ts";

describe("static export rewrite rules", () => {
	const cases: ReadonlyArray<readonly [string, string]> = [
		["/subjects/physics", "/subjects/_/index.html"],
		["/subjects/physics/thermo", "/subjects/_/_/index.html"],
		["/subjects/physics/read/ch-03", "/subjects/_/read/_/index.html"],
		["/chat/c-123", "/chat/_/index.html"],
		["/plugins/cards/board", "/plugins/_/_/index.html"],
	];

	it("maps every dynamic route to its placeholder HTML file", () => {
		assert.equal(DYNAMIC_ROUTES.length, cases.length);
		for (const [url, html] of cases) {
			assert.equal(rewriteToExportedHtml(url), html, url);
			assert.equal(exportedHtmlFor(url), html, url);
		}
	});

	it("keeps fixed pages on their own HTML and ignores query/hash", () => {
		assert.equal(rewriteToExportedHtml("/subjects"), null);
		assert.equal(rewriteToExportedHtml("/chat/new"), null);
		assert.equal(rewriteToExportedHtml("/workspace"), null);
		assert.equal(rewriteToExportedHtml("/subjects/physics?tab=files#top"), "/subjects/_/index.html");
		assert.equal(exportedHtmlFor("/"), "/index.html");
		assert.equal(exportedHtmlFor("/settings"), "/settings/index.html");
		assert.equal(exportedHtmlFor("/subjects"), "/subjects/index.html");
	});

	it("prefers the reader route over the topic route", () => {
		assert.equal(rewriteToExportedHtml("/subjects/a/read/b"), "/subjects/_/read/_/index.html");
	});

	it("exports exactly one placeholder param for every dynamic segment", () => {
		assert.deepEqual(subjectParams(), [{ subjectId: STATIC_PLACEHOLDER }]);
		assert.deepEqual(topicParams(), [{ subjectId: STATIC_PLACEHOLDER, topicId: STATIC_PLACEHOLDER }]);
		assert.deepEqual(materialParams(), [{ subjectId: STATIC_PLACEHOLDER, materialId: STATIC_PLACEHOLDER }]);
		assert.deepEqual(chatParams(), [{ id: STATIC_PLACEHOLDER }]);
		assert.deepEqual(pluginParams(), [{ pluginId: STATIC_PLACEHOLDER, viewId: STATIC_PLACEHOLDER }]);
	});
});

describe("client id extraction", () => {
	it("reads real ids from the pathname, never the baked placeholder", () => {
		assert.deepEqual(
			routeIdsFromPathname("/subjects/physics", "/subjects/[subjectId]"),
			{ subjectId: "physics" },
		);
		assert.deepEqual(
			routeIdsFromPathname("/subjects/physics/thermo", "/subjects/[subjectId]/[topicId]"),
			{ subjectId: "physics", topicId: "thermo" },
		);
		assert.deepEqual(
			routeIdsFromPathname("/subjects/physics/read/ch-03", "/subjects/[subjectId]/read/[materialId]"),
			{ subjectId: "physics", materialId: "ch-03" },
		);
		assert.deepEqual(routeIdsFromPathname("/chat/c-123", "/chat/[id]"), { id: "c-123" });
		assert.deepEqual(
			routeIdsFromPathname("/plugins/cards/board", "/plugins/[pluginId]/[viewId]"),
			{ pluginId: "cards", viewId: "board" },
		);
	});

	it("decodes segments and rejects placeholder / mismatched paths", () => {
		assert.deepEqual(
			routeIdsFromPathname("/subjects/a%20b", "/subjects/[subjectId]"),
			{ subjectId: "a b" },
		);
		assert.equal(routeIdsFromPathname("/subjects/_", "/subjects/[subjectId]"), null);
		assert.equal(routeIdsFromPathname("/subjects/_/_", "/subjects/[subjectId]/[topicId]"), null);
		assert.equal(routeIdsFromPathname("/chat/_", "/chat/[id]"), null);
		assert.equal(routeIdsFromPathname("/subjects/physics", "/chat/[id]"), null);
		assert.equal(routeIdsFromPathname("/subjects/physics", "/nope/[id]"), null);
	});
});
