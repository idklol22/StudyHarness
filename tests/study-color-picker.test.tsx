/** QC-r1: a custom hue must be committed, and a failed write must roll back.
 *  linkedom, never jsdom (swarm/DECISIONS.md). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { SubjectColor } = await import("../components/study/subject-color.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();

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

function mount(ok = true) {
	const calls: Array<{ url: string; body: unknown }> = [];
	const original = globalThis.fetch;
	(globalThis as Record<string, unknown>).fetch = (async (url: string, init: RequestInit) => {
		calls.push({ url, body: JSON.parse(String(init.body)) });
		return { ok, status: ok ? 200 : 500 } as Response;
	}) as typeof fetch;
	const host = document.createElement("div");
	document.body.append(host);
	const root: Root = createRoot(host);
	act(() => { root.render(<SubjectColor subjectId="s1" color={205} name="Physics" />); });
	const button = () => host.querySelector('[aria-label="Change colour for Physics"]') as HTMLElement;
	act(() => { button().dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
	return {
		host, root, calls,
		input: () => host.querySelector('input[aria-label="Custom hue"]') as HTMLInputElement,
		done: () => { (globalThis as Record<string, unknown>).fetch = original; act(() => root.unmount()); host.remove(); },
	};
}

function fire(el: Element, type: string) {
	act(() => { el.dispatchEvent(new dom.window.Event(type, { bubbles: true })); });
}

describe("QC-r1 subject colour", () => {
	it("commits a custom hue on pointer release", async () => {
		const ui = mount();
		const input = ui.input();
		assert.ok(input, "the custom hue slider is open");
		input.value = "123";
		fire(input, "input");
		fire(input, "pointerup");
		await act(async () => {});
		assert.equal(ui.calls.length, 1, "the slider posts once");
		assert.deepEqual(ui.calls[0]!.body, { action: "set-color", id: "s1", color: 123 });
		ui.done();
	});

	it("rolls back a rejected write and surfaces the error", async () => {
		const ui = mount(false);
		const input = ui.input();
		input.value = "77";
		fire(input, "input");
		fire(input, "pointerup");
		await act(async () => {});
		assert.equal(ui.calls.length, 1);
		assert.match(ui.host.textContent ?? "", /Could not save the colour/, "the failure is visible");
		assert.equal(ui.input().value, "205", "the optimistic hue is rolled back");
		ui.done();
	});
});
