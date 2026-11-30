/** QC-r1: note media failures and image uploads. linkedom, never jsdom. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { NoteContent } = await import("../components/study/note-content.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window, self: dom.window, document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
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

const sha = "a".repeat(64);
const sha2 = "b".repeat(64);
const lookup = () => ({ name: "pic.png", mime: "image/png" });

describe("QC-r1 note media", () => {
	it("forgets a failed image when the note shows a different image", () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root: Root = createRoot(host);
		const render = (value: string) => act(() => {
			root.render(<NoteContent text={value} subjectId="s1" mediaOf={lookup} />);
		});
		render(`![pic](phone://${sha})`);
		const img = () => host.querySelector<HTMLElement>('[data-testid="note-image"]');
		assert.ok(img(), "the first image renders");
		act(() => { img()!.dispatchEvent(new dom.window.Event("error", { bubbles: false })); });
		assert.match(host.textContent ?? "", /File not available/, "the failed image is replaced");
		render(`![pic](phone://${sha2})`);
		assert.ok(img(), "a new image at the same segment index is rendered again");
		act(() => { root.unmount(); });
		host.remove();
	});

	it("pastes reader images through the note-image route, not the materials route", () => {
		const text = source("../components/study/material-reader.tsx");
		assert.match(text, /fetch\("\/api\/study\/note-image"/);
		assert.doesNotMatch(text, /form\.append\("files", file, file\.name \|\| "pasted-image"\)/);
	});

	it("forwards the audio element error to the caller's onError", () => {
		const text = source("../components/study/audio-player.tsx");
		assert.match(text, /onError=\{\(\) => onError\?\.\(\)\}/);
	});

	it("flushes a pending autosave when the note reader unmounts", () => {
		const text = source("../components/study/material-reader.tsx");
		assert.match(text, /if \(timer\.current\) \{[\s\S]*?saveRef\.current\(\);/);
	});
});
