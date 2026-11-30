/**
 * T181 — the dino game owns Space / ArrowUp / ArrowDown only while its tile
 * is focused (or hovered), and global shortcuts must never eat those keys.
 * UI tests use linkedom; linkedom has no KeyboardEvent, so use the same shim
 * pattern as tests/study-space-drag-ui.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

type Harness = {
	dom: ReturnType<typeof parseHTML>;
	host: HTMLElement;
	canvas: HTMLCanvasElement;
	paint: () => Array<[number, number]>;
	key: (type: string, value: string, extra?: KeyboardEventInit) => KeyboardEvent;
	tick: (now: number) => Promise<void>;
	press: (value: string) => Promise<KeyboardEvent>;
	rafScheduled: () => number;
	focus: () => Promise<void>;
	hover: () => Promise<void>;
	cleanup: () => Promise<void>;
};

async function mount(reduced = false): Promise<Harness> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const win = dom.window as unknown as Window & typeof globalThis;
	if (typeof (win as { KeyboardEvent?: unknown }).KeyboardEvent !== "function") {
		const BaseEvent = (win as unknown as { Event: typeof Event }).Event;
		class ShimKeyboardEvent extends BaseEvent {
			key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean;
			constructor(type: string, init: KeyboardEventInit = {}) {
				super(type, init);
				this.key = init.key ?? ""; this.code = init.code ?? "";
				this.ctrlKey = !!init.ctrlKey; this.shiftKey = !!init.shiftKey;
				this.altKey = !!init.altKey; this.metaKey = !!init.metaKey;
				this.repeat = !!init.repeat;
			}
		}
		(win as unknown as { KeyboardEvent: unknown }).KeyboardEvent = ShimKeyboardEvent;
	}
	(win as unknown as { getComputedStyle: () => CSSStyleDeclaration }).getComputedStyle = () =>
		({ getPropertyValue: () => "" }) as unknown as CSSStyleDeclaration;

	const media = { matches: reduced, addEventListener() {}, removeEventListener() {} };
	Object.defineProperty(win, "matchMedia", { configurable: true, value: () => media });

	const frames = new Map<number, FrameRequestCallback>();
	let rafId = 0;
	let scheduled = 0;
	const rects: Array<[number, number]> = [];
	const globals: Record<string, unknown> = {
		window: win, document: dom.document,
		HTMLElement: win.HTMLElement, HTMLCanvasElement: win.HTMLCanvasElement,
		Element: win.Element, Node: win.Node, Event: win.Event,
		KeyboardEvent: win.KeyboardEvent, CustomEvent: win.CustomEvent,
		navigator: { userAgent: "fixture", hardwareConcurrency: 8 },
		requestAnimationFrame: (callback: FrameRequestCallback) => {
			const id = ++rafId;
			frames.set(id, callback);
			scheduled += 1;
			return id;
		},
		cancelAnimationFrame: (id: number) => { frames.delete(id); },
		MutationObserver: undefined, IntersectionObserver: undefined, ResizeObserver: undefined,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const canvasProto = dom.window.HTMLCanvasElement.prototype;
	const originalContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	Object.defineProperty(canvasProto, "getContext", { configurable: true, value: () => ({
		clearRect() {},
		fillRect(x: number, y: number) { rects.push([x, y]); },
		set fillStyle(_value: string) {},
	}) });

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	await act(async () => { root.render(<DinoWidget />); });
	const host = dom.document.querySelector('[role="button"]')! as unknown as HTMLElement;
	const canvas = dom.document.querySelector("canvas")! as unknown as HTMLCanvasElement;
	// A real canvas is sized by ResizeObserver; linkedom has none, so give the
	// painter an explicit buffer before driving the game.
	canvas.width = 300;
	canvas.height = 120;

	return {
		dom,
		host,
		canvas,
		paint: () => rects.slice(),
		key: (type: string, value: string, extra: KeyboardEventInit = {}) =>
			new win.KeyboardEvent(type, { bubbles: true, cancelable: true, key: value, ...extra }),
		rafScheduled: () => scheduled,
		async focus() { await act(async () => { host.focus(); }); },
		async hover() {
			await act(async () => { host.dispatchEvent(new win.Event("pointerenter", { bubbles: true })); });
		},
		async press(value: string) {
			const event = new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: value });
			await act(async () => { host.dispatchEvent(event); });
			return event;
		},
		async tick(now: number) {
			const pending = [...frames.values()];
			frames.clear();
			await act(async () => { for (const callback of pending) callback(now); });
		},
		async cleanup() {
			await act(async () => { root.unmount(); });
			if (originalContext) Object.defineProperty(canvasProto, "getContext", originalContext);
			else Reflect.deleteProperty(canvasProto, "getContext");
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

/** Run a full game until the first cactus collision (or the frame cap). */
async function playUntilOver(h: Harness): Promise<void> {
	let now = 0;
	for (let frame = 0; frame < 80; frame += 1) {
		now += 50;
		await h.tick(now);
		if (h.host.getAttribute("data-dino-mode") === "over") return;
	}
	assert.fail("the game should collide with a cactus");
}

