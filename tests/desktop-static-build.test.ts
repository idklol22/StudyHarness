/** build-static.mjs parks route handlers outside app/ for `output: export`
 *  and restores them in finally. A stale parking dir from an interrupted
 *  build must not make every future static build impossible. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/build-static.mjs", import.meta.url));
const source = fs.readFileSync(script, "utf8");

describe("static build staging", () => {
	it("reclaims a stale .static-excluded and restores the parked sources", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-static-build-"));
		try {
			fs.mkdirSync(path.join(root, "app", "api"), { recursive: true });
			fs.writeFileSync(path.join(root, "app", "api", "route.ts"), "export const GET = () => new Response();");
			fs.writeFileSync(path.join(root, "proxy.ts"), "export default {};");
			fs.writeFileSync(path.join(root, "instrumentation.ts"), "export const register = () => {};");
			// The real build invokes <root>/node_modules/next/dist/bin/next.
			const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
			fs.mkdirSync(path.dirname(nextBin), { recursive: true });
			fs.writeFileSync(nextBin, "process.exit(0);\n");
			// Left behind by a previously killed build.
			fs.mkdirSync(path.join(root, ".static-excluded", "api"), { recursive: true });
			fs.writeFileSync(path.join(root, ".static-excluded", "api", "stale.ts"), "stale");

			const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
			assert.equal(result.status, 0, result.stderr || result.stdout);
			assert.ok(fs.existsSync(path.join(root, "app", "api", "route.ts")), "the API tree is restored");
			assert.ok(fs.existsSync(path.join(root, "proxy.ts")), "proxy.ts is restored");
			assert.ok(fs.existsSync(path.join(root, "instrumentation.ts")), "instrumentation.ts is restored");
			assert.equal(fs.existsSync(path.join(root, ".static-excluded")), false, "no staging dir is left behind");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("restores parked sources even when the build fails", () => {
		assert.match(source, /finally\s*\{\s*restore\(\);\s*\}/, "restore always runs");
	});
});
