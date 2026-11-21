/** The Open at login row with a fake preload bridge: no Electron, native
 * login item, settings API or network. Mirrors render-update-settings.test. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { describe, it, after, afterEach } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { LoginItemSettings } from "../components/settings/login-item-settings.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent });
const restoreModalDom = installModalDom(dom);
after(restoreModalDom);
const originalFetch = globalThis.fetch;
const roots: { root: Root; host: HTMLElement }[] = [];
const q = (host: ParentNode, id: string) => host.querySelector<HTMLElement>(`[data-testid='${id}']`);
const ERROR = "Couldn’t change the login setting.";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

function bridge({
	initial = false, platform = "win32", rejectSet = false, rejectGet = false, snapshot,
}: { initial?: boolean; platform?: string; rejectSet?: boolean; rejectGet?: boolean; snapshot?: Promise<boolean> } = {}) {
	const calls = { get: 0, set: [] as boolean[] };
	const result = snapshot ?? Promise.resolve(initial);
	let reject = rejectSet;
	window.lh = {
		expandWindow() {},
		platform,
		getOpenAtLogin: () => {
			calls.get++;
			return rejectGet ? Promise.reject(new Error("sensitive raw diagnostic")) : result;
		},
		setOpenAtLogin: (on: boolean) => {
			calls.set.push(on);
			return reject ? Promise.reject(new Error("sensitive raw diagnostic")) : Promise.resolve(on);
		},
	};
	return { calls, failNextSet: () => { reject = true; }, succeed: () => { reject = false; } };
}

async function mount() {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host); roots.push({ root, host });
	await act(async () => { root.render(<LoginItemSettings />); });
	return host;
}

async function click(element: HTMLElement | null) {
	assert.ok(element, "missing click target");
	await act(async () => { element.click(); });
}

let fetches = 0;
globalThis.fetch = async () => { fetches++; throw new Error("unexpected settings fetch"); };

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => { root.unmount(); }); host.remove();
	}
	assert.equal(fetches, 0, "the native row must never fetch settings");
	delete window.lh;
});
after(() => { globalThis.fetch = originalFetch; });

describe("Open at login settings row", () => {
	it("is absent without the preload bridge (browser build)", async () => {
		delete window.lh;
		const host = await mount();
		assert.equal(q(host, "row-open-at-login"), null);
		assert.equal(q(host, "toggle-open-at-login"), null);
	});

	it("is absent on Linux", async () => {
		const b = bridge({ platform: "linux", initial: true });
		const host = await mount();
		assert.equal(q(host, "row-open-at-login"), null);
		assert.equal(b.calls.get, 0);
	});

	it("shows the row with aria-checked from getOpenAtLogin and the fixed hint", async () => {
		for (const initial of [true, false]) {
			const b = bridge({ initial }); const host = await mount();
			assert.ok(q(host, "row-open-at-login"));
			assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), String(initial));
			assert.equal((q(host, "toggle-open-at-login") as HTMLButtonElement).disabled, false);
			assert.ok(host.textContent!.includes("Start LearnHarness when you sign in to your computer."));
			assert.equal(host.querySelector("[role='status']"), null);
			assert.equal(b.calls.get, 1);
		}
	});

	it("starts disabled while the native read is pending, then resolves", async () => {
		const pending = deferred<boolean>(); bridge({ snapshot: pending.promise });
		const host = await mount();
		assert.equal((q(host, "toggle-open-at-login") as HTMLButtonElement).disabled, true);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "false");
		await act(async () => { pending.resolve(true); });
		assert.equal((q(host, "toggle-open-at-login") as HTMLButtonElement).disabled, false);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
	});

	it("a click sets true and moves aria-checked to the read-back value", async () => {
		const b = bridge({ initial: false }); const host = await mount();
		await click(q(host, "toggle-open-at-login"));
		assert.deepEqual(b.calls.set, [true]);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
		assert.equal(q(host, "row-open-at-login")!.getAttribute("data-testid"), "row-open-at-login");
	});

	it("a rejected set keeps the previous value and shows one generic status line", async () => {
		const b = bridge({ initial: false, rejectSet: true }); const host = await mount();
		await click(q(host, "toggle-open-at-login"));
		assert.deepEqual(b.calls.set, [true]);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "false");
		const status = host.querySelector<HTMLElement>("[role='status']");
		assert.ok(status);
		assert.equal(status!.textContent, ERROR);
		assert.ok(status!.classList.contains("text-error"));
		assert.ok(!host.textContent!.includes("sensitive"));
	});

	it("a later successful set clears the error", async () => {
		const b = bridge({ initial: false }); const host = await mount();
		b.failNextSet(); await click(q(host, "toggle-open-at-login"));
		assert.ok(host.querySelector("[role='status']"));
		b.succeed(); await click(q(host, "toggle-open-at-login"));
		assert.equal(host.querySelector("[role='status']"), null);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
	});

	it("a rejected initial read falls back to off, stays usable, and a later set clears the error", async () => {
		const b = bridge({ rejectGet: true }); const host = await mount();
		const toggle = q(host, "toggle-open-at-login") as HTMLButtonElement;
		assert.equal(toggle.disabled, false, "a failed read must not strand the toggle disabled");
		assert.equal(toggle.getAttribute("aria-checked"), "false");
		const status = host.querySelector<HTMLElement>("[role='status']");
		assert.ok(status);
		assert.equal(status!.textContent, ERROR);
		assert.ok(!host.textContent!.includes("sensitive"));
		await click(toggle);
		assert.deepEqual(b.calls.set, [true]);
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
		assert.equal(host.querySelector("[role='status']"), null, "the error clears on the next success");
	});

	it("ignores a mid-flight double click", async () => {
		const gate = deferred<boolean>(); const calls: boolean[] = [];
		window.lh = {
			expandWindow() {},
			platform: "win32",
			getOpenAtLogin: () => Promise.resolve(false),
			setOpenAtLogin: (on: boolean) => { calls.push(on); return gate.promise; },
		};
		const host = await mount();
		await click(q(host, "toggle-open-at-login"));
		await click(q(host, "toggle-open-at-login"));
		assert.deepEqual(calls, [true]);
		await act(async () => { gate.resolve(true); });
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
	});

	it("re-reads the native state on a fresh mount (no polling)", async () => {
		const b = bridge({ initial: false }); let host = await mount();
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "false");
		const { root } = roots.pop()!; await act(async () => { root.unmount(); }); host.remove();
		bridge({ initial: true }); host = await mount();
		assert.equal(q(host, "toggle-open-at-login")!.getAttribute("aria-checked"), "true");
		assert.equal(b.calls.get, 1);
	});
});
