/**
 * 01-T169 — build the Electron renderer as a static export.
 *
 * `output: "export"` cannot carry route handlers, a proxy or server
 * instrumentation (they need a Request / Node server). The API handlers are
 * bundled separately by lane CA and served from app://lh/api/*, so for this
 * build we park those files outside app/ and put them back in `finally` —
 * even if the build fails. The normal `npm run build` is untouched.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const parking = join(root, ".static-excluded");
const excluded = [
	["app/api", join(parking, "api")],
	["proxy.ts", join(parking, "proxy.ts")],
	["instrumentation.ts", join(parking, "instrumentation.ts")],
];
const moved = [];

function exclude() {
	// A build killed mid-flight leaves the parked source tree behind. Without
	// this reclaim, renameSync('app/api', '.static-excluded/api') fails with
	// EPERM/EEXIST forever and no static build can ever start again. This is
	// our own generated staging dir, never user data.
	if (existsSync(parking)) rmSync(parking, { recursive: true, force: true });
	mkdirSync(parking, { recursive: true });
	for (const [from, to] of excluded) {
		const source = join(root, from);
		if (!existsSync(source)) continue;
		renameSync(source, to);
		moved.push([from, to]);
	}
}

function restore() {
	for (const [from, to] of moved.reverse()) {
		if (existsSync(to)) renameSync(to, join(root, from));
	}
	rmSync(parking, { recursive: true, force: true });
}

exclude();
let status = 0;
try {
	const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");
	const result = spawnSync(process.execPath, [nextBin, "build"], {
		cwd: root,
		env: { ...process.env, LH_STATIC_EXPORT: "1" },
		stdio: "inherit",
	});
	status = result.status ?? (result.error ? 1 : 0);
	if (result.error) console.error(result.error);
} finally {
	restore();
}
process.exit(status);
