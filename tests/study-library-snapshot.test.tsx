/** QC-r1: a committed library snapshot (e.g. the add-subject POST response)
 *  must win over an older GET already held in useLibrary's local state.
 *  linkedom, never jsdom (swarm/DECISIONS.md). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";

const { createRoot } = await import("react-dom/client");
const { useLibrary } = await import("../components/study/subject-panel.tsx");
const { createSubject, emptyLibrary } = await import("../src/core/study/model.ts");
const { flushSnapshot, writeSnapshot } = await import("../src/lib/snapshot-cache.ts");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();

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

function Harness() {
	const { library } = useLibrary();
	return <div data-testid="names">{library.subjects.map((s) => s.name).join(",")}</div>;
}

describe("QC-r1 useLibrary snapshot authority", () => {
	it("shows a subject added through a snapshot after a GET already landed", async () => {
		const beforeLib = createSubject(emptyLibrary(), "Existing").library;
		const afterLib = createSubject(beforeLib, "New subject").library;
		(globalThis as Record<string, unknown>).fetch = (async () => ({
			json: async () => ({ library: beforeLib }),
		})) as unknown as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		const root: Root = createRoot(host);
		act(() => { root.render(<Harness />); });
		await act(async () => {});
		const names = () => host.querySelector('[data-testid="names"]')?.textContent ?? "";
		assert.equal(names(), "Existing", "the first GET paints");

		// The create action writes the POST response into the snapshot with no GET.
		await act(async () => {
			writeSnapshot("library", afterLib);
			flushSnapshot("library");
		});
		assert.equal(names(), "Existing,New subject", "the snapshot wins over the older fetch");
		act(() => { root.unmount(); });
		host.remove();
	});
});
