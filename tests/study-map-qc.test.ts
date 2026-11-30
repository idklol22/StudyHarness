/** QC-r1 map regressions: explicit camera commands own the camera, focus
 *  fades reverse from their current alpha, and labels never split a surrogate. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { shortLabel } from "../components/study/subject-map-graph.ts";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("QC-r1 subject map", () => {
	it("fit, zoom and refresh cancel the focus glide and wheel animation", () => {
		const map = source("../components/study/subject-map.tsx");
		assert.match(map, /const cancelCameraAnimations = useCallback\(\(\) => \{\s*cancelWheelAnimation\(\);\s*cancelFocusAnimations\(\);/);
		const fit = map.slice(map.indexOf("const fit = useCallback"), map.indexOf("fitRef.current = fit"));
		assert.match(fit, /cancelCameraAnimations\(\)/);
		const glide = map.slice(map.indexOf("const glideCamera = useCallback"), map.indexOf("/** Clear focus"));
		assert.match(glide, /cancelWheelAnimation\(\)/);
	});

	it("reverses a focus fade from its current alpha", () => {
		const map = source("../components/study/subject-map.tsx");
		const fade = map.slice(map.indexOf("const fadeFocus = useCallback"), map.indexOf("/** Glide the camera"));
		assert.match(fade, /const from = focusAlphaRef\.current/);
		assert.match(fade, /from \+ \(to - from\) \* easeInOutCubic\(p\)/);
	});

	it("truncates labels on code-point boundaries", () => {
		const many = "🎉".repeat(26);
		const result = shortLabel(many);
		assert.equal(result, `${"🎉".repeat(23)}…`);
		assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(result), "no lone high surrogate");
		assert.equal(shortLabel("short"), "short");
	});
});
