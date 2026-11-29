/**
 * T158 review fix 1 — the rendered app cheat sheet must show one row per
 * combo. The study-space key map owns Workspace bindings; registry rows whose
 * effective binding it claimed must not be printed a second time under a
 * different action name. linkedom only (never jsdom).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot, type Root } from "react-dom/client";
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

function fixture() {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const style = (element: HTMLElement) => ({
		display: element.style.display || "block", visibility: element.style.visibility || "visible",
		opacity: element.style.opacity || "1", position: element.style.position || "static",
		overflow: element.style.overflow || "visible", paddingLeft: "0px", paddingRight: "0px",
		marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
	});
	const globals: Record<string, unknown> = {
		React, window: dom.window, document: dom.document, navigator: dom.window.navigator,
		HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		// FIX D — the extra pane rows leave HostDialog cleanup running after
		// this fixture is restored; it must create linkedom events, not Node's
		// native Event (whose eventPhase is read-only).
		Event: dom.window.Event,
		MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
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

function Shortcuts() {
	const router = { bfcacheId: "cheat-sheet-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	return <InteractionLayersProvider><AppRouterContext.Provider value={router}><KeyboardShortcuts /></AppRouterContext.Provider></InteractionLayersProvider>;
}

describe("T158 review 1 — cheat sheet rows come from the one key map", () => {
	it("renders no duplicate combo in the Workspace scope", async () => {
		const dom = fixture();
		await act(async () => { root!.render(<Shortcuts />); });
		try {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "?", code: "Slash" });
			await act(async () => { dom.window.dispatchEvent(event); });
			assert.ok(document.querySelector('[data-testid="cheat-sheet"]'), "cheat sheet opened");

			const rows = Array.from(document.querySelectorAll<HTMLElement>(
				'[data-testid^="kbd-ws-"], [data-testid^="kbd-studyspace-"]',
			));
			const combos = rows.map((row) => row.querySelector("kbd")?.textContent ?? "");
			const seen = new Map<string, string>();
			for (let index = 0; index < rows.length; index++) {
				const combo = combos[index]!;
				assert.ok(combo, `${rows[index]!.getAttribute("data-testid")} has a binding`);
				assert.equal(seen.has(combo), false,
					`${combo} shown twice: ${seen.get(combo)} and ${rows[index]!.getAttribute("data-testid")}`);
				seen.set(combo, rows[index]!.getAttribute("data-testid") ?? "");
			}

			// Claimed chords are owned by the study-space def, not the registry.
			assert.equal(document.querySelector('[data-testid="kbd-ws-snap-left"]'), null);
			assert.equal(document.querySelector('[data-testid="kbd-ws-focus-1"]'), null);
			assert.equal(document.querySelector('[data-testid="kbd-ws-toggle-float"]'), null);
			assert.ok(document.querySelector('[data-testid="kbd-studyspace-ws-move-left"]'));
			assert.ok(document.querySelector('[data-testid="kbd-studyspace-ws-fullscreen"]'));
			// Unclaimed registry rows and canonical rows stay visible.
			assert.ok(document.querySelector('[data-testid="kbd-ws-focus-5"]'));
			assert.ok(document.querySelector('[data-testid="kbd-studyspace-ws-prev-tab"]'));
		} finally {
			await act(async () => { root!.unmount(); });
		}
	});
});
