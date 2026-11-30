import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const roots = ["app", "src", "lib", "components"];
function walk(dir: string, out: string[] = []): string[] {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else if (/\.tsx?$/.test(e.name)) out.push(p);
	}
	return out;
}
const files = roots.flatMap((r) => walk(r));

test("runtime data paths are opted out of Turbopack tracing/watching", () => {
	const bad: string[] = [];
	for (const f of files) {
		readFileSync(f, "utf8").split("\n").forEach((line, i) => {
			if (/path\.(join|resolve)\([^()]*PATHS\.(study|data|graph|debug)\b/.test(line) && !line.includes("turbopackIgnore")) bad.push(`${f}:${i + 1}`);
		});
	}
	assert.deepEqual(bad, []);
});

test("no module imports from the runtime data/ directory", () => {
	const bad = files.filter((f) => /(?:from|import\(|require\()\s*["'](?:\.\.?\/)+data\//.test(readFileSync(f, "utf8")));
	assert.deepEqual(bad, []);
});