describe("T181 dino keyboard input", () => {
	it("jumps on Space/ArrowUp, ducks on ArrowDown and restarts on Space after game over", async () => {
		const h = await mount();
		try {
			assert.match(h.host.textContent ?? "", /Space to jump/);
			await h.focus();
			assert.equal((await h.press(" ")).defaultPrevented, true, "Space is claimed, not page scroll");
			assert.equal(h.host.getAttribute("data-dino-mode"), "running");
			assert.equal(h.host.getAttribute("data-dino-hint"), "used", "the hint ends with the first jump");
			await h.press("ArrowUp");
			await h.press("ArrowDown");
			assert.equal(h.host.getAttribute("data-dino-duck"), "true", "ArrowDown ducks");
			const down = h.paint().length;
			await act(async () => { h.host.dispatchEvent(h.key("keyup", "ArrowDown")); });
			assert.equal(h.host.getAttribute("data-dino-duck"), "false", "releasing ArrowDown stands up");
			assert.ok(h.paint().length >= down, "duck changes the sprite without breaking the painter");

			await playUntilOver(h);
			assert.equal(h.host.getAttribute("data-dino-mode"), "over");
			assert.match(h.host.textContent ?? "", /GAME OVER/);
			const restart = await h.press(" ");
			assert.equal(restart.defaultPrevented, true);
			assert.equal(h.host.getAttribute("data-dino-mode"), "running");
			assert.doesNotMatch(h.host.textContent ?? "", /GAME OVER/);
		} finally { await h.cleanup(); }
	});

	it("ignores the game keys while the tile has no focus or hover", async () => {
		const h = await mount();
		try {
			for (const key of [" ", "ArrowUp", "ArrowDown"]) {
				const event = await h.press(key);
				assert.equal(event.defaultPrevented, false, `${key} is left to the page`);
			}
			assert.equal(h.host.getAttribute("data-dino-mode"), "idle");
			assert.equal(h.host.getAttribute("data-dino-duck"), "false");
			assert.match(h.host.textContent ?? "", /Space to jump/);
			assert.equal(h.rafScheduled(), 0, "no loop was started");

			// Hover is enough to claim the keys (without stealing focus).
			await h.hover();
			assert.equal((await h.press(" ")).defaultPrevented, true);
			assert.equal(h.host.getAttribute("data-dino-mode"), "running");
		} finally { await h.cleanup(); }
	});

	it("does not let a global shortcut handler consume the keys while focused", async () => {
		const h = await mount();
		let seen = 0;
		let consumed = 0;
		const onGlobal = (event: KeyboardEvent): void => {
			seen += 1;
			if (!event.defaultPrevented) { consumed += 1; event.preventDefault(); }
		};
		h.dom.window.addEventListener("keydown", onGlobal);
		try {
			await h.focus();
			for (const key of [" ", "ArrowUp", "ArrowDown"]) {
				const event = await h.press(key);
				assert.equal(event.defaultPrevented, true, `${key} is claimed by the game`);
			}
			assert.equal(seen, 0, "the event never reaches the global shortcut listener");
			assert.equal(consumed, 0);
			assert.equal(h.host.getAttribute("data-dino-mode"), "running");
			assert.equal(h.host.getAttribute("data-dino-duck"), "true");
		} finally {
			h.dom.window.removeEventListener("keydown", onGlobal);
			await h.cleanup();
		}
	});

	it("still starts and plays under reduced motion, without an rAF loop", async () => {
		const h = await mount(true);
		try {
			await h.focus();
			const start = await h.press(" ");
			assert.equal(start.defaultPrevented, true);
			assert.equal(h.host.getAttribute("data-dino-mode"), "running");
			assert.equal(h.rafScheduled(), 0, "reduced motion never schedules a loop");
			// Each key advances one discrete frame, so the game is playable.
			await h.press("ArrowDown");
			assert.equal(h.host.getAttribute("data-dino-duck"), "true");
			assert.ok(h.paint().length > 0, "the game still paints a frame");
		} finally { await h.cleanup(); }
	});
});
