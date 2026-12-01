/**
 * 01-AQD-r1 — linkedom regressions for the Workspace/chat UI audit:
 *  - closing the shortcut gallery mid-recording must release every key hook;
 *  - an open gallery owns Esc even while a window is fullscreen (v2 path);
 *  - Alt+] cycles the focused window's TABS, as the gallery card promises;
 *  - a narrow Files panel no longer double-toggles itself closed.
 * Never jsdom (swarm/DECISIONS.md UI-test rule).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { Library } from "../src/core";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module", shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

const { ShortcutGallery } = await import("../components/study-space/shortcut-gallery.tsx");
const { FilesPanel } = await import("../components/study-space/files-panel.tsx");
const { handleWorkflowKeyDown } = await import("../components/study-space/study-space.tsx");
const { isShortcutRecording, setShortcutRecording } = await import("../components/study-space/shortcut-capture.ts");
const { emptyStudySpace, parseWorkflowState, studySpaceReducer } = await import("../src/core");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
const store = new Map<string, string>();
Object.defineProperty(win, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => { store.set(key, value); },
		removeItem: (key: string) => { store.delete(key); },
	},
});
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win, document: dom.document,
	Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node,
	Event: win.Event, CustomEvent: win.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
function keyEvent(init: { key: string; code?: string; altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) {
	const event = new win.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, {
		key: init.key, code: init.code ?? init.key,
		altKey: !!init.altKey, ctrlKey: !!init.ctrlKey, shiftKey: !!init.shiftKey, metaKey: false,
	});
	return event;
}

beforeEach(() => {
	store.clear();
	setShortcutRecording(false);
});

describe("01-AQD-r1 — Workspace UI audit fixes (linkedom)", () => {
	it("closing the gallery mid-recording releases the recorder key hook", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<ShortcutGallery open onClose={() => undefined} onRun={() => undefined} />);
			});
			await act(async () => { byTest("shortcut-change-ws-fullscreen")!.click(); });
			assert.equal(isShortcutRecording(), true, "recording started");

			await act(async () => {
				root.render(<ShortcutGallery open={false} onClose={() => undefined} onRun={() => undefined} />);
			});
			assert.equal(isShortcutRecording(), false, "closing cancelled the recording");
			const after = keyEvent({ key: "f", code: "KeyF", ctrlKey: true, altKey: true });
			await act(async () => { window.dispatchEvent(after); });
			assert.equal(after.defaultPrevented, false, "no invisible capture listener swallows keys");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("v2 fullscreen Esc does not steal Esc from the open gallery", () => {
		let grid = studySpaceReducer(emptyStudySpace(), {
			type: "open", tile: { id: "a", kind: "pdf", subjectId: "s", title: "A" }, opts: { newColumn: true },
		});
		grid = studySpaceReducer(grid, { type: "setFullscreen", id: "a" });
		const rootState = parseWorkflowState(null);
		rootState.workflows = [{ ...rootState.workflows[0]!, grid }];
		const actions: unknown[] = [];
		const openEsc = keyEvent({ key: "Escape" });
		handleWorkflowKeyDown(openEsc as KeyboardEvent, rootState, (action) => { actions.push(action); }, { galleryOpen: true });
		assert.equal(actions.length, 0, "the gallery closes first");
		assert.equal(openEsc.defaultPrevented, false);

		const plainEsc = keyEvent({ key: "Escape" });
		handleWorkflowKeyDown(plainEsc as KeyboardEvent, rootState, (action) => { actions.push(action); });
		assert.equal(plainEsc.defaultPrevented, true);
		assert.ok(actions.some((action) => JSON.stringify(action).includes("setFullscreen")), "Esc still exits when no gallery is open");
	});

	it("Alt+] cycles the focused window's tabs, not an invisible focus ring", () => {
		let grid = studySpaceReducer(emptyStudySpace(), {
			type: "open", tile: { id: "a", kind: "pdf", subjectId: "s", title: "A" }, opts: { newColumn: true },
		});
		grid = studySpaceReducer(grid, {
			type: "open", tile: { id: "b", kind: "note", subjectId: "s", title: "B" }, opts: { focus: true },
		});
		grid = studySpaceReducer(grid, { type: "focus", id: "a" });
		const rootState = parseWorkflowState(null);
		rootState.workflows = [{ ...rootState.workflows[0]!, grid }];
		const actions: unknown[] = [];
		const event = keyEvent({ key: "]", code: "BracketRight", altKey: true });
		handleWorkflowKeyDown(event as KeyboardEvent, rootState, (action) => { actions.push(action); });
		assert.equal(event.defaultPrevented, true, "the chord is claimed");
		assert.ok(
			actions.some((action) => action && typeof action === "object" && "action" in action
				&& (action as { action: { type: string } }).action.type === "setActiveTab"),
			`setActiveTab dispatched, got ${JSON.stringify(actions)}`,
		);
	});

	it("a narrow Files panel does not toggle itself closed on open", async () => {
		const library = {
			version: 1,
			subjects: [{ id: "s1", name: "Algebra", createdAt: "2026-01-01T00:00:00Z", context: "" }],
			topics: [],
			materials: [{
				id: "m1", kind: "pdf", sha256: "a", fileName: "Zeta.pdf", title: "Zeta.pdf",
				pages: 4, addedAt: "2026-01-01T00:00:00Z", size: 10,
				scope: { subjectId: "s1" },
			}],
		} as unknown as Library;
		let opened = 0;
		let closed = 0;
		const state = {
			width: 280, collapsed: false, query: "", narrow: true,
			onQueryChange: () => undefined, onToggleCollapsed: () => undefined,
			onResize: () => undefined, onResetWidth: () => undefined,
			onClose: () => { closed++; }, onNewNote: () => undefined,
		};
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<FilesPanel library={library} state={state} onOpenFile={() => { opened++; }} />);
			});
			const toggle = document.querySelector<HTMLElement>('button[aria-label="Toggle Algebra"]')!;
			await act(async () => { toggle.click(); });
			const file = [...document.querySelectorAll<HTMLElement>("button.file")]
				.find((button) => button.textContent?.includes("Zeta"));
			assert.ok(file, "the file row is rendered");
			await act(async () => { file!.click(); });
			assert.equal(opened, 1, "the file was opened");
			assert.equal(closed, 0, "the shell owns the single collapse toggle");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});
});
