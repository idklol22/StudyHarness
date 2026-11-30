/** QC-r1: "Undo ink" must undo the most recently drawn stroke, not the last
 *  stroke in page order; unknown stored mark kinds must not crash the viewer.
 *  linkedom, never jsdom (swarm/DECISIONS.md). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { markShapes } = await import("../components/study/notes-geometry.ts");
const { NotesPanel } = await import("../components/study/notes-view.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { addStroke, appendBlocks, emptyNotebook } = await import("../src/core/study/notes.ts");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window, self: globalThis, document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.assign(dom.window.HTMLElement.prototype, {
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
		setPointerCapture() {}, releasePointerCapture() {},
	});
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
	Object.assign(globalThis, {
		matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} disconnect() {} },
		requestAnimationFrame: (cb: FrameRequestCallback) => { cb(performance.now()); return 1; },
		cancelAnimationFrame: () => {},
	});
});

after(() => {
	// Leave the DOM globals in place: the snapshot cache keeps a storage
	// listener and late React work may still run after the last assertion.
	Object.assign(globalThis, { window: dom.window, self: globalThis, document: dom.document });
});

describe("QC-r1 notes", () => {
	it("skips an unknown stored mark kind", () => {
		const mark = { kind: "future-kind", x: 0.2, y: 0.2 } as unknown as Parameters<typeof markShapes>[0];
		assert.deepEqual(markShapes(mark, 400, 300), []);
	});

	it("undoes the latest stroke, not the last page with strokes", async () => {
		const stroke = { tool: "pen" as const, color: "#f3f4f6", width: 2.5, points: [[10, 10], [20, 20]] as Array<[number, number]> };
		const blocks = Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `${i} ${"word ".repeat(12)}` }));
		let book = appendBlocks(emptyNotebook(), blocks, "").notebook;
		assert.ok(book.pages.length >= 3, "the fixture spans several pages");
		const p1 = book.pages[0]!;
		const p3 = book.pages[2]!;
		book = addStroke(book, p1.id, stroke);
		book = addStroke(book, p3.id, stroke);
		const posts: unknown[] = [];
		(globalThis as Record<string, unknown>).fetch = (async (url: string, init?: RequestInit) => {
			if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return { json: async () => ({}) } as Response; }
			return { json: async () => ({ notebook: book, notebookId: "nb", notebooks: [{ id: "nb", title: "Notes", createdAt: "" }] }) } as Response;
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		const root: Root = createRoot(host);
		await act(async () => {
			root.render(React.createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: React.createElement(NotesPanel, { subjectId: "s1", label: "Physics" }),
			}));
			await new Promise((r) => setTimeout(r, 0));
		});
		const pages = () => Array.from(host.querySelectorAll('[data-testid="note-page"]'));
		assert.ok(pages().length >= 3, "the notebook was loaded");
		const pen = Array.from(host.querySelectorAll("button")).find((b) => /Pen$/.test(b.textContent ?? ""))!;
		act(() => { pen.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		// Draw on page 1 AFTER page 3 was drawn, making it the latest stroke.
		const svg = pages()[0]!.querySelector("svg")!;
		const pointer = (type: string) => act(() => {
			const event = new dom.window.Event(type, { bubbles: true });
			Object.assign(event, { clientX: 30, clientY: 30, pointerId: 1 });
			svg.dispatchEvent(event);
		});
		pointer("pointerdown"); pointer("pointermove"); pointer("pointerup");
		await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
		const undo = Array.from(host.querySelectorAll("button")).find((b) => /Undo ink/.test(b.textContent ?? ""))!;
		await act(async () => { undo.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const undos = posts.filter((p) => (p as { action?: string }).action === "undo");
		assert.equal(undos.length, 1, "one undo was posted");
		assert.deepEqual(undos[0], { subjectId: "s1", notebookId: "nb", action: "undo", pageId: p1.id });
		const { flushSnapshots } = await import("../src/lib/snapshot-cache.ts");
		act(() => { flushSnapshots(); });
		act(() => { root.unmount(); });
		host.remove();
	});
});
