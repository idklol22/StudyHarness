/** Files tab polish: the per-file ⋯ menu closes on outside click and Escape,
 *  and the topic form starts fresh for each file. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { Library } from "../src/core/study/model.ts";

const { createRoot } = await import("react-dom/client");
const { FilesTable } = await import("../components/study/files-table.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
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
	globals.fetch = async () => ({ ok: true, json: async () => ({ notebooks: [] }) }) as Response;
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

async function mount() {
	const file = {
		id: "m1",
		sha256: "a".repeat(64),
		fileName: "A very long lecture file name that must not break the card.pdf",
		pageCount: 12,
		bytes: 100,
		scope: { subjectId: "s1" },
		addedAt: "2026-01-01T00:00:00Z",
	};
	const library: Library = { ...emptyLibrary(), materials: [file] };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root.render(<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
			<FilesTable library={library} subjectId="s1" files={[file]} topicPage={false} act={async () => {}} onMessage={() => {}} />
		</ServerEventsProvider>);
	});
}

function click(target: Element) {
	act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
}

function openMenu() {
	const button = host.querySelector('[data-testid="file-menu"]')!;
	assert.ok(button, "the file has an actions button");
	click(button);
	assert.ok(host.querySelector('[data-testid="file-menu-items"]'), "the menu opened");
}

function cleanup() {
	act(() => { root.unmount(); });
	host.remove();
}

describe("FilesTable menu", () => {
	it("closes on an outside pointerdown", async () => {
		await mount();
		openMenu();
		await act(async () => { document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })); });
		assert.equal(host.querySelector('[data-testid="file-menu-items"]'), null);
		cleanup();
	});

	it("closes on Escape", async () => {
		await mount();
		openMenu();
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		await act(async () => { document.dispatchEvent(escape); });
		assert.equal(host.querySelector('[data-testid="file-menu-items"]'), null);
		cleanup();
	});
});

describe("Files tab small-screen polish", () => {
	it("remounts the topic form per file and keeps idea actions reachable on touch", () => {
		const table = readFileSync(new URL("../components/study/files-table.tsx", import.meta.url), "utf8");
		assert.match(table, /key=\{placing\.id\}/, "a new file gets a fresh topic draft");
		for (const file of ["suggestions-card.tsx", "cards-panel.tsx"]) {
			const source = readFileSync(new URL(`../components/study/${file}`, import.meta.url), "utf8");
			assert.match(source, /max-sm:opacity-100/, `${file} keeps hover-only actions visible on small screens`);
		}
	});
});
