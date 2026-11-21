/**
 * T44: no window is ever dimmed for being unfocused. The accent outline is the
 * only focus cue; these guards keep the dimming classes from creeping back.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { FOCUS_RING_CLASS, windowFocusClass } from "../src/core/index.ts";

describe("workspace focus styling", () => {
	it("returns only the accent outline for the active window and nothing otherwise", () => {
		const active = windowFocusClass(true);
		assert.equal(active, FOCUS_RING_CLASS);
		assert.match(active, /outline-2/);
		assert.match(active, /var\(--lh-focus\)/);
		assert.equal(windowFocusClass(false), "");
		for (const value of [active, windowFocusClass(false)]) {
			assert.doesNotMatch(value, /(opacity|brightness|grayscale|filter|dim)/i);
		}
	});

	it("both window call sites use the helper without focus dimming classes", () => {
		for (const file of ["components/workspace.tsx", "components/side-thread.tsx"]) {
			const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
			assert.match(source, /windowFocusClass\(/);
			for (const banned of ["opacity-30", "hover:opacity-100", "focus-within:opacity-100"]) {
				assert.ok(!source.includes(banned), `${file} still contains ${banned}`);
			}
		}
	});

	it("the architecture doc no longer advertises the 30% opacity treatment", () => {
		const doc = readFileSync(new URL("../docs/architecture.md", import.meta.url), "utf8");
		assert.ok(!doc.includes("30% opacity"));
		assert.match(doc, /full opacity/i);
		assert.match(doc, /accent focus outline/i);
	});
});
