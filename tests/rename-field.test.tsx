/** Inline rename: blur commits a changed name; Escape and no-op edits cancel. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { RenameField, renameDecision } = await import("../components/study/rename-field.tsx");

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

function mount(title: string, commits: string[], cancels: { n: number }) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => { root.render(<RenameField title={title} onCommit={(name) => commits.push(name)} onCancel={() => { cancels.n++; }} />); });
	return host.querySelector("input")!;
}

function blur(input: HTMLInputElement) {
	act(() => {
		input.dispatchEvent(new dom.window.Event("blur", { bubbles: false }));
		input.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
	});
}

function cleanup() {
	act(() => { root.unmount(); });
	host.remove();
}

describe("renameDecision", () => {
	it("commits a real edit and ignores blank, unchanged or already-committed drafts", () => {
		assert.equal(renameDecision("Old", " New ", false), "New");
		assert.equal(renameDecision("Old", "   ", false), null);
		assert.equal(renameDecision("Old", "Old", false), null);
		assert.equal(renameDecision("Old", "New", true), null);
	});

	it("wires blur and submit to the same commit decision", () => {
		const source = readFileSync(new URL("../components/study/rename-field.tsx", import.meta.url), "utf8");
		assert.match(source, /onBlur=\{finish\}/);
		assert.match(source, /onSubmit=\{\(event\).*finish\(\)/);
	});
});

describe("RenameField interactions", () => {
	it("blurring an unchanged field simply closes it", () => {
		const commits: string[] = [];
		const cancels = { n: 0 };
		const input = mount("Old", commits, cancels);
		blur(input);
		assert.deepEqual(commits, []);
		assert.equal(cancels.n, 1);
		cleanup();
	});

	it("Escape cancels without committing", () => {
		const commits: string[] = [];
		const cancels = { n: 0 };
		const input = mount("Old", commits, cancels);
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		act(() => { input.dispatchEvent(escape); });
		blur(input);
		assert.deepEqual(commits, []);
		assert.equal(cancels.n, 2, "cancel on Escape and on the following blur");
		cleanup();
	});
});
