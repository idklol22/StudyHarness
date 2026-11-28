/**
 * T158 — linkedom UI test for the shortcut gallery: it renders the grouped,
 * searchable cards with keycaps/diagrams and a card click dispatches its action.
 * Never jsdom (the repo's UI-test convention).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { ShortcutId, StudySpaceState } from "../src/core";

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

const { ShortcutGallery } = await import("../components/study-space/shortcut-gallery.tsx");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: win.Element,
	HTMLElement: win.HTMLElement,
	Node: win.Node,
	Event: win.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const state: StudySpaceState = {
	columns: [{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-a", tabIds: ["a"], activeTabId: "a" }] }],
	tiles: { a: { id: "a", kind: "pdf", subjectId: "s1", title: "A" } },
	focusedTileId: "a",
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
};
void state; // the gallery takes state for the action resolution seam

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("T158 — shortcut gallery UI (linkedom)", () => {
	it("renders grouped cards with keycaps and before/after diagrams", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<ShortcutGallery open onClose={() => undefined} onRun={() => undefined} />);
		});
		try {
			assert.ok(byTest("shortcut-gallery"), "gallery overlay is open");
			for (const group of ["tabs", "windows", "tiling", "workflows", "files", "chat-notes"]) {
				assert.ok(byTest(`shortcut-group-${group}`), `group ${group} is rendered`);
			}
			const card = byTest("shortcut-card-ws-gather");
			assert.ok(card);
			assert.ok(card!.querySelector('[data-testid="shortcut-keycap"]'), "keycaps render");
			assert.ok(card!.querySelector('[data-testid="shortcut-diagram-ws-gather"]'), "diagram renders");
			assert.ok(card!.textContent?.includes("Gather all tabs"));
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("filters by search and a card click dispatches its action id", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const runs: ShortcutId[] = [];
		await act(async () => {
			root.render(<ShortcutGallery open onClose={() => undefined} onRun={(id) => runs.push(id)} />);
		});
		try {
			const search = byTest("shortcut-search") as HTMLInputElement;
			assert.ok(search);
			await act(async () => {
				search.value = "gather";
				search.dispatchEvent(new win.Event("input", { bubbles: true }));
			});
			assert.ok(byTest("shortcut-card-ws-gather"), "matching card stays");
			assert.equal(byTest("shortcut-card-ws-spread"), null, "non-matching card is filtered out");
			await act(async () => { byTest("shortcut-run-ws-gather")!.click(); });
			assert.deepEqual(runs, ["ws-gather"], "clicking a card runs its action");
			await act(async () => {
				search.value = "zzz-no-match";
				search.dispatchEvent(new win.Event("input", { bubbles: true }));
			});
			assert.equal(byTest("shortcut-card-ws-gather"), null);
			assert.match(document.body.textContent ?? "", /No shortcuts match/);
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("Esc closes the overlay", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let closed = 0;
		await act(async () => {
			root.render(<ShortcutGallery open onClose={() => { closed++; }} onRun={() => undefined} />);
		});
		try {
			const event = new win.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: "Escape" });
			await act(async () => { document.dispatchEvent(event); });
			assert.equal(closed, 1);
			assert.equal(event.defaultPrevented, true);
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});
