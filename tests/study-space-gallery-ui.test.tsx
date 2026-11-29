/**
 * T158 — linkedom UI tests for the shortcut gallery: grouped/searchable cards,
 * keycaps from the app's glyph table, card clicks, rebinding (including the
 * capture-phase hand-off to the shell), conflict warnings, legacy cards and
 * fullscreen Esc from a text tile. Never jsdom (repo UI-test convention).
 */
import React, { act, useEffect } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { ShortcutId, StudySpaceAction, StudySpaceState } from "../src/core";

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
const { handleStudySpaceKeyDown } = await import("../components/study-space/study-space.tsx");
const { isShortcutRecording, setShortcutRecording } = await import("../components/study-space/shortcut-capture.ts");

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
const store = new Map<string, string>();
Object.defineProperty(win, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => { store.set(key, value); },
		removeItem: (key: string) => { store.delete(key); },
		clear: () => store.clear(),
	},
});
Object.assign(globalThis, {
	window: win,
	document: dom.document,
	Element: win.Element,
	HTMLElement: win.HTMLElement,
	Node: win.Node,
	Event: win.Event,
	CustomEvent: win.CustomEvent,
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
	fullscreenTileId: null,
};

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const keycaps = (id: string) => Array.from(byTest(`shortcut-card-${id}`)!.querySelectorAll<HTMLElement>('[data-testid="shortcut-keycap"]'))
	.map((element) => element.textContent);
const keyEvent = (init: { key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }) => {
	const event = new win.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, {
		key: init.key, code: init.code ?? init.key,
		ctrlKey: !!init.ctrlKey, altKey: !!init.altKey,
		shiftKey: !!init.shiftKey, metaKey: !!init.metaKey,
	});
	return event;
};

beforeEach(() => {
	store.clear();
	setShortcutRecording(false);
});

/** Mirrors the shell's window-capture listener so the Change hand-off is
 *  exercised through the real `handleStudySpaceKeyDown`, not a stub. */
function ShellHarness({ onAction }: { onAction: (action: StudySpaceAction) => void }) {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => handleStudySpaceKeyDown(event, state, onAction, {
			recording: isShortcutRecording(),
		});
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [onAction]);
	return <ShortcutGallery open onClose={() => undefined} onRun={() => undefined} />;
}

