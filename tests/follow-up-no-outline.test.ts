/**
 * T60: floating follow-up / FloatWindowShell windows never draw a white focus
 * outline or a light border in any focus state. Only docked tiles keep the
 * accent ring; a follow-up is identified by z-order and its token shadow.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { FOLLOW_UP_SHELL_CLASS, followUpWindowClass, FOCUS_RING_CLASS, windowFocusClass } from "../src/core/index.ts";

const NO_RING = [/outline/, /ring-/, /border-border/, /white|light/i];

describe("follow-up windows have no white outline", () => {
	it("the follow-up shell classes never carry a ring, light border or white/light token", () => {
		assert.equal(followUpWindowClass(), FOLLOW_UP_SHELL_CLASS);
		for (const value of [followUpWindowClass(), followUpWindowClass("p-0")]) {
			for (const banned of NO_RING) {
				assert.doesNotMatch(value, banned, `follow-up class unexpectedly matches ${banned}: ${value}`);
			}
		}
	});

	it("the docked-tile accent ring is preserved unchanged", () => {
		assert.equal(windowFocusClass(true), FOCUS_RING_CLASS);
		assert.match(windowFocusClass(true), /outline-2/);
		assert.match(windowFocusClass(true), /var\(--lh-focus\)/);
	});

	it("the helper keeps the shell's layout, fade and token-shadow classes and appends extras", () => {
		const value = followUpWindowClass();
		for (const kept of ["shadow-lg", "rounded-lg", "border-transparent", "min-h-[120px]", "min-w-[200px]", "lh-float-fade"]) {
			assert.ok(value.includes(kept), `follow-up class lost ${kept}: ${value}`);
		}
		assert.equal(followUpWindowClass("p-0"), `${FOLLOW_UP_SHELL_CLASS} p-0`);
	});

	it("FloatWindowShell uses the helper, the docked tile keeps the ring, and the docs say so", () => {
		const sideThread = readFileSync(new URL("../components/side-thread.tsx", import.meta.url), "utf8");
		assert.match(sideThread, /cn\(followUpWindowClass\(className\)\)/);
		assert.ok(!sideThread.includes("border border-border"), "side-thread.tsx still has the white border-border class");
		assert.ok(!sideThread.includes("windowFocusClass("), "side-thread.tsx still calls windowFocusClass(");

		const workspace = readFileSync(new URL("../components/workspace.tsx", import.meta.url), "utf8");
		const dockedSlot = workspace.slice(workspace.indexOf('data-testid="workspace-window" data-window-id={id}'));
		assert.match(dockedSlot.slice(0, 600), /windowFocusClass\(/);

		const doc = readFileSync(new URL("../docs/architecture.md", import.meta.url), "utf8");
		assert.match(doc, /accent focus outline applies to tiled\/docked windows only/i);
		assert.match(doc, /follow-up windows have no border or focus ring/i);
	});
});
