/**
 * Global-shell polish pins: collapsed sidebar chrome must not stay in the
 * accessibility/focus tree, and the cheat sheet must stay inside narrow
 * viewports. Both are regressions that only show up in the real DOM, so the
 * interaction cases use linkedom fixtures (never jsdom).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
		}
		return nextLoad(url, context);
	},
});

const { SidebarProvider, SidebarToggle } = await import("../components/sidebar.tsx");
const { KeyboardShortcuts } = await import("../components/keyboard-shortcuts.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");

let root: Root | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	cleanup?.();
	cleanup = undefined;
});

function fixture(storedSidebar: string | null = null) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const style = (element: HTMLElement) => ({
		display: element.style.display || "block", visibility: element.style.visibility || "visible",
		opacity: element.style.opacity || "1", position: element.style.position || "static",
		overflow: element.style.overflow || "visible", paddingLeft: "0px", paddingRight: "0px",
		marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
	});
	const storage = new Map<string, string>();
	if (storedSidebar !== null) storage.set("lh:sidebar-open", storedSidebar);
	const globals: Record<string, unknown> = {
		React, window: dom.window, document: dom.document, navigator: dom.window.navigator,
		HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		Event: dom.window.Event, MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
		localStorage: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => void storage.set(key, value),
			removeItem: (key: string) => void storage.delete(key),
		},
		getComputedStyle: style, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.assign(dom.window, { getComputedStyle: style, innerWidth: 1200 });
	cleanup = () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(dom.document.querySelector("#root")!);
	return dom;
}

describe("SidebarToggle — a collapsed slot is inert, not an aria-hidden focusable button", () => {
	it("SSR (closed preference) keeps the toggle interactive and named", () => {
		const html = renderToStaticMarkup(<SidebarToggle />);
		assert.ok(html.includes('aria-label="Open sidebar"'));
		assert.equal(html.includes("inert"), false, "the visible toggle stays focusable");
	});

	it("an open sidebar makes the collapsed slot inert without hiding a focusable button", async () => {
		fixture("1");
		await act(async () => { root!.render(<SidebarProvider><SidebarToggle /></SidebarProvider>); });
		const slot = document.querySelector<HTMLElement>("[data-testid='session-search']") ?? document.querySelector<HTMLElement>(".lh-closed-toggle");
		assert.equal(slot, null, "the open slot has no closed-state class/markup");
		const button = document.querySelector<HTMLButtonElement>("[aria-label='Open sidebar']")!;
		assert.ok(button, "the toggle is still mounted (no geometry pop)");
		const wrapper = button.parentElement;
		assert.ok(wrapper?.hasAttribute("inert"), `expected inert collapsed slot, got ${wrapper?.outerHTML}`);
		assert.equal(button.hasAttribute("aria-hidden"), false, "aria-hidden must never sit on a focusable control");
		assert.equal(button.getAttribute("tabindex"), "-1");
	});

	it("a closed sidebar leaves the toggle focusable", async () => {
		fixture(null);
		await act(async () => { root!.render(<SidebarProvider><SidebarToggle /></SidebarProvider>); });
		const button = document.querySelector<HTMLButtonElement>("[aria-label='Open sidebar']")!;
		assert.ok(button.parentElement?.hasAttribute("inert") === false, `unexpected inert slot: ${button.parentElement?.outerHTML}`);
		assert.equal(button.getAttribute("tabindex"), "0", `expected focusable toggle: ${button.outerHTML}`);
	});
});

describe("cheat sheet — narrow-window bounds", () => {
	it("keeps a horizontal gutter and a scroll cap on the registry frame", async () => {
		const dom = fixture();
		const router = { bfcacheId: "shell-polish-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
		await act(async () => { root!.render(
			<InteractionLayersProvider><AppRouterContext.Provider value={router}><KeyboardShortcuts /></AppRouterContext.Provider></InteractionLayersProvider>,
		); });
		try {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "?", code: "Slash" });
			await act(async () => { dom.window.dispatchEvent(event); });
			const sheet = document.querySelector<HTMLElement>("[data-testid='cheat-sheet']")!;
			assert.ok(sheet, "cheat sheet opened");
			const frame = sheet.querySelector<HTMLElement>(".max-h-\\[80vh\\]");
			assert.ok(frame, "the registry frame is the scroll container");
			for (const cls of ["mx-3", "max-h-[80vh]", "w-full", "max-w-[36rem]", "overflow-y-auto"]) {
				assert.ok(frame.classList.contains(cls), `missing ${cls}`);
			}
		} finally {
			await act(async () => { root!.unmount(); });
		}
	});
});
