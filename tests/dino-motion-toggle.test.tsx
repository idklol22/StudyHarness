/**
 * A reduced-motion change must reset the game's internal mode, not just the
 * React label. Otherwise toggling reduce off re-arms the rAF loop behind an
 * "SPACE OR TAP TO START" prompt — an invisible game with a stale UI.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { registerHooks } from "node:module";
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

const { DinoWidget } = await import("../components/today/widgets/dino-widget.tsx");

it("reducing motion resets the dino so restoring motion does not restart it", async () => {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const mediaListeners = new Set<() => void>();
	const media = {
		matches: false,
		addEventListener(_type: string, listener: () => void) { mediaListeners.add(listener); },
		removeEventListener(_type: string, listener: () => void) { mediaListeners.delete(listener); },
	};
	let rafScheduled = 0;
	const globals: Record<string, unknown> = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		HTMLCanvasElement: dom.window.HTMLCanvasElement, Element: dom.window.Element, Node: dom.window.Node,
		navigator: { userAgent: "fixture", hardwareConcurrency: 8 },
		requestAnimationFrame: () => ++rafScheduled,
		cancelAnimationFrame: () => {},
		MutationObserver: undefined, IntersectionObserver: undefined, ResizeObserver: undefined,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.defineProperty(dom.window, "matchMedia", { configurable: true, value: () => media });
	const canvasProto = dom.window.HTMLCanvasElement.prototype;
	const originalContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	Object.defineProperty(canvasProto, "getContext", { configurable: true, value: () => ({
		clearRect() {}, fillRect() {}, set fillStyle(_value: string) {},
	}) });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => { root.render(<DinoWidget />); });
		const host = dom.document.querySelector('[role="button"]')! as unknown as HTMLElement;
		// T181 — game keys belong to the focused widget, so focus it first.
		await act(async () => { host.focus(); });
		const press = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(press, "key", { value: " " });
		await act(async () => { host.dispatchEvent(press); });
		assert.equal(rafScheduled, 1, "the game starts one animation loop");

		media.matches = true;
		await act(async () => { for (const listener of [...mediaListeners]) listener(); });
		assert.match(host.textContent ?? "", /MOTION REDUCED/);

		media.matches = false;
		await act(async () => { for (const listener of [...mediaListeners]) listener(); });
		assert.equal(rafScheduled, 1, "restoring motion must not resume an idle game");
		assert.match(host.textContent ?? "", /SPACE OR TAP TO START/);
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
