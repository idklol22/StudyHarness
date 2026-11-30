import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dispatch } from "../electron/backend/dispatch.ts";
import type { ApiRoute } from "../electron/backend/routes.gen.ts";

const SECRET = "e".repeat(64);
const env = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: SECRET, LH_APP_ORIGIN: "app://lh" };
const routes: ApiRoute[] = [{
	pattern: "/api/probe",
	module: "fixture",
	methods: ["GET", "POST"],
	handler: {
		GET: () => Response.json({ ok: true }),
		POST: () => Response.json({ ok: true }),
	},
}];

describe("desktop API gate in the dispatcher", () => {
	it("refuses app-origin requests without the exact capability header", async () => {
		for (const value of [undefined, "", "wrong", SECRET + ", " + SECRET]) {
			const headers = new Headers();
			if (value !== undefined) headers.set("x-learnharness-desktop", value);
			const response = await dispatch(new Request("app://lh/api/probe", { headers }), { env, routes });
			assert.equal(response.status, 403, String(value));
			assert.equal(response.headers.get("cache-control"), "no-store");
			assert.match(await response.text(), /trusted LearnHarness window/);
		}
		const authorized = await dispatch(new Request("app://lh/api/probe", { headers: { "x-learnharness-desktop": SECRET } }), { env, routes });
		assert.equal(authorized.status, 200);
	});

	it("refuses a forged cross-origin Origin header even with the capability", async () => {
		const response = await dispatch(new Request("app://lh/api/probe", {
			headers: { "x-learnharness-desktop": SECRET, origin: "https://thirdparty.invalid" },
		}), { env, routes });
		assert.equal(response.status, 403);
	});

	it("accepts Chromium's Origin: null only with the exact capability header", async () => {
		const allowed = await dispatch(new Request("app://lh/api/probe", {
			method: "POST", headers: { origin: "null", "x-learnharness-desktop": SECRET },
		}), { env, routes });
		assert.equal(allowed.status, 200);

		for (const headers of [
			new Headers({ origin: "null" }),
			new Headers({ origin: "null", "x-learnharness-desktop": "wrong" }),
			new Headers({ origin: "null", "x-learnharness-desktop": SECRET + ", " + SECRET }),
		]) {
			const response = await dispatch(new Request("app://lh/api/probe", { method: "POST", headers }), { env, routes });
			assert.equal(response.status, 403, JSON.stringify(headers));
			assert.match(await response.text(), /trusted LearnHarness window/);
		}
	});

	it("never honours the desktop capability for a request to another origin", async () => {
		// A non-app origin keeps the browser-only policy: the copied secret is
		// meaningless, and a cross-site write is still refused.
		const response = await dispatch(new Request("http://127.0.0.1:3000/api/probe", {
			method: "POST",
			headers: {
				"x-learnharness-desktop": SECRET,
				origin: "https://thirdparty.invalid",
				"sec-fetch-site": "cross-site",
			},
		}), { env, routes });
		assert.equal(response.status, 403);
		assert.match(await response.text(), /Cross-site requests/);
	});

	it("keeps browser-only mode unchanged when no desktop capability is configured", async () => {
		const browserEnv = { LH_DATA_DIR: "/tmp/lh-gate-test" };
		const response = await dispatch(new Request("http://127.0.0.1:3000/api/probe"), { env: browserEnv, routes });
		assert.equal(response.status, 200);
	});
});
