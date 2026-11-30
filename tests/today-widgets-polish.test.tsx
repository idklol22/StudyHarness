/**
 * Widget polish: the dino input gate must match its animation gate (no frozen
 * running game), keyboard users get Enter as well as Space, and the canvas
 * tiles that act on click must expose a button role.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { isLowPower } = await import("../components/today/widgets/shared.ts");
const { dinoCanAnimate, dinoTimerMode, DinoWidget } = await import("../components/today/widgets/dino-widget.tsx");
const { PondWidget } = await import("../components/today/widgets/pond-widget.tsx");
const { CloudsWidget } = await import("../components/today/widgets/clouds-widget.tsx");

const dinoSource = readFileSync(new URL("../components/today/widgets/dino-widget.tsx", import.meta.url), "utf8");

/** A complete game state; only the gate inputs matter here. */
const game = (over: Partial<Parameters<typeof dinoCanAnimate>[0]> = {}): Parameters<typeof dinoCanAnimate>[0] => ({
	mode: "running",
	y: 0,
	vy: 0,
	held: false,
	paused: false,
	visible: true,
	tabHidden: false,
	reduced: false,
	distance: 0,
	spawnIn: 0,
	cacti: [],
	frame: 0,
	...over,
});

/** Temporarily replace navigator to exercise the hardware gate. */
function withNavigator<T>(value: unknown, run: () => T): T {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
	try { return run(); } finally {
		if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
		else Reflect.deleteProperty(globalThis, "navigator");
	}
}

describe("dino animation gate", () => {
	it("treats one/two cores or little memory as low power", () => {
		assert.equal(isLowPower(null), false);
		assert.equal(isLowPower(undefined), false);
		assert.equal(isLowPower({}), false);
		assert.equal(isLowPower({ hardwareConcurrency: 8 }), false);
		assert.equal(isLowPower({ hardwareConcurrency: 2 }), true);
		assert.equal(isLowPower({ hardwareConcurrency: 1 }), true);
		assert.equal(isLowPower({ deviceMemory: 2 }), true);
		assert.equal(isLowPower({ deviceMemory: 4 }), false);
	});

	it("refuses to animate for reduced motion, a hidden tab or an offscreen tile", () => {
		withNavigator({ hardwareConcurrency: 8 }, () => {
			assert.equal(dinoCanAnimate(game()), true);
			assert.equal(dinoCanAnimate(game({ reduced: true })), false);
			assert.equal(dinoCanAnimate(game({ tabHidden: true })), false);
			assert.equal(dinoCanAnimate(game({ visible: false })), false);
		});
	});

	it("never leaves a low-power or reduced-motion game frozen in running", () => {
		withNavigator({ hardwareConcurrency: 1 }, () => {
			assert.equal(dinoCanAnimate(game()), false, "no rAF loop on low power");
			assert.equal(dinoTimerMode(game()), true, "the explicit-start timer keeps it moving");
		});
		withNavigator({ hardwareConcurrency: 8 }, () => {
			assert.equal(dinoCanAnimate(game()), true);
			assert.equal(dinoTimerMode(game()), false, "a normal game uses rAF, not the timer");
			assert.equal(dinoTimerMode(game({ reduced: true })), true, "reduced motion takes the slow path");
			assert.equal(dinoTimerMode(game({ paused: true })), false);
			assert.equal(dinoTimerMode(game({ tabHidden: true })), false, "a hidden tab gets no loop");
			assert.equal(dinoTimerMode(game({ visible: false })), false, "an offscreen tile gets no loop");
		});
	});
});

describe("interactive tile accessibility", () => {
	function role(html: string): { role: string | null; label: string | null } {
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		const host = doc.querySelector('[tabindex="0"]');
		assert.ok(host, "an interactive host rendered");
		return { role: host!.getAttribute("role"), label: host!.getAttribute("aria-label") };
	}

	it("gives the dino game a button role and Enter as well as Space/ArrowUp", () => {
		const host = role(renderToStaticMarkup(React.createElement(DinoWidget)));
		assert.equal(host.role, "button");
		assert.match(host.label ?? "", /Enter/);
		assert.equal((dinoSource.match(/event\.key !== "Enter"/g) ?? []).length, 2, "both keydown and keyup handle Enter");
	});

	it("gives the ripple tiles button roles instead of image roles", () => {
		assert.equal(role(renderToStaticMarkup(React.createElement(PondWidget, { date: "2026-11-29" }))).role, "button");
		assert.equal(role(renderToStaticMarkup(React.createElement(CloudsWidget))).role, "button");
	});

	it("keeps the dino focus ring inside the rounded tile in wide and big sizes", () => {
		const html = renderToStaticMarkup(React.createElement(DinoWidget));
		const host = parseHTML(`<html><body>${html}</body></html>`).document.querySelector('[role="button"]')!;
		assert.match(host.className, /ring-inset/, "the ring is inset, not clipped by the big tile");
		assert.match(host.className, /rounded-\[inherit\]/, "the ring follows the tile's 18px radius");
	});
});
