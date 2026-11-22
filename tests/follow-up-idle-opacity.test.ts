/**
 * T61 — idle floating follow-ups fade to ~0.2 opacity.
 *
 * The retune is only the constant and the transition duration: the decision
 * logic stays T52's single source of truth, the device-local opt-out keeps
 * working, and every other window stays fully opaque. This suite pins the new
 * level, the opaque cases, and the doc/CSS figures that describe them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	IDLE_FADE_OPACITY, followUpOpacity, type FollowUpOpacityInput,
} from "../src/core/follow-up-idle.ts";

const idle = (overrides: Partial<FollowUpOpacityInput> = {}): FollowUpOpacityInput => ({
	kind: "followup", floating: true, enabled: true,
	hovering: false, focused: false, keyboardInside: false, dragging: false,
	...overrides,
});

describe("T61 idle fade level", () => {
	it("exports 0.2 and fades a fully idle floating follow-up to it", () => {
		assert.equal(IDLE_FADE_OPACITY, 0.2);
		assert.equal(followUpOpacity(idle()), 0.2);
	});

	const opaqueCases: [string, Partial<FollowUpOpacityInput>][] = [
		["hovering", { hovering: true }],
		["focused", { focused: true }],
		["keyboard focus inside", { keyboardInside: true }],
		["dragging", { dragging: true }],
		["the setting is off", { enabled: false }],
		["docked", { floating: false }],
		["a floating chat window", { kind: "chat" }],
		["a floating reader window", { kind: "reader" }],
	];
	for (const [label, overrides] of opaqueCases) {
		it(`stays fully opaque when ${label}`, () => {
			assert.equal(followUpOpacity(idle(overrides)), 1, label);
		});
	}
});

describe("T61 documentation and CSS", () => {
	it("documents 0.2 rather than 0.45 opacity", () => {
		const doc = readFileSync(new URL("../docs/architecture.md", import.meta.url), "utf8");
		assert.equal(doc.includes("0.45 opacity"), false);
		assert.match(doc, /0\.2 opacity/);
	});

	it("fades over 80ms and keeps the reduced-motion override", () => {
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		const rule = css.match(/\.lh-float-fade\s*\{([^}]*)\}/)?.[1];
		assert.ok(rule, ".lh-float-fade rule exists");
		assert.match(rule, /transition:\s*opacity 80ms ease-out/);
		assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.lh-float-fade\s*\{\s*transition:\s*none;/);
	});
});
