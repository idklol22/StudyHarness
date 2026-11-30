/** The dock content-swap animation is a one-shot like every other enter
 * animation in globals.css; it must disappear under reduced motion too. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

it("dock-variant-in honours prefers-reduced-motion", () => {
	assert.match(css, /\.dock-variant\s*\{[^}]*animation:\s*dock-variant-in/);
	assert.match(
		css,
		/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.dock-variant\s*\{\s*animation:\s*none/,
		"the 120ms dock variant animation must be disabled under reduced motion",
	);
});
