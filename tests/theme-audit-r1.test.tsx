/**
 * 01-AQB-r1 regressions — scene lifecycle and theme tuning.
 * Source assertions pin the lifecycle rules that need a real canvas/frame
 * clock; linkedom render tests in theme-scene-loop.test.tsx cover behaviour.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";

const src = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

it("a chunked scene paints the theme background if its import never installs a painter", () => {
	const scene = src("../components/theme-scene.tsx");
	assert.match(scene, /const paintBackdrop = \(\)/, "a solid fallback painter exists");
	assert.match(scene, /if \(painter !== idlePainter\) \{[\s\S]{0,160}\} else paintBackdrop\(\);/,
		"the canvas is filled while the extra-scene chunk is pending or failed");
	assert.match(scene, /getContext\("2d", \{ alpha: scene === "dust" \|\| scene === "smoke" \}\)/,
		"extra scenes are opaque, so the fallback fill is required");
});

it("sceneCovered is sampled by the poll, not on every animation frame", () => {
	const scene = src("../components/theme-scene.tsx");
	assert.match(scene, /let covered = sceneCovered\(document\)/);
	assert.match(scene, /const paused = \(\) => document\.hidden \|\| blurOld \|\| covered/, "the frame gate uses the cached flag");
	assert.doesNotMatch(scene, /const paused = \(\) => document\.hidden \|\| blurOld \|\| sceneCovered\(document\)/);
	assert.match(scene, /coverTimer = window\.setInterval\(\(\) => \{\s*covered = sceneCovered\(document\)/);
	assert.match(scene, /const run = \(\) => \{[\s\S]{0,220}covered = sceneCovered\(document\)/,
		"re-arm events refresh the flag without a per-frame query");
});

it("Grove drives its flying leaves with a real frame delta", () => {
	const grove = src("../components/theme-scenes/grove.ts");
	assert.doesNotMatch(grove, /dt = 0/, "dt is no longer pinned to zero");
	assert.match(grove, /const dt = lastMs \? Math\.min\(0\.05, Math\.max\(0, \(tMs - lastMs\) \/ 1000\)\) : 0/);
	assert.match(grove, /lastMs = tMs/);
});

it("theme catalog refresh keeps the newest response authoritative", () => {
	const appearance = src("../components/settings/appearance.tsx");
	assert.match(appearance, /const id = \+\+refreshSeq\.current/, "each refresh gets a sequence");
	assert.match(appearance, /id !== refreshSeq\.current\) return/);
	assert.match(appearance, /id === refreshSeq\.current && Array\.isArray\(body\.themes\)/);
});

it("the font menu cannot commit an invisible row while fonts enumerate", () => {
	const menu = src("../components/settings/model-menu.tsx");
	assert.match(menu, /if \(families === undefined\) \{[\s\S]{0,180}e\.preventDefault\(\);[\s\S]{0,80}e\.stopPropagation\(\);/);
});

it("a failed theme removal is reported instead of silently failing", () => {
	const cards = src("../components/settings/theme-cards.tsx");
	assert.match(cards, /setRemoveError\(null\)/);
	assert.match(cards, /if \(res\?\.ok\) \{[\s\S]{0,80}onRemoved\(theme\)/);
	assert.match(cards, /setRemoveError\(res \?/);
	assert.match(cards, /data-testid="theme-remove-error"/);
});
