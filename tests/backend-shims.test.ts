import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dispatch } from "../electron/backend/dispatch.ts";
import { cookies as shimCookies, headers as shimHeaders } from "../electron/backend/next-shims.ts";
import { NextResponse } from "../electron/backend/next-shims.ts";
import type { ApiRoute } from "../electron/backend/routes.gen.ts";

const SECRET = "f".repeat(64);
const env = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: SECRET, LH_APP_ORIGIN: "app://lh" };
const request = (headers: Record<string, string> = {}) => new Request("app://lh/api/probe", {
	headers: { "x-learnharness-desktop": SECRET, ...headers },
});
function route(handler: () => unknown): ApiRoute[] {
	return [{ pattern: "/api/probe", module: "fixture", methods: ["GET"], handler: { GET: handler } }];
}

describe("next/headers shim in the backend dispatcher", () => {
	it("binds the live request headers for one handler call and detaches afterwards", async () => {
		const routes = route(async () => {
			assert.equal((await shimHeaders()).get("x-probe"), "yes");
			return Response.json({ ok: true });
		});
		assert.equal((await dispatch(request({ "x-probe": "yes" }), { env, routes })).status, 200);
		assert.equal((await shimHeaders()).get("x-probe"), null, "headers never leak to the next request");
	});

	it("writes Set-Cookie on the response instead of forging the request Cookie", async () => {
		const routes = route(async () => {
			const jar = await shimCookies();
			assert.equal(jar.get("theme")?.value, "dark");
			jar.set("session", "abc");
			jar.delete("theme");
			const response = NextResponse.json({ ok: true });
			const nextCookies = (response as unknown as { cookies: { set(name: string, value: string): unknown } }).cookies;
			nextCookies.set("extra", "1");
			assert.equal((await shimHeaders()).get("cookie"), "theme=dark", "request cookies stay intact");
			return response;
		});
		const response = await dispatch(request({ cookie: "theme=dark" }), { env, routes });
		assert.deepEqual(response.headers.getSetCookie().sort(), [
			"extra=1; Path=/", "session=abc; Path=/", "theme=; Path=/; Max-Age=0",
		]);
		assert.equal((await shimHeaders()).get("cookie"), null);
	});
});
