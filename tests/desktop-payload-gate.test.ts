/** Packaging must fail unless BOTH the renderer and backend payloads ship. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const gate = fileURLToPath(new URL("../scripts/gate-desktop-payload.mjs", import.meta.url));
const run = (resources: string) => spawnSync(process.execPath, [gate, "--resources", resources], { encoding: "utf8" });

describe("desktop payload packaging gate", () => {
	it("refuses a package missing either half of the payload", () => {
		const resources = fs.mkdtempSync(path.join(os.tmpdir(), "lh-gate-"));
		try {
			let result = run(resources);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /backend.*dispatch\.mjs/);
			assert.match(result.stderr, /out.*index\.html/);

			for (const file of ["backend/host.cjs", "backend/bridge.cjs", "backend/dist/dispatch.mjs", "backend/dist/src/agent/pdf-render/render-worker.mjs"]) {
				fs.mkdirSync(path.dirname(path.join(resources, file)), { recursive: true });
				fs.writeFileSync(path.join(resources, file), "fixture");
			}
			result = run(resources);
			assert.equal(result.status, 1, "still missing out/");
			assert.doesNotMatch(result.stderr, /dispatch\.mjs/);
			assert.match(result.stderr, /out.*favicon\.ico/, "the favicon is part of the static payload");

			fs.mkdirSync(path.join(resources, "out"), { recursive: true });
			fs.writeFileSync(path.join(resources, "out", "index.html"), "<html></html>");
			assert.equal(run(resources).status, 1, "index.html alone is not enough");
			fs.writeFileSync(path.join(resources, "out", "favicon.ico"), "icon");
			assert.equal(run(resources).status, 0);
		} finally {
			fs.rmSync(resources, { recursive: true, force: true });
		}
	});
});
