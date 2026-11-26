/**
 * T82 — Test me in the study chat.
 *
 * The action is a local draft write, not a send: the constant is pure, the
 * doctrine lives in the ONE shipped study-chat prompt file, and chat.tsx
 * supplies the callback only for placed study chats with no turn or
 * compaction in flight. The button's render pins are static (as in
 * render-composer.test.tsx), the chat wiring is pinned by a source read,
 * and the typed-draft caret is exercised in a live linkedom composer.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatSessionComposer } from "../components/composer.tsx";
import { focusPathInputAtEnd, readPathInput, readPathSelection, restorePathSelection } from "../components/path-input-dom.ts";
import { TEST_ME_PROMPT } from "../src/core/study/test-me.ts";

function source(rel: string): string {
	return fs.readFileSync(path.resolve(import.meta.dirname, "..", rel), "utf8");
}

describe("TEST_ME_PROMPT", () => {
	it("is the exact backlog sentence", () => {
		assert.equal(TEST_ME_PROMPT, "Test me on this. Subjective questions, one at a time.");
	});

	it("appears once in the study-chat prompt", () => {
		const prompt = source("src/agent/study-chat-prompt.md");
		assert.equal(prompt.split(TEST_ME_PROMPT).length - 1, 1);
	});
});

describe("study-chat prompt testing section", () => {
	const prompt = source("src/agent/study-chat-prompt.md");

	it("asks one numbered open question at a time", () => {
		for (const phrase of ['"1 of 5"', "ONE open question at a time"]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});

	it("grades with citations, names gaps, and retries in the learner's words", () => {
		for (const phrase of [
			"cite the exact file and page",
			"name plainly what is missing",
			"try again in their own words",
		]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});

	it("leaves the existing study doctrine byte-identical", () => {
		for (const phrase of [
			"save_chat_notes",
			"Do not volunteer multiple-choice questions or flashcards",
			"(exact file name, p. N)",
			"show_figure",
			"Use LaTeX for maths",
		]) {
			assert.ok(prompt.includes(phrase), `missing: ${phrase}`);
		}
	});
});

describe("chat.tsx test-me wiring", () => {
	const chat = source("components/chat.tsx");

	it("offers the action only for plain study chats with no turn or compaction in flight", () => {
		const at = chat.indexOf("onTestMe={plainStudy");
		assert.ok(at >= 0, "the prop must be gated by plainStudy");
		const handler = chat.slice(at, at + 220);
		assert.match(handler, /plainStudy && !busy && !compacting/);
		assert.match(handler, /applyText\(TEST_ME_PROMPT\)/);
		assert.match(handler, /focusPathInputAtEnd\(composerInputRef\.current\)/);
		assert.ok(!handler.includes("?.focus()"), "focus alone leaves a mid-draft caret behind");
		assert.ok(!handler.includes("prepareText"), "insertion is a draft write, never a send");
	});
});

describe("ChatSessionComposer test-me button", () => {
	function render(opts: { onTestMe?: () => void; busy?: boolean } = {}): string {
		return renderToStaticMarkup(React.createElement(ChatSessionComposer, {
			busy: opts.busy ?? false,
			value: "",
			revision: 0,
			onChange: () => {},
			onSend: () => {},
			onStop: () => {},
			sendAllowed: true,
			dictationActive: false,
			...(opts.onTestMe ? { onTestMe: opts.onTestMe } : {}),
		}));
	}

	it("is absent when no callback is supplied", () => {
		assert.ok(!render().includes('data-testid="study-test-me"'));
	});

	it("is a single labelled button when the callback is supplied", () => {
		const html = render({ onTestMe: () => {} });
		assert.equal(html.split('data-testid="study-test-me"').length - 1, 1);
		assert.ok(html.includes('aria-label="Test me"'), 'aria-label="Test me"');
		assert.match(html, /data-testid="study-test-me"[^>]*>Test me<\/button>/);
		assert.ok(html.includes('type="button"'), "never submits the form");
	});

	it("is present but disabled while busy", () => {
		const html = render({ onTestMe: () => {}, busy: true });
		assert.match(html, /data-testid="study-test-me"[^>]*disabled/);
	});
});

/** Live composer under linkedom with the Selection/activeElement shims from
 *  composer-attach.test.tsx. `mode` contrasts the fixed handler with the
 *  bare `.focus()` the review rejects, on the same typed draft. */
async function typedDraftFixture(mode: "end-caret" | "bare-focus") {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0,
		focusNode: null as Node | null, focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React, window: win, document: doc, Node: win.Node, HTMLElement: win.HTMLElement, Element: win.Element,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	function Harness() {
		const [text, setText] = React.useState("chapter 4 notes");
		const [revision, setRevision] = React.useState(0);
		const inputRef = React.useRef<HTMLDivElement>(null);
		const onTestMe = () => {
			setText(TEST_ME_PROMPT);
			setRevision((n) => n + 1);
			if (mode === "end-caret") focusPathInputAtEnd(inputRef.current);
			else inputRef.current?.focus();
		};
		return React.createElement(ChatSessionComposer, {
			busy: false, value: text, revision,
			onChange: () => {}, onSend: () => {}, onStop: () => {},
			sendAllowed: true, dictationActive: false, inputRef, onTestMe,
		});
	}
	await act(async () => { root.render(React.createElement(Harness)); });
	const editor = doc.querySelector<HTMLElement>("[data-file-path-input]")!;
	const button = doc.querySelector<HTMLButtonElement>('[data-testid="study-test-me"]')!;
	return {
		editor, button, doc,
		/** A learner parked the caret in the middle of their own draft. */
		caretMidDraft() {
			editor.focus();
			restorePathSelection(editor, { anchor: 4, focus: 4 });
			doc.dispatchEvent(new win.Event("selectionchange"));
			assert.deepEqual(readPathSelection(editor), { anchor: 4, focus: 4 });
		},
		async click() { await act(async () => { button.click(); }); },
		caret: () => readPathSelection(editor),
		draft: () => readPathInput(editor),
		async cleanup() {
			await act(async () => { root.unmount(); });
			for (const [name, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, name, descriptor);
				else delete (globalThis as Record<string, unknown>)[name];
			}
		},
	};
}

describe("Test me over a typed draft (DOM)", () => {
	it("replaces the draft and lands the caret at TEST_ME_PROMPT.length", async () => {
		const f = await typedDraftFixture("end-caret");
		try {
			f.caretMidDraft();
			await f.click();
			assert.equal(f.draft(), TEST_ME_PROMPT, "the typed draft is replaced, image state untouched");
			assert.deepEqual(f.caret(), { anchor: TEST_ME_PROMPT.length, focus: TEST_ME_PROMPT.length });
		} finally { await f.cleanup(); }
	});

	it("a bare focus would strand the caret mid-prompt (the reviewed bug)", async () => {
		const f = await typedDraftFixture("bare-focus");
		try {
			f.caretMidDraft();
			await f.click();
			assert.equal(f.draft(), TEST_ME_PROMPT);
			assert.deepEqual(f.caret(), { anchor: 4, focus: 4 });
		} finally { await f.cleanup(); }
	});
});
