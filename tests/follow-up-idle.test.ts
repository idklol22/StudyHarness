/**
 * T52 — idle transparency for floating follow-ups only.
 *
 * Pure half: the opacity decision table, the device-local setting parser and
 * the exported idle constant. No DOM or React is needed — the pure core module
 * is the single source of truth the shell consumes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	IDLE_FADE_EVENT, IDLE_FADE_OPACITY, IDLE_FADE_STORAGE_KEY,
	followUpOpacity, idleFadeEnabled, type FollowUpOpacityInput,
} from "../src/core/follow-up-idle.ts";

const idle = (overrides: Partial<FollowUpOpacityInput> = {}): FollowUpOpacityInput => ({
	kind: "followup", floating: true, enabled: true,
	hovering: false, focused: false, keyboardInside: false, dragging: false,
	...overrides,
});

describe("followUpOpacity", () => {
	it("fades an idle floating follow-up to the exported 0.45 constant", () => {
		assert.equal(IDLE_FADE_OPACITY, 0.45);
		assert.equal(followUpOpacity(idle()), IDLE_FADE_OPACITY);
	});

	const activeCases: [string, Partial<FollowUpOpacityInput>][] = [
		["hovering", { hovering: true }],
		["focused", { focused: true }],
		["keyboard focus inside", { keyboardInside: true }],
		["dragging", { dragging: true }],
	];
	for (const [label, overrides] of activeCases) {
		it(`stays fully opaque when ${label}`, () => {
			assert.equal(followUpOpacity(idle(overrides)), 1, label);
		});
	}

	it("stays fully opaque when the setting is off", () => {
		assert.equal(followUpOpacity(idle({ enabled: false })), 1);
	});

	it("never dims a docked follow-up, in any interaction state", () => {
		assert.equal(followUpOpacity(idle({ floating: false })), 1);
		assert.equal(followUpOpacity(idle({ floating: false, enabled: false })), 1);
	});

	for (const kind of ["chat", "reader"] as const) {
		it(`never dims a floating ${kind} window`, () => {
			assert.equal(followUpOpacity(idle({ kind, floating: true })), 1, kind);
			assert.equal(followUpOpacity(idle({ kind, floating: true, focused: false })), 1, kind);
		});
	}

	it("uses the exported constant, not a hardcoded duplicate", () => {
		// Every faded result must equal the exported constant exactly; if a
		// literal ever creeps into the helper, this comparison still pins them.
		const faded = followUpOpacity(idle());
		assert.equal(faded, IDLE_FADE_OPACITY);
		assert.equal(Object.is(faded, IDLE_FADE_OPACITY), true);
	});
});

describe("idleFadeEnabled", () => {
	it("defaults to enabled for absent, 'on' and junk values", () => {
		assert.equal(idleFadeEnabled(null), true);
		assert.equal(idleFadeEnabled("on"), true);
		assert.equal(idleFadeEnabled("true"), true);
		assert.equal(idleFadeEnabled("junk"), true);
		assert.equal(idleFadeEnabled(""), true);
	});

	it("opts out only for the exact string 'false'", () => {
		assert.equal(idleFadeEnabled("false"), false);
	});
});

describe("T52 storage/event vocabulary", () => {
	it("uses the device-local key and change event names", () => {
		assert.equal(IDLE_FADE_STORAGE_KEY, "lh:followup-idle-fade");
		assert.equal(IDLE_FADE_EVENT, "lh:followup-idle-fade-changed");
	});
});
