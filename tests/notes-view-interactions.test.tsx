/** Notes viewer interactions: an interrupted pen gesture must not leave a
 *  stuck stroke, and the sticky-note dialog closes on Escape. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { appendBlocks, emptyNotebook } from "../src/core/study/notes.ts";

const { createRoot } = await import("react-dom/client");
const { NotePageView, NotesPanel } = await import("../components/study/notes-view.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let root: Root;
let host: HTMLElement;

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		self: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} disconnect() {} },
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

function pointer(target: Element, type: string) {
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, { clientX: 10, clientY: 10, pointerId: 1 });
	act(() => { target.dispatchEvent(event); });
}

function mount(node: React.ReactElement) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => { root.render(node); });
}

function cleanup() {
	act(() => { root.unmount(); });
	host.remove();
}

describe("notes viewer gestures", () => {
	it("clears the live stroke when a pointer gesture is cancelled", () => {
		const book = appendBlocks(emptyNotebook(), [{ type: "heading", text: "Hello" }], "t").notebook;
		let strokes = 0;
		mount(<NotePageView
			page={book.pages[0]!}
			number={1}
			notebook={book}
			scale={0.5}
			tool="pen"
			handlers={{ onStroke: () => { strokes++; }, onSticky: () => {}, onRemoveSticky: () => {} }}
			imageUrl={() => ""}
		/>);
		const svg = host.querySelector("svg")!;
		pointer(svg, "pointerdown");
		pointer(svg, "pointermove");
		assert.equal(svg.querySelectorAll("path").length, 1, "the in-progress stroke is previewed");
		pointer(svg, "pointercancel");
		assert.equal(svg.querySelectorAll("path").length, 0, "no stuck preview is left behind");
		assert.equal(strokes, 0, "a cancelled gesture is never saved");
		cleanup();
	});

	it("closes the sticky-note dialog on Escape", async () => {
		const book = appendBlocks(emptyNotebook(), [{ type: "heading", text: "Hello" }], "t").notebook;
		globals.fetch = async () => ({ ok: true, json: async () => ({ notebook: book, notebooks: [], notebookId: book.pages[0]!.id }) }) as Response;
		mount(<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
			<NotesPanel subjectId="s1" label="Physics" />
		</ServerEventsProvider>);
		await act(async () => {});
		const sticky = [...host.querySelectorAll("button")].find((b) => b.textContent === "Sticky") as HTMLElement;
		assert.ok(sticky, "the sticky tool is available");
		click(sticky);
		const svg = host.querySelector('[data-testid="note-page"] svg')!;
		pointer(svg, "pointerdown");
		const dialog = host.querySelector('[data-testid="sticky-note-form"]')!;
		assert.equal(dialog.getAttribute("role"), "dialog");
		assert.equal(dialog.getAttribute("aria-modal"), "true");
		const form = dialog.querySelector("form")!;
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		act(() => { form.dispatchEvent(escape); });
		assert.equal(host.querySelector('[data-testid="sticky-note-form"]'), null, "Escape dismisses the dialog");
		cleanup();
	});
});

function click(target: HTMLElement) {
	act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
}