describe("T158 — shortcut gallery UI (linkedom)", () => {
	it("claims Ctrl+Alt+N in capture and emits the new-chat workspace event", () => {
		let seen = "";
		const eventName = "lh:kbd-ws-new-chat";
		const listener = () => { seen = eventName; };
		window.addEventListener(eventName, listener);
		try {
			// Windows reports ñ for Ctrl+Alt+N; the physical KeyN code resolves it.
			const event = keyEvent({ key: "ñ", code: "KeyN", ctrlKey: true, altKey: true });
			handleStudySpaceKeyDown(event as KeyboardEvent, state, () => undefined);
			assert.equal(seen, eventName, "the chord reaches the mounted surface");
			assert.equal(event.defaultPrevented, true, "the chord is claimed once in capture");
		} finally {
			window.removeEventListener(eventName, listener);
		}
	});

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
			// Review 7 — glyphs match the cheat sheet, never raw canonical names.
			assert.deepEqual(keycaps("ws-quarter-left"), ["Ctrl", "Alt", "←"]);
			assert.deepEqual(keycaps("ws-width-prev"), ["Ctrl", "Alt", "["]);
			assert.equal(keycaps("ws-gallery")!.at(-1), "/");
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
			const event = keyEvent({ key: "Escape" });
			await act(async () => { document.dispatchEvent(event); });
			assert.equal(closed, 1);
			assert.equal(event.defaultPrevented, true);
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("review 2 — recording a combo does not fire the old action", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const actions: StudySpaceAction[] = [];
		await act(async () => { root.render(<ShellHarness onAction={(action) => actions.push(action)} />); });
		try {
			// Without recording the shell owns the chord (proves the harness is live).
			const before = keyEvent({ key: "f", code: "KeyF", ctrlKey: true, altKey: true });
			await act(async () => { window.dispatchEvent(before); });
			assert.deepEqual(actions, [{ type: "setFullscreen", id: "a" }]);
			actions.length = 0;

			await act(async () => { byTest("shortcut-change-ws-fullscreen")!.click(); });
			assert.equal(isShortcutRecording(), true, "the shell stands down while recording");
			const recorded = keyEvent({ key: "z", code: "KeyZ", ctrlKey: true, altKey: true });
			await act(async () => { window.dispatchEvent(recorded); });
			assert.deepEqual(actions, [], "the old fullscreen chord did not dispatch");
			assert.equal(recorded.defaultPrevented, true, "the gallery claimed the chord");
			assert.equal(isShortcutRecording(), false, "recording is released after the save");
			assert.deepEqual(JSON.parse(store.get("lh.studyspace.keys") ?? "{}"), { "ws-fullscreen": "mod+alt+z" });
			assert.deepEqual(keycaps("ws-fullscreen"), ["Ctrl", "Alt", "Z"]);
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("review 9 — a conflicting combo warns and is not saved", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<ShortcutGallery open onClose={() => undefined} onRun={() => undefined} />);
		});
		try {
			await act(async () => { byTest("shortcut-change-ws-gather")!.click(); });
			const clash = keyEvent({ key: "k", code: "KeyK", ctrlKey: true });
			await act(async () => { window.dispatchEvent(clash); });
			assert.match(byTest("shortcut-conflict")?.textContent ?? "", /open-search-palette/);
			assert.equal(store.has("lh.studyspace.keys"), false, "nothing persisted");
			assert.equal(isShortcutRecording(), false);
			await act(async () => { byTest("shortcut-change-ws-gather")!.click(); });
			const free = keyEvent({ key: "y", code: "KeyY", ctrlKey: true, altKey: true });
			await act(async () => { window.dispatchEvent(free); });
			assert.deepEqual(JSON.parse(store.get("lh.studyspace.keys") ?? "{}"), { "ws-gather": "mod+alt+y" });
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("review 3 — legacy cards are run-only and point to the settings editor", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<ShortcutGallery open onClose={() => undefined} onRun={() => undefined} />);
		});
		try {
			const card = byTest("shortcut-card-ws-prev-tab");
			assert.ok(card);
			assert.equal(byTest("shortcut-change-ws-prev-tab"), null, "no silent no-op Change button");
			assert.equal(byTest("shortcut-reset-ws-prev-tab"), null);
			assert.match(card!.textContent ?? "", /Settings/);
			assert.deepEqual(keycaps("ws-prev-tab"), ["Alt", "["]);
			assert.ok(byTest("shortcut-change-ws-join-left"), "gallery-owned cards stay rebindable");
		} finally {
			await act(async () => { root.unmount(); });
			host.remove();
		}
	});

	it("review 5 — Escape exits fullscreen even when a text tile owns focus", async () => {
		const textarea = document.createElement("textarea");
		document.body.appendChild(textarea);
		try {
			const actions: StudySpaceAction[] = [];
			const event = keyEvent({ key: "Escape" });
			Object.defineProperty(event, "target", { value: textarea, configurable: true });
			await act(async () => {
				handleStudySpaceKeyDown(event as KeyboardEvent, { ...state, fullscreenTileId: "a" },
					(action) => actions.push(action));
			});
			assert.deepEqual(actions, [{ type: "setFullscreen", id: null }]);
			assert.equal(event.defaultPrevented, true);

			const outside = keyEvent({ key: "Escape" });
			Object.defineProperty(outside, "target", { value: textarea, configurable: true });
			await act(async () => {
				handleStudySpaceKeyDown(outside as KeyboardEvent, state, (action) => actions.push(action));
			});
			assert.equal(actions.length, 1, "without fullscreen the typing guard still owns Escape");
			assert.equal(outside.defaultPrevented, false);
		} finally {
			textarea.remove();
		}
	});
});
