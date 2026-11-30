/** Regression gate for the Windows installer recipe: a fresh checkout must
 *  generate the plugin payloads before build-backend's core-plugin smoke, run
 *  both static/backend gates, and package with electron-builder --win (NSIS).
 *  No Next standalone server is part of the serverless payload. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };

describe("desktop Windows dist recipe", () => {
	it("prepares plugins, builds both halves, runs the smoke gates and packs NSIS", () => {
		const script = pkg.scripts["desktop:dist:win"];
		assert.ok(script, "desktop:dist:win exists");
		for (const step of [
			"plugins:setup", "plugins:build-core", "plugins:build-authoring",
			"build:static", "backend:build", "verify-static.mts", "gate-desktop-payload.mjs",
			"electron-builder --win", "--publish never",
		]) {
			assert.ok(script.includes(step), `desktop:dist:win must run ${step}`);
		}
		assert.ok(script.indexOf("plugins:build-core") < script.indexOf("backend:build"), "core plugins must exist before build-backend/smoke-server");
		assert.ok(!script.includes("build-server"), "the legacy Next standalone server must not be built");
	});

	it("keeps the older shared backend recipe intact for CI", () => {
		const backend = pkg.scripts["backend:build"];
		assert.ok(backend, "backend:build exists");
		for (const step of ["gen-api-routes.mjs", "gen-static-routes.mjs", "build-backend.mjs", "smoke-server.mjs"]) {
			assert.ok(backend.includes(step), `backend:build must run ${step}`);
		}
	});
});
