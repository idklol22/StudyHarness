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

	it("keeps two concurrent handlers on their own request headers", async () => {
		const gate = Promise.withResolvers<void>();
		let aRead: string | null | undefined;
		let bRead: string | null | undefined;
		const routesA = route(async () => {
			await gate.promise;
			aRead = (await shimHeaders()).get("x-probe");
			return Response.json({ ok: true });
		});
		const routesB = route(async () => {
			bRead = (await shimHeaders()).get("x-probe");
			gate.resolve();
			return Response.json({ ok: true });
		});
		const [a, b] = await Promise.all([
			dispatch(request({ "x-probe": "A" }), { env, routes: routesA }),
			dispatch(request({ "x-probe": "B" }), { env, routes: routesB }),
		]);
		assert.equal(a.status, 200);
		assert.equal(b.status, 200);
		assert.equal(aRead, "A", "a handler that resumes after another bound its context still reads its own request");
		assert.equal(bRead, "B");
	});

	it("a malformed cookie escape does not fail the whole request", async () => {
		const routes = route(async () => {
			const jar = await shimCookies();
			assert.equal(jar.get("good")?.value, "yes");
			assert.equal(jar.get("bad")?.value, "%ZZ", "the unparseable value is left raw");
			return Response.json({ ok: true });
		});
		assert.equal((await dispatch(request({ cookie: "bad=%ZZ; good=yes" }), { env, routes })).status, 200);
	});
});
