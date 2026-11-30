import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchRoute } from "../electron/backend/router.ts";
import { routes, type ApiRoute } from "../electron/backend/routes.gen.ts";

const route = (pattern: string, methods: string[]): ApiRoute => ({
	pattern,
	module: pattern,
	methods,
	handler: Object.fromEntries(methods.map((method) => [method, () => new Response(null)])),
});

describe("generated API route table", () => {
	it("contains every handler with its URL pattern and methods", () => {
		assert.equal(routes.length, 74);
		const byPattern = new Map(routes.map((entry) => [entry.pattern, entry]));
		assert.deepEqual(byPattern.get("/api/settings")?.methods, ["GET"]);
		assert.deepEqual(byPattern.get("/api/chat")?.methods, ["POST"]);
		assert.deepEqual([...(byPattern.get("/api/plugins/[id]/documents/markdown")?.methods ?? [])].sort(),
			["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]);
		for (const entry of routes) {
			assert.ok(entry.pattern.startsWith("/api"));
			assert.ok(entry.module.startsWith("app/api/"));
			assert.ok(entry.methods.length > 0, entry.pattern);
		}
	});

	it("extracts [param] segments into params", () => {
		const match = matchRoute("/api/chats/abc%20123");
		assert.equal(match?.route.pattern, "/api/chats/[id]");
		assert.deepEqual(match?.params, { id: "abc 123" });
	});

	it("extracts [...catchall] segments as an array", () => {
		const match = matchRoute("/api/plugins/p1/assets/deep/nested/file.md");
		assert.equal(match?.route.pattern, "/api/plugins/[id]/assets/[...file]");
		assert.deepEqual(match?.params, { id: "p1", file: ["deep", "nested", "file.md"] });
	});

	it("prefers literal segments over dynamic and catch-all ones", () => {
		assert.equal(matchRoute("/api/settings/prompts")?.route.pattern, "/api/settings/prompts");
		assert.equal(matchRoute("/api/settings/general")?.route.pattern, "/api/settings/[section]");
		assert.equal(matchRoute("/api/settings/prompts/side-chat/base")?.route.pattern, "/api/settings/prompts/[...segment]");
	});

	it("matches methods independently of the path and reports no match for unknown paths", () => {
		const table = [route("/api/things/[id]", ["GET", "DELETE"]), route("/api/things/special", ["PUT"])];
		assert.deepEqual(matchRoute("/api/things/x", table)?.route.methods, ["GET", "DELETE"]);
		assert.deepEqual(matchRoute("/api/things/special", table)?.route.methods, ["PUT"]);
		assert.equal(matchRoute("/api/things/x/extra", table), undefined);
		assert.equal(matchRoute("/api/nothing", table), undefined);
		assert.equal(matchRoute("/api/things/%ZZ", table), undefined, "malformed encoding cannot match");
	});
});
