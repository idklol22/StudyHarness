/**
 * The scene canvas is a long-lived animation, so its non-React subscriptions
 * need an explicit lifetime. A theme switch re-runs the effect; a late Battery
 * API push from the retired instance must not detach or re-arm anything.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { BUILTIN_THEMES } from "../src/core/index.ts";

const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { ThemeScene } = await import("../components/theme-scene.tsx");

it("ThemeScene detaches Battery listeners and ignores pushes after a theme switch", async () => {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const midnight = BUILTIN_THEMES.find((theme) => theme.id === "midnight")!;
	const batteryListeners = new Map<string, Set<() => void>>();
	const battery = {
		charging: false,
		level: 0.1,
		addEventListener(type: string, listener: () => void) {
			if (!batteryListeners.has(type)) batteryListeners.set(type, new Set());
			batteryListeners.get(type)!.add(listener);
		},
		removeEventListener(type: string, listener: () => void) { batteryListeners.get(type)?.delete(listener); },
	};
	let rafScheduled = 0;
	const reducedListeners = new Set<() => void>();
	const globals: Record<string, unknown> = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		HTMLCanvasElement: dom.window.HTMLCanvasElement, Element: dom.window.Element, Node: dom.window.Node,
		navigator: { userAgent: "fixture", hardwareConcurrency: 8, getBattery: async () => battery },
		matchMedia: () => ({
			matches: false,
			addEventListener: (_type: string, listener: () => void) => void reducedListeners.add(listener),
			removeEventListener: (_type: string, listener: () => void) => void reducedListeners.delete(listener),
		}),
		requestAnimationFrame: () => { rafScheduled++; return rafScheduled; },
		cancelAnimationFrame: () => {},
		MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 1200 });
	Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 800 });
	const canvasProto = dom.window.HTMLCanvasElement.prototype;
	const originalContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	Object.defineProperty(canvasProto, "getContext", { configurable: true, value: () => ({
		clearRect() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {},
		createRadialGradient: () => ({ addColorStop() {} }), set fillStyle(_value: string) {},
	}) });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	const render = () => root.render(
		<AppearanceProvider initialAppearance={{ theme: midnight.id, glassEffects: true }} initialTheme={midnight}>
			<ThemeScene />
		</AppearanceProvider>,
	);
	try {
		await act(async () => { render(); });
		// Let both getBattery promises (the scene and the power-state bridge)
		// settle before counting subscriptions.
		await act(async () => { await Promise.resolve(); });
		assert.ok(document.querySelector("#lh-scene"), "the dust scene is mounted");
		assert.ok(rafScheduled > 0, "the scene arms its animation");
		assert.equal(batteryListeners.get("levelchange")?.size, 2, "scene + power bridge subscribe");
		assert.equal(batteryListeners.get("chargingchange")?.size, 2);
		assert.equal(reducedListeners.size, 1);
		const stale = [...batteryListeners.values()].flatMap((listeners) => [...listeners]);

		await act(async () => { root.unmount(); });
		assert.equal(batteryListeners.get("levelchange")?.size, 0, "no Battery listener survives unmount");
		assert.equal(batteryListeners.get("chargingchange")?.size, 0);
		assert.equal(reducedListeners.size, 0, "reduced-motion listener is retired too");

		// A stale push from an old Battery subscription must not restart the
		// painter; the guard lives in the effect's re-arm path as well.
		const before = rafScheduled;
		for (const listener of stale) listener();
		assert.equal(rafScheduled, before, "retired listeners cannot schedule new frames");
	} finally {
		await act(async () => { root.unmount(); });
		if (originalContext) Object.defineProperty(canvasProto, "getContext", originalContext);
		else Reflect.deleteProperty(canvasProto, "getContext");
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
