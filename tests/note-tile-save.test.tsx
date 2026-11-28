/** FIX B1 — no native prompts, localStorage drafts, in-app save dialog, no tab bleed. */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { registerHooks } from "node:module";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { NOTE_DRAFT_PREFIX, type TileRef } from "../src/core/index.ts";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
		}
		return nextLoad(url, context);
	},
});

const { NoteTile, NOTE_SAVE_REQUEST_EVENT } = await import("../components/study-space/tiles/note-tile.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;

const fakeStorage = () => {
	const data = new Map<string, string>();
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
		removeItem: (key: string) => { data.delete(key); },
		data,
	};
};
let storage: ReturnType<typeof fakeStorage>;

before(async () => {
	storage = fakeStorage();
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		Node: dom.window.Node,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		CustomEvent: dom.window.CustomEvent,
		self: globalThis,
		localStorage: storage,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
		cancelAnimationFrame: () => {},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	Object.assign(dom.window, { setTimeout, clearTimeout, localStorage: storage });
	({ createRoot } = await import("react-dom/client"));
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

type Call = { url: string; method: string; body?: string };
const originalFetch = globalThis.fetch;
let calls: Call[] = [];
let root: Root | undefined;
let host: HTMLElement;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
	status, headers: { "content-type": "application/json" },
});
const newTile = (id: string, state: Record<string, unknown> = {}): TileRef => ({
	id, kind: "note", subjectId: "s1", title: "New note", state,
});

function mount(tile: TileRef) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => {
		root!.render(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {},
		}));
	});
}

/** Re-render in the SAME slot: mimics a tabbed window whose renderer is reused. */
function remountInSameSlot(tile: TileRef) {
	act(() => {
		root!.render(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {},
		}));
	});
}

async function flush() {
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function typeIntoFirstBlock(text: string) {
	const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
	assert.ok(block, "the empty note has an editable first block");
	await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
	const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
	assert.ok(area, "the focused block exposes a textarea");
	const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
	const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
	await act(async () => { props!.onChange!({ target: { value: text } }); });
}

function stubFetch(files: string[] = []) {
	calls = [];
	globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) });
		if (url === "/api/study/note" && (init?.method ?? "GET") === "GET") {
			return json({ path: "C:/data/notes", files });
		}
		if (url === "/api/study/note" && init?.method === "POST") return json({ material: { id: "mat_1" }, fileName: "created.md" });
		return json({ error: "not stubbed" }, 404);
	};
}

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = undefined;
	host?.remove();
	storage.data.clear();
	globalThis.fetch = originalFetch;
	calls = [];
});

describe("new note save flow", () => {
	it("never calls window.prompt and never creates a material while typing", async () => {
		let prompts = 0;
		(dom.window as unknown as Record<string, unknown>).prompt = () => { prompts++; throw new Error("native prompt is forbidden"); };
		stubFetch();
		mount(newTile("draft-1"));
		await typeIntoFirstBlock("Typed locally");
		await flush();
		assert.equal(prompts, 0, "no native prompt");
		assert.equal(calls.filter((call) => call.method === "POST").length, 0, "no server write while typing");
		assert.equal(storage.getItem(`${NOTE_DRAFT_PREFIX}draft-1`), "Typed locally", "a running draft lives in localStorage");
	});

	it("opens an in-app dialog with subject prefill and saves in one call", async () => {
		const today = new Date().toISOString().slice(0, 10);
		stubFetch([`${today} Notes.md`]);
		mount({ ...newTile("draft-2"), state: { subjectName: "Cell Biology" } });
		await typeIntoFirstBlock("Body text");
		const open = host.querySelector<HTMLElement>('[data-testid="note-save-open"]');
		assert.ok(open, "an explicit in-app save affordance exists");
		await act(async () => { open!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await flush();
		assert.ok(host.querySelector('[role="dialog"]'), "the in-app modal is shown");
		const subject = host.querySelector<HTMLInputElement>('[data-testid="note-save-subject"]');
		assert.equal(subject?.value, "Cell Biology", "subject is prefilled from context");
		const name = host.querySelector<HTMLInputElement>('[data-testid="note-save-name"]');
		assert.ok(name && name.value.length > 0);

		// A duplicate name warns and shows a suffixed, editable filename.
		const propsKey = Object.keys(name!).find((key) => key.startsWith("__reactProps"));
		const props = (name as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
		await act(async () => { props!.onChange!({ target: { value: "Notes" } }); });
		assert.match(host.querySelector('[data-testid="note-save-warning"]')?.textContent ?? "", /already exists/);
		assert.match(host.querySelector('[data-testid="note-save-filename"]')?.textContent ?? "", /Notes \(2\)\.md$/);

		const confirm = host.querySelector<HTMLElement>('[data-testid="note-save-confirm"]');
		await act(async () => { confirm!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await flush();
		const create = calls.find((call) => call.method === "POST" && call.url === "/api/study/note");
		assert.ok(create, "one create call is made");
		const body = JSON.parse(create!.body ?? "{}") as Record<string, unknown>;
		assert.equal(body.action, "create");
		assert.equal(body.name, "Notes");
		assert.equal(body.subject, "Cell Biology");
		assert.equal(body.text, "Body text");
		assert.equal(calls.filter((call) => call.url === "/api/study/materials").length, 0, "no legacy two-step upload");
		assert.equal(storage.getItem(`${NOTE_DRAFT_PREFIX}draft-2`), null, "the saved draft is cleared");
		assert.equal(host.querySelector('[role="dialog"]'), null);
	});

	it("supports the shell's close-request event instead of a native confirm", async () => {
		stubFetch();
		mount(newTile("draft-3"));
		let closed: boolean | undefined;
		await act(async () => {
			window.dispatchEvent(new CustomEvent(NOTE_SAVE_REQUEST_EVENT, {
				detail: { tileId: "draft-3", done: (value: boolean) => { closed = value; } },
			}));
		});
		await flush();
		assert.ok(host.querySelector('[role="dialog"]'), "closing asks in-app, not with window.confirm");
		const cancel = host.querySelector<HTMLElement>('[data-testid="note-save-cancel"]');
		await act(async () => { cancel!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		assert.equal(closed, true);
		assert.equal(host.querySelector('[role="dialog"]'), null);
	});
});

describe("tab state bleed regression", () => {
	it("a second note opened in the same window starts empty", async () => {
		stubFetch();
		mount(newTile("tab-a"));
		await typeIntoFirstBlock("First note secret text");
		assert.match(host.textContent ?? "", /First note secret text/);

		// The strip reuses one TileWindow when the active tab changes; the
		// renderer must still mount a fresh surface for the new tile id.
		remountInSameSlot({ ...newTile("tab-b"), title: "Second note" });
		await flush();
		assert.doesNotMatch(host.textContent ?? "", /First note secret text/, "the previous note's text did not bleed into the new tab");
		assert.match(host.textContent ?? "", /Start writing, or type \/ for blocks\./);
	});
});
