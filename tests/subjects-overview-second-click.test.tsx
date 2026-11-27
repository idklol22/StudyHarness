/**
 * T122 — the connected /subjects overview: one click frames a subject, a second
 * click of the SAME, still-focused row opens it. Mounted with a DOM shim (the
 * linkedom + act pattern from subject-map-zoom.test.ts); next/navigation, the 3D
 * graph slot and fetch are stubbed so no router, WebGL or server is involved.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { Library } from "../src/core/study/model.ts";

const navigationStub = `
export const useRouter = () => ({
	push(path) { globalThis.__secondClickStub.pushes.push(path); },
	replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {},
});
export const usePathname = () => "/subjects";
export const useSearchParams = () => new URLSearchParams();
export const redirect = () => {};
export const notFound = () => {};
`;

// No imports in the virtual modules: a `stub:` URL has no package scope, so
// bare imports inside them cannot be resolved. The test installs React globally.
const linkStub = `
export default function Link({ href, children, ...rest }) {
	return globalThis.React.createElement("a", { href, ...rest }, children);
}
`;

const knowledge3DStub = `
export function Knowledge3D() {
	return globalThis.React.createElement("div", { "data-testid": "knowledge-3d-stub" });
}
`;

const forceGraphStub = `export default class ForceGraphStub {}\n`;

// registerHooks works under plain `tsx --test` and is installed before the
// component's imports are evaluated.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "next/navigation") return { url: "stub:second-click-navigation", shortCircuit: true };
		if (specifier === "next/link") return { url: "stub:second-click-link", shortCircuit: true };
		if (specifier === "force-graph") return { url: "stub:second-click-force-graph", shortCircuit: true };
		if (specifier === "./knowledge-3d" || specifier === "./knowledge-3d.tsx") return { url: "stub:second-click-knowledge-3d", shortCircuit: true };
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "stub:second-click-navigation") return { format: "module", source: navigationStub, shortCircuit: true };
		if (url === "stub:second-click-link") return { format: "module", source: linkStub, shortCircuit: true };
		if (url === "stub:second-click-force-graph") return { format: "module", source: forceGraphStub, shortCircuit: true };
		if (url === "stub:second-click-knowledge-3d") return { format: "module", source: knowledge3DStub, shortCircuit: true };
		return nextLoad(url, context);
	},
});

describe("connected subjects overview — second click opens", () => {
	let dom: ReturnType<typeof parseHTML>;
	let root: Root;
	let host: Element;
	let SubjectsOverview: typeof import("../components/study/subjects-overview").SubjectsOverview;
	let ServerEventsProvider: typeof import("../components/server-events").ServerEventsProvider;
	let createRoot: typeof import("react-dom/client").createRoot;
	let state: { pushes: string[] };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const library: Library = {
		version: 1,
		subjects: [
			{ id: "s1", name: "Subject One", createdAt: "2026-01-01T00:00:00.000Z", context: "" },
			{ id: "s2", name: "Subject Two", createdAt: "2026-01-01T00:00:00.000Z", context: "" },
		],
		topics: [],
		materials: [],
	};

	before(async () => {
		dom = parseHTML("<!doctype html><html><body></body></html>");
		const globals = globalThis as Record<string, unknown>;
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			self: globalThis,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		state = { pushes: [] };
		(globalThis as unknown as { __secondClickStub: typeof state }).__secondClickStub = state;
		Object.assign(globalThis, {
			matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
			getComputedStyle: () => ({ fontFamily: "system-ui", getPropertyValue: () => "#888888" }),
			ResizeObserver: class { observe() {} disconnect() {} },
			requestAnimationFrame: (cb: FrameRequestCallback) => { cb(performance.now()); return 1; },
			cancelAnimationFrame: () => {},
			fetch: async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/study/library")) return { ok: true, json: async () => ({ library }) };
				if (url.includes("/api/study/progress")) return { ok: true, json: async () => ({ materials: [] }) };
				return { ok: true, json: async () => ({}) };
			},
		});
		({ SubjectsOverview } = await import("../components/study/subjects-overview"));
		({ ServerEventsProvider } = await import("../components/server-events"));
		({ createRoot } = await import("react-dom/client"));
	});

	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	});

	beforeEach(async () => {
		state.pushes.length = 0;
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root.render(createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: createElement(SubjectsOverview),
			}));
		});
		// Let the library + progress fetches land (libraryLoaded flips on the new object).
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
	});

	afterEach(() => {
		act(() => { root.unmount(); });
		host.remove();
	});

	function row(id: string): HTMLElement {
		const found = document.querySelector<HTMLElement>(`[data-testid="subject-row-${id}"]`);
		assert.ok(found, `subject row ${id}`);
		return found;
	}

	function fire(el: HTMLElement, type: string, extra: Record<string, unknown> = {}): void {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, extra);
		act(() => { el.dispatchEvent(event); });
	}

	it("first click focuses without navigating, second click of the same row opens once", () => {
		assert.equal(row("s1").getAttribute("data-focused"), null, "starts unfocused");
		fire(row("s1"), "click", { button: 0 });
		assert.deepEqual(state.pushes, [], "the first click never navigates");
		assert.equal(row("s1").getAttribute("data-focused"), "true");
		assert.match(row("s1").textContent ?? "", /Click again to open/, "the focused row shows the hint");

		fire(row("s1"), "click", { button: 0 });
		assert.deepEqual(state.pushes, ["/subjects/s1"]);
	});

	it("clicking a different subject after focusing s1 focuses s2 instead of opening", () => {
		fire(row("s1"), "click", { button: 0 });
		assert.equal(row("s1").getAttribute("data-focused"), "true");
		fire(row("s2"), "click", { button: 0 });
		assert.deepEqual(state.pushes, [], "a different subject is only framed");
		assert.equal(row("s1").getAttribute("data-focused"), null);
		assert.equal(row("s2").getAttribute("data-focused"), "true");
	});

	it("Enter opens a row that is already focused", () => {
		fire(row("s1"), "click", { button: 0 });
		assert.equal(row("s1").getAttribute("data-focused"), "true");
		fire(row("s1"), "keydown", { key: "Enter" });
		assert.deepEqual(state.pushes, ["/subjects/s1"]);
	});

	it("a double-click navigates once despite its two click events plus dblclick", () => {
		const el = row("s1");
		act(() => {
			for (const type of ["click", "click", "dblclick"]) {
				const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
				Object.assign(event, { button: 0 });
				el.dispatchEvent(event);
			}
		});
		assert.deepEqual(state.pushes, ["/subjects/s1"], "the 350ms guard lets only one navigation through");
	});
});

describe("subject hub-label hit area (source wiring)", () => {
	const src = readFileSync(new URL("../components/graph-3d.ts", import.meta.url), "utf8");

	it("routes label clicks through subjectActivation and the hub activation path", () => {
		assert.ok(src.includes("subjectActivation"), "the renderer uses the shared decision");
		assert.equal(src.includes("focusAction"), false, "no second decision function in the renderer");
		assert.ok(src.includes('setAttribute("data-testid", "graph-label-hit")'), "a real hit element exists over the label");
		assert.ok(src.includes('pointerEvents: "auto"'), "the hit area takes the pointer");
		assert.ok(src.includes("this.activateNode(Number(hub))"), "label click takes the hub's focus/open path");
		assert.ok(src.includes("this.openNode(Number(hub))"), "label double-click takes the hub's open path");
		assert.ok(src.includes("this.study && this.layout.kind[li] === NODE_HUB"), "only subject hubs get a hit area");
	});
});
