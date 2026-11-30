import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dispatch } from "../electron/backend/dispatch.ts";
import type { ApiRoute } from "../electron/backend/routes.gen.ts";

const SECRET = "d".repeat(64);
const env = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: SECRET, LH_APP_ORIGIN: "app://lh" };
const headers = { "x-learnharness-desktop": SECRET };
const request = (path: string, method = "GET") => new Request(`app://lh${path}`, { method, headers });

function table(handler: (request: Request, context: { params: Promise<Record<string, string | string[]>> }) => unknown, methods = ["GET"]): ApiRoute[] {
	return [{ pattern: "/api/probe/[id]", module: "fixture", methods, handler: Object.fromEntries(methods.map((m) => [m, handler])) }];
}

describe("backend dispatcher", () => {
	it("runs the handler with a Next-style params promise and returns its Response", async () => {
		let seen: Record<string, string | string[]> | undefined;
		const response = await dispatch(request("/api/probe/abc"), {
			env,
			routes: table(async (_request, context) => {
				seen = await context.params;
				return Response.json({ ok: true }, { status: 201, headers: { "x-probe": "yes" } });
			}),
		});
		assert.equal(response.status, 201);
		assert.equal(response.headers.get("x-probe"), "yes");
		assert.deepEqual(await response.json(), { ok: true });
		assert.deepEqual(seen, { id: "abc" });
	});

	it("returns 404 for an unknown path and 405 with Allow for a known path's missing method", async () => {
		const routes = table(() => Response.json({}), ["POST"]);
		const missing = await dispatch(request("/api/nowhere"), { env, routes });
		assert.equal(missing.status, 404);
		assert.match(await missing.text(), /Not Found/);

		const wrongMethod = await dispatch(request("/api/probe/abc", "GET"), { env, routes });
		assert.equal(wrongMethod.status, 405);
		assert.equal(wrongMethod.headers.get("allow"), "POST");
		assert.match(await wrongMethod.text(), /Method Not Allowed/);

		const allowed = await dispatch(request("/api/probe/abc", "POST"), { env, routes });
		assert.equal(allowed.status, 200);
	});

	it("turns a thrown error into a 500 with no stack in the body", async () => {
		const original = console.error;
		const logged: string[] = [];
		console.error = (line: string) => logged.push(String(line));
		try {
			const response = await dispatch(request("/api/probe/abc"), {
				env,
				routes: table(() => { throw new Error("SECRET STACK TRACE\n    at fixture"); }),
			});
			assert.equal(response.status, 500);
			const body = await response.text();
			assert.equal(body, JSON.stringify({ error: "Internal Server Error" }));
			assert.ok(!body.includes("SECRET STACK TRACE"));
			assert.equal(logged.length, 1);
			assert.match(logged[0]!, /SECRET STACK TRACE/);
		} finally {
			console.error = original;
		}
	});

	it("returns a handler's streaming Response unchanged", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("first"));
				controller.close();
			},
		});
		const response = await dispatch(request("/api/probe/abc"), {
			env,
			routes: table(() => new Response(body, { headers: { "Content-Type": "text/event-stream" } })),
		});
		assert.equal(response.headers.get("content-type"), "text/event-stream");
		const reader = response.body!.getReader();
		assert.equal(new TextDecoder().decode((await reader.read()).value), "first");
		assert.equal((await reader.read()).done, true);
	});
});
