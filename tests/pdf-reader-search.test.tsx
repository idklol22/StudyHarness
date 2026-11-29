/** Reader states the PDF/text view used to leave silent: an empty file, and a
 *  failed page-text search (previously an unhandled rejection with no UI). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { Library, Material } from "../src/core/study/model.ts";

const { createRoot } = await import("react-dom/client");
const { PdfReaderView, searchPageNumbers } = await import("../components/study/pdf-reader.tsx");
const { emptyLibrary } = await import("../src/core/study/model.ts");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let root: Root;
let host: HTMLElement;

const material = (pageCount: number): Material => ({
	id: "m1",
	sha256: "a".repeat(64),
	fileName: "notes.md",
	pageCount,
	bytes: 100,
	scope: { subjectId: "s1" },
	addedAt: "2026-01-01T00:00:00Z",
	kind: "text",
});

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		self: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
		cancelAnimationFrame: () => {},
		IntersectionObserver: class { observe() {} disconnect() {} },
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.defineProperty(dom.window, "matchMedia", { configurable: true, value: () => ({ addEventListener() {}, removeEventListener() {} }) });
	Object.defineProperty(dom.window, "devicePixelRatio", { configurable: true, value: 1 });
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

async function mount(pageCount: number) {
	globals.fetch = async () => {
		const library: Library = { ...emptyLibrary(), materials: [material(pageCount)] };
		return { ok: true, json: async () => ({ library }) } as Response;
	};
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => { root.render(<PdfReaderView materialId="m1" />); });
}

function cleanup() {
	act(() => { root.unmount(); });
	host.remove();
}

describe("PdfReaderView states", () => {
	it("shows an empty state for a file with no pages", async () => {
		await mount(0);
		assert.match(host.textContent ?? "", /This file has no pages\./);
		assert.doesNotMatch(host.textContent ?? "", /Loading…/);
		cleanup();
	});
});

describe("reader page search", () => {
	it("collects matching page numbers in page order", async () => {
		const pages = ["one", "TWO two", "three"];
		assert.deepEqual(await searchPageNumbers(3, " two ", async (n) => pages[n - 1]!), [2]);
		assert.deepEqual(await searchPageNumbers(3, "", async (n) => pages[n - 1]!), [1, 2, 3]);
	});

	it("propagates a failed page read and surfaces it in the reader", async () => {
		await assert.rejects(searchPageNumbers(2, "hello", async () => { throw new Error("offline"); }), /offline/);
		const source = readFileSync(new URL("../components/study/pdf-reader.tsx", import.meta.url), "utf8");
		assert.match(source, /setSearchError\("Search failed\. Try again\."\)/);
		assert.match(source, /data-testid="reader-search-error"/);
		assert.match(source, /if \(!response\.ok\) throw new Error\("Could not search this page\."\)/);
	});
});
