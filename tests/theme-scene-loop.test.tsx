/**
 * T166 — the live scene loop must stop when nothing can see it. A stubbed
 * rAF queue lets the test drive frames explicitly without a frame clock.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { BUILTIN_THEMES } from "../src/core/index.ts";

const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { ThemeScene, sceneCovered } = await import("../components/theme-scene.tsx");

it("sceneCovered detects the app's real modal surfaces", () => {
	const dom = parseHTML("<html><body><div id='app'></div></body></html>");
	const doc = dom.document as unknown as Document;
	assert.equal(sceneCovered(doc), false);
	const dialog = dom.document.createElement("dialog");
	dialog.setAttribute("open", "");
	dom.document.body.appendChild(dialog);
	assert.equal(sceneCovered(doc), true, "a native open dialog");
	dialog.remove();
	// The real markup: settings dialog / viewers / gallery / note forms all
	// use a div with role=dialog aria-modal=true, never data-open.
	const settings = dom.document.createElement("div");
	settings.setAttribute("role", "dialog");
	settings.setAttribute("aria-modal", "true");
	settings.setAttribute("data-testid", "settings-dialog");
	dom.document.body.appendChild(settings);
	assert.equal(sceneCovered(doc), true, "[role=dialog][aria-modal=true] covers the scene");
	settings.remove();
	assert.equal(sceneCovered(doc), false, "closing the modal uncovers the scene");
	// Active interaction-layer boundaries set aria-modal while they are on top.
	const layer = dom.document.createElement("div");
	layer.setAttribute("role", "dialog");
	layer.setAttribute("aria-modal", "true");
	layer.setAttribute("data-interaction-layer", "settings");
	dom.document.body.appendChild(layer);
	assert.equal(sceneCovered(doc), true, "an active interaction layer covers the scene");
});

it("ThemeScene stops its rAF loop while hidden and resumes on visibilitychange", async () => {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const midnight = BUILTIN_THEMES.find((theme) => theme.id === "midnight")!;
	let hidden = false;
	Object.defineProperty(dom.document, "hidden", { configurable: true, get: () => hidden });
	Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 1200 });
	Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 800 });

	const scheduled = new Map<number, FrameRequestCallback>();
	let nextId = 1;
	let painted = 0;
	const globals: Record<string, unknown> = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		HTMLCanvasElement: dom.window.HTMLCanvasElement, Element: dom.window.Element, Node: dom.window.Node,
		navigator: { userAgent: "fixture", hardwareConcurrency: 8 },
		matchMedia: () => ({
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
		requestAnimationFrame: (callback: FrameRequestCallback) => {
			scheduled.set(nextId, callback);
			return nextId++;
		},
		cancelAnimationFrame: (id: number) => { scheduled.delete(id); },
		MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const canvasProto = dom.window.HTMLCanvasElement.prototype;
	const originalContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	Object.defineProperty(canvasProto, "getContext", { configurable: true, value: () => ({
		clearRect() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, putImageData() {},
		createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
		createRadialGradient: () => ({ addColorStop() {} }), set fillStyle(_value: string) {},
	}) });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	const render = () => root.render(
		<AppearanceProvider initialAppearance={{ theme: midnight.id, glassEffects: true }} initialTheme={midnight}>
			<ThemeScene />
		</AppearanceProvider>,
	);
	const frame = (now: number) => {
		const [id, callback] = [...scheduled.entries()][0] ?? [];
		if (callback === undefined) return;
		scheduled.delete(id!);
		callback(now);
		painted += 1;
	};
	try {
		await act(async () => { render(); });
		await act(async () => { await Promise.resolve(); });
		assert.ok(scheduled.size > 0, "the loop arms a frame on mount");
		frame(1000);
		assert.ok(scheduled.size > 0, "a visible frame re-arms the loop");

		hidden = true;
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("visibilitychange")); });
		assert.equal(scheduled.size, 0, "no frame is pending once the page is hidden");
		const stale = { ...Object.fromEntries(scheduled) };
		assert.deepEqual(Object.keys(stale).length, 0);
		frame(2000);
		assert.equal(scheduled.size, 0, "a stale callback cannot restart the loop");

		hidden = false;
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("visibilitychange")); });
		assert.ok(scheduled.size > 0, "returning to the page re-arms the loop");
		frame(3000);
		assert.ok(scheduled.size > 0, "frames resume after the visibility change");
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
