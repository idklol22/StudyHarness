/**
 * The material reader's terminal states: a stale file id ends in a real
 * "no longer exists" state (with a way back), a failed library fetch offers
 * Retry, and a hand-edited audio timestamp never prints "Invalid Date".
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { Library, Material } from "../src/core/study/model.ts";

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

const { createRoot } = await import("react-dom/client");
const { MaterialReader } = await import("../components/study/material-reader.tsx");
const { emptyLibrary } = await import("../src/core/study/model.ts");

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

async function mount(library: Library | null, fail = false) {
	globals.fetch = async () => {
		if (fail) throw new Error("offline");
		return { ok: true, json: async () => ({ library }) } as Response;
	};
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => { root.render(<MaterialReader subjectId="s 1" materialId="missing" />); });
	return host.textContent ?? "";
}

function cleanup() {
	act(() => { root.unmount(); });
	host.remove();
}

describe("MaterialReader states", () => {
	it("has a single Escape handler while editing a note", () => {
		// Three handlers used to call cancel(): a stale window listener, a fresh
		// window listener, and a bubbling div handler. Keep only the fresh one.
		const source = readFileSync(new URL("../components/study/material-reader.tsx", import.meta.url), "utf8");
		assert.equal(source.match(/event\.key === "Escape"/g)?.length ?? 0, 1);
	});

	it("ends a stale material id in a not-found state with a way back", async () => {
		const text = await mount(emptyLibrary());
		assert.match(text, /That file no longer exists\./);
		assert.doesNotMatch(text, /Loading…/, "the loading state is not left on screen");
		const back = host.querySelector("a");
		assert.equal(back?.getAttribute("href"), "/subjects/s%201#files");
		cleanup();
	});

	it("offers Retry when the library cannot be loaded", async () => {
		const text = await mount(null, true);
		assert.match(text, /offline/);
		const retry = host.querySelector('[data-testid="reader-retry"]');
		assert.ok(retry, "the retry control is present");
		cleanup();
	});

	it("does not print Invalid Date for a filed audio note", async () => {
		const audio: Material = {
			id: "missing",
			sha256: "a".repeat(64),
			fileName: "voice.mp3",
			pageCount: 1,
			bytes: 100,
			scope: { subjectId: "s 1" },
			addedAt: "2026-01-01T00:00:00Z",
			phone: { mime: "audio/mpeg", messageId: "m1", sentAt: "not-a-date", durationSec: 3 },
		};
		const text = await mount({ ...emptyLibrary(), materials: [audio] });
		assert.match(text, /Date unknown/);
		assert.doesNotMatch(text, /Invalid Date/);
		cleanup();
	});
});
