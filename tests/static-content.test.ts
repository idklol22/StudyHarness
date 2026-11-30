/**
 * 01-T169 review fixes 1 & 6 — keep the prerendered content as a regression
 * test. The built HTML must contain route-specific content, not an empty
 * Suspense fallback, and no build-machine data.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	STATIC_CONTENT_MARKERS,
	STATIC_FORBIDDEN_MARKERS,
} from "../src/static-routes.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "out");
const built = existsSync(join(OUT, "index.html"));

const suite = built ? describe : describe.skip;

suite("exported HTML content", () => {
	for (const [file, markers] of Object.entries(STATIC_CONTENT_MARKERS)) {
		it(`${file} ships its real shell`, () => {
			const path = join(OUT, file.replace(/^\//, ""));
			assert.ok(statSync(path).isFile());
			const html = readFileSync(path, "utf8");
			for (const marker of markers) {
				assert.ok(html.includes(marker), `${file} is missing ${marker}`);
			}
			for (const forbidden of STATIC_FORBIDDEN_MARKERS) {
				assert.equal(html.includes(forbidden), false, `${file} baked ${forbidden}`);
			}
		});
	}
});
