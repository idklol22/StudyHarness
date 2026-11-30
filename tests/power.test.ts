/** T24 (pure): power-state resolution, graph pixel-ratio budget and the
 *  background-defer decision. No DOM, no Electron, no filesystem. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { effectiveGraphPixelRatio, resolvePowerState, shouldDeferBackgroundWork, type PowerState } from "../src/core/power.ts";

describe("resolvePowerState", () => {
	it("Electron monitor wins over the battery", () => {
		assert.equal(resolvePowerState({ monitor: "power", battery: { charging: false } }), "power");
		assert.equal(resolvePowerState({ monitor: "battery", battery: { charging: true } }), "battery");
	});

	it("any discharging battery means battery — not the theme's 20% rule", () => {
		assert.equal(resolvePowerState({ battery: { charging: false } }), "battery");
		assert.equal(resolvePowerState({ battery: { charging: true } }), "power");
	});

	it("unknown / absent sources keep full power", () => {
		assert.equal(resolvePowerState({}), "power");
		assert.equal(resolvePowerState({ monitor: null, battery: null }), "power");
		assert.equal(resolvePowerState({ monitor: "unknown" as PowerState }), "power");
	});
});

describe("effectiveGraphPixelRatio", () => {
	it("clamps the default dpr budget to 1.5 on AC and 1 on battery", () => {
		assert.equal(effectiveGraphPixelRatio(2, "power"), 1.5);
		assert.equal(effectiveGraphPixelRatio(2, "battery"), 1);
	});

	it("clamps a user ratio to [0.5, 2], then caps at 1 on battery", () => {
		assert.equal(effectiveGraphPixelRatio(2, "power", 2), 2);
		assert.equal(effectiveGraphPixelRatio(2, "battery", 2), 1);
		assert.equal(effectiveGraphPixelRatio(1, "battery", 0.5), 0.5);
		assert.equal(effectiveGraphPixelRatio(1, "power", 0.5), 0.5);
	});

	it("honours the low-dpr default without inventing extra work", () => {
		assert.equal(effectiveGraphPixelRatio(1, "power"), 1);
		assert.equal(effectiveGraphPixelRatio(0.75, "battery"), 0.75);
	});

	it("renders at full HiDPI resolution in Tauri while keeping the battery cap", () => {
		assert.equal(effectiveGraphPixelRatio(2, "power", undefined, true), 2);
		assert.equal(effectiveGraphPixelRatio(2, "battery", undefined, true), 1);
		assert.equal(effectiveGraphPixelRatio(1, "power", undefined, true), 1);
		assert.equal(effectiveGraphPixelRatio(2, "power", 0.5, true), 0.5);
	});
});

describe("shouldDeferBackgroundWork", () => {
	it("defers only for a known battery state", () => {
		assert.equal(shouldDeferBackgroundWork("battery"), true);
		assert.equal(shouldDeferBackgroundWork("power"), false);
		assert.equal(shouldDeferBackgroundWork(null), false);
		assert.equal(shouldDeferBackgroundWork("unknown" as PowerState | null), false);
	});
});
