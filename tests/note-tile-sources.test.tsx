/** 01-T149 — note tiles load every Markdown source and never save over unloaded content. */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { registerHooks } from "node:module";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { noteSaveDecision, type Library, type Material, type TileRef } from "../src/core/index.ts";

// CSS modules are build-time only; tsx needs a loader shim for the CSS import.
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

const { NoteTile } = await import("../components/study-space/tiles/note-tile.tsx");
const { useWorkspaceDrag } = await import("../components/study-space/use-workspace-drag.tsx");
const { MaterialReader } = await import("../components/study/material-reader.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;

before(async () => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		Node: dom.window.Node,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		CustomEvent: dom.window.CustomEvent,
		// next/link's prefetch shim reads `self.setTimeout` for idle callbacks.
		self: globalThis,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
		cancelAnimationFrame: () => {},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	// linkedom's window is a DOM shell, not a timer host.
	Object.assign(dom.window, { setTimeout, clearTimeout });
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
	status,
	headers: { "content-type": "application/json" },
});

function libraryOf(materials: Material[]): Library {
	return { version: 1, subjects: [], topics: [], materials };
}

function material(id: string, fileName: string, pageCount: number, meta?: Material["meta"]): Material {
	return {
		id,
		sha256: "a".repeat(64),
		fileName,
		pageCount,
		bytes: 9400,
		scope: { subjectId: "s1" },
		addedAt: "2026-01-01T00:00:00Z",
		kind: "text",
		...(meta ? { meta } : {}),
	};
}

/** Stub only what a note tile fetches; record every call so save timing is assertable. */
function stubFetch(library: Library, pages: Record<string, Record<number, string>>) {
	calls = [];
	globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({
			url,
			method: init?.method ?? "GET",
			...(typeof init?.body === "string" ? { body: init.body } : {}),
		});
		if (url === "/api/study/library") return json({ library });
		const page = /\/api\/study\/pages\/([^/]+)\/(\d+)\?format=text$/.exec(url);
		if (page) return json({ text: pages[decodeURIComponent(page[1]!)]?.[Number(page[2])] ?? "" });
		if (/\/api\/study\/materials\/[^/]+\/text$/.test(url)) return json({ library });
		if (url === "/api/study/note") return json({ material: library.materials[0], library });
		return json({ error: "not stubbed" }, 404);
	};
}

function mount(tile: TileRef, library?: Library) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => {
		root!.render(createElement(NoteTile, {
			tile,
			focused: false,
			setState() {},
			openTile() {},
			library,
		}));
	});
}

/** Mount the subject reader's Edit mode host (the shared `afterEach` tears it down). */
function mountReader(materialId: string) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => {
		root!.render(createElement(MaterialReader, { subjectId: "s1", materialId }));
	});
}

/** Let the library + page promises and React's follow-up commit settle. */
async function flush() {
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const saves = () => calls.filter((call) => call.method === "POST" && /\/text$|\/api\/study\/note$/.test(call.url));

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = undefined;
	host?.remove();
	globalThis.fetch = originalFetch;
	calls = [];
});

const libraryMaterial = material("mat_lib", "File Systems: 18.pdf and 19 (1).pdf notes.md", 2);
const libraryPages = {
	mat_lib: { 1: "# Library heading\n\nAlpha body", 2: "Beta tail" },
};

describe("note tile sources", () => {
	it("loads a library text material with the reader's pages-text loader", async () => {
		stubFetch(libraryOf([libraryMaterial]), libraryPages);
		mount({ id: "n1", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();
		assert.match(host.textContent ?? "", /Library heading/);
		assert.match(host.textContent ?? "", /Alpha body/);
		assert.match(host.textContent ?? "", /Beta tail/);
		assert.ok(calls.some((call) => call.url === "/api/study/library"));
		assert.ok(calls.some((call) => call.url === "/api/study/pages/mat_lib/2?format=text"));
	});

	it("resolves the material from the library prop without a library round trip", async () => {
		stubFetch(libraryOf([libraryMaterial]), libraryPages);
		mount({ id: "n1b", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} }, libraryOf([libraryMaterial]));
		await flush();
		assert.match(host.textContent ?? "", /Library heading/);
		assert.ok(!calls.some((call) => call.url === "/api/study/library"), "the supplied library is used directly");
		assert.ok(calls.some((call) => call.url === "/api/study/pages/mat_lib/1?format=text"));
	});

	it("shows a load error with retry instead of an empty editor", async () => {
		const library = libraryOf([libraryMaterial]);
		let fail = true;
		calls = [];
		globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) });
			if (url === "/api/study/library") return json({ library });
			const page = /\/api\/study\/pages\/([^/]+)\/(\d+)\?format=text$/.exec(url);
			if (page) {
				if (fail) return json({ error: "boom" }, 500);
				const pages = libraryPages.mat_lib as Record<number, string> | undefined;
				return json({ text: pages?.[Number(page[2])] ?? "" });
			}
			return json({ error: "not stubbed" }, 404);
		};
		mount({ id: "n1c", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();
		assert.match(host.textContent ?? "", /Could not load note/);
		assert.equal(saves().length, 0, "a failed load never schedules a save");
		const retry = host.querySelector<HTMLElement>('[data-testid="note-retry"]');
		assert.ok(retry, "a retry control is shown");
		fail = false;
		await act(async () => { retry!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await flush();
		assert.match(host.textContent ?? "", /Library heading/);
		assert.equal(host.querySelector('[data-testid="note-load-error"]'), null);
	});

	it("keeps a notes-folder note carried in tile state", async () => {
		const notes = material("mat_notes", "2026-01-01 Study notes.md", 1, { source: "notes" });
		stubFetch(libraryOf([notes]), {});
		mount({
			id: "n2", kind: "note", subjectId: "s1", title: "Study notes",
			fileId: "mat_notes",
			state: { fileId: "mat_notes", markdown: "## Notes folder heading\n\nSaved by hand" },
		});
		await flush();
		assert.match(host.textContent ?? "", /Notes folder heading/);
		assert.match(host.textContent ?? "", /Saved by hand/);
	});

	it("keeps a generated note carried in tile state", async () => {
		stubFetch(libraryOf([]), {});
		mount({
			id: "n3", kind: "generated", subjectId: "s1", title: "Flashcards - Topic",
			state: { markdown: "## Generated heading\n\nFrom the study agent" },
		});
		await flush();
		assert.match(host.textContent ?? "", /Generated heading/);
		assert.match(host.textContent ?? "", /From the study agent/);
	});
});

describe("data-safety guard", () => {
	it("refuses loading writes and unforced empty overwrites; keeps undo for an explicit clear", () => {
		assert.deepEqual(noteSaveDecision({ loadState: "loading", saved: "old text", next: "new text" }), { save: false, reason: "loading" });
		assert.deepEqual(noteSaveDecision({ loadState: "ready", saved: "old text", next: "" }), { save: false, reason: "empty-overwrite" });
		assert.deepEqual(noteSaveDecision({ loadState: "ready", saved: "old text", next: "", explicitClear: true }), { save: true, undo: "old text" });
		assert.deepEqual(noteSaveDecision({ loadState: "ready", saved: "old text", next: "new text" }), { save: true });
	});

	it("makes no save request while a library note is still loading", async () => {
		stubFetch(libraryOf([libraryMaterial]), libraryPages);
		mount({ id: "n4", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		assert.equal(saves().length, 0, "nothing is saved on the loading render");
		assert.equal(host.querySelector("textarea"), null, "no editor accepts keystrokes before the text arrives");
		await flush();
		assert.equal(saves().length, 0, "a completed load is not itself an edit");
	});

	it("refuses to overwrite a non-empty library note with empty content", async () => {
		stubFetch(libraryOf([libraryMaterial]), { mat_lib: { 1: "Alpha body", 2: "Beta tail" } });
		mount({ id: "n5", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();
		const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
		assert.ok(block, "the loaded heading is rendered as an editable block");
		await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
		assert.ok(area, "the focused block shows a raw textarea");
		if (!area!.value) area!.value = area!.defaultValue;
		assert.match(area!.value, /Alpha body/);
		// Invoke React's own onChange handler: linkedom's synthetic input event
		// is not picked up by React 19's change plugin for controlled textareas.
		const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
		const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
		const onChange = props?.onChange;
		assert.equal(typeof onChange, "function", "the textarea has a React change handler");
		await act(async () => { onChange!({ target: { value: "" } }); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
		assert.equal(saves().length, 0, "a blank draft never reaches the save route");
		assert.match(host.textContent ?? "", /Blank note was not saved/);
	});

	it("allows a deliberate clear but keeps the previous text recoverable via undo", async () => {
		stubFetch(libraryOf([libraryMaterial]), { mat_lib: { 1: "Alpha body", 2: "Beta tail" } });
		mount({ id: "n6", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();
		const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
		assert.ok(block);
		await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
		assert.ok(area);
		if (!area!.value) area!.value = area!.defaultValue;
		const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
		const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
		Object.defineProperty(area, "selectionStart", { configurable: true, value: 0 });
		Object.defineProperty(area, "selectionEnd", { configurable: true, value: area!.value.length });
		await act(async () => { props!.onSelect!({ target: area, currentTarget: area }); });
		await act(async () => { props!.onChange!({ target: { value: "" } }); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
		const clearedSave = saves().find((call) => JSON.parse(call.body ?? "{}").text === "");
		assert.ok(clearedSave, "an explicit clear is written through the material text route");
		assert.match(clearedSave!.url, /\/api\/study\/materials\/mat_lib\/text$/);
		const undo = host.querySelector<HTMLElement>('[data-testid="note-undo-clear"]');
		assert.ok(undo, "the previous text is recoverable");
		await act(async () => { undo!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
		assert.ok(saves().some((call) => JSON.parse(call.body ?? "{}").text === "Alpha body\nBeta tail"), "undo writes the previous text back");
	});
});

/** T157 — an editable surface must be reachable for every note source. */
describe("editable note sources", () => {
	const sources: Array<{
		label: string;
		tile: TileRef;
		library?: Library;
		pages: Record<string, Record<number, string>>;
	}> = [
		{
			label: "a library text material",
			tile: { id: "e1", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} },
			pages: libraryPages,
		},
		{
			label: "a notes-folder note carried in state",
			tile: {
				id: "e2", kind: "note", subjectId: "s1", title: "Study notes", fileId: "mat_notes",
				state: { fileId: "mat_notes", markdown: "## Notes folder heading\n\nSaved by hand" },
			},
			pages: {},
		},
		{
			label: "a generated note carried in state",
			tile: {
				id: "e3", kind: "generated", subjectId: "s1", title: "Generated",
				state: { markdown: "## Generated heading\n\nFrom the study agent" },
			},
			pages: {},
		},
		{
			label: "a brand-new empty note",
			tile: { id: "e4", kind: "note", subjectId: "s1", title: "New note", state: {} },
			pages: {},
		},
	];

	for (const source of sources) {
		it(`opens ${source.label} with a working editable surface`, async () => {
			const lib = libraryOf([libraryMaterial, material("mat_notes", "Study notes.md", 1, { source: "notes" })]);
			stubFetch(lib, source.pages);
			mount(source.tile, source.library);
			await flush();
			assert.ok(host.querySelector('[data-testid="note-editor"]'), "the editor is mounted once the content has loaded");
			assert.equal(host.querySelector('[data-testid="note-loading"]'), null);

			// A click on the rendered block reveals its raw Markdown textarea.
			const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
			assert.ok(block, "the first block is rendered as an editable block");
			await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
			assert.ok(area, "typing reaches a raw textarea");
			const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
			const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
			assert.equal(typeof props?.onChange, "function");
			await act(async () => { props!.onChange!({ target: { value: "Typed into every source" } }); });
			assert.match(host.textContent ?? "", /Typed into every source/);
		});
	}
});

describe("T157 load guard and pointer safety", () => {
	it("transitions a pending library load from loading to ready", async () => {
		let release!: (value: Response) => void;
		calls = [];
		globalThis.fetch = async (input: string | URL | Request) => {
			const url = String(input);
			calls.push({ url, method: "GET" });
			if (url === "/api/study/library") return json({ library: libraryOf([libraryMaterial]) });
			if (/\/api\/study\/pages\/mat_lib\/1\?format=text$/.test(url)) {
				return new Promise<Response>((resolve) => { release = resolve; });
			}
			return json({ text: "" });
		};
		mount({ id: "g1", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		// T176: the pending load is silent — the editor stays mounted with no
		// loading line, and the guard still holds writes until text arrives.
		assert.equal(host.querySelector('[data-testid="note-loading"]'), null, "no loading line while pending");
		assert.ok(host.querySelector('[data-testid="note-editor"]'), "the editor surface stays mounted while loading");
		assert.equal(saves().length, 0, "nothing is saved before the text arrives");
		for (let attempt = 0; attempt < 10 && typeof release !== "function"; attempt++) {
			await act(async () => { await Promise.resolve(); });
		}
		assert.equal(typeof release, "function", "the page fetch is in flight");
		await act(async () => { release(json({ text: "# Loaded heading" })); });
		await flush();
		assert.equal(host.querySelector('[data-testid="note-loading"]'), null, "no loading line after resolve either");
		assert.match(host.textContent ?? "", /Loaded heading/);
	});

	it("keeps keystrokes typed during an in-flight load instead of losing them to the fetched text", async () => {
		let release!: (value: Response) => void;
		calls = [];
		globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) });
			if (url === "/api/study/library") return json({ library: libraryOf([libraryMaterial]) });
			if (/\/api\/study\/pages\/mat_lib\/1\?format=text$/.test(url)) {
				return new Promise<Response>((resolve) => { release = resolve; });
			}
			return json({ text: "" });
		};
		mount({ id: "g1b", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		for (let attempt = 0; attempt < 10 && typeof release !== "function"; attempt++) {
			await act(async () => { await Promise.resolve(); });
		}
		assert.equal(typeof release, "function", "the page fetch is in flight");

		// The surface stays mounted while loading, so the learner can type into
		// the empty block even though the fetched text has not arrived yet.
		const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
		assert.ok(block, "the empty draft is an editable block while loading");
		await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
		assert.ok(area, "a textarea accepts keystrokes during the load");
		const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
		const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
		await act(async () => { props!.onChange!({ target: { value: "Typed while loading" } }); });
		assert.equal(saves().length, 0, "no save goes out while the load is pending");

		// Resolving the fetch must promote the typed draft, not replace it.
		await act(async () => { release(json({ text: "# Loaded heading" })); });
		await flush();
		assert.equal(host.querySelector('[data-testid="note-loading"]'), null, "the guard reaches ready");
		assert.match(host.textContent ?? "", /Typed while loading/, "the typed draft survives the load");
		assert.doesNotMatch(host.textContent ?? "", /Loaded heading/, "fetched text does not overwrite the draft");
		assert.ok(
			saves().some((call) => JSON.parse(call.body ?? "{}").text === "Typed while loading"),
			"the draft is persisted once the guard allows a write",
		);
	});

	it("treats an empty new note as ready without a network load", async () => {
		stubFetch(libraryOf([]), {});
		mount({ id: "g2", kind: "note", subjectId: "s1", title: "New note", state: {} });
		assert.equal(host.querySelector('[data-testid="note-loading"]'), null, "no load is pending for a new note");
		assert.ok(host.querySelector('[data-testid="note-editor"]'));
		await flush();
		assert.equal(host.querySelector('[data-testid="note-loading"]'), null);
		assert.equal(saves().length, 0);
	});

	it("clicking empty space in a non-empty note does not jump the caret to block 0", async () => {
		stubFetch(libraryOf([libraryMaterial]), libraryPages);
		mount({ id: "g3a", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();
		assert.ok(host.querySelector('[data-focus-block="0"]'), "the note has a rendered first block");
		const blocks = host.querySelector<HTMLElement>(".blocks");
		assert.ok(blocks, "the editor renders its blocks container");
		await act(async () => { blocks!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		assert.equal(host.querySelector('[data-editor-key="b0"]'), null, "the container click does not focus block 0 in a non-empty note");
	});

	it("a pointerdown inside the note body does not start a tile drag", async () => {
		stubFetch(libraryOf([libraryMaterial]), libraryPages);
		mount({ id: "g3", kind: "note", subjectId: "s1", title: "Notes", fileId: "mat_lib", state: {} });
		await flush();

		// Put the editor inside the same body/strip wrappers the tile window uses.
		const strip = document.createElement("div");
		strip.setAttribute("data-dnd-strip", "");
		const body = document.createElement("div");
		body.setAttribute("data-dnd-tile-body", "");
		body.append(host);
		strip.append(body);
		document.body.append(strip);
		let bubbled = 0;
		strip.addEventListener("pointerdown", () => { bubbled++; });
		const editor = host.querySelector<HTMLElement>('[data-testid="note-editor"]')!;
		assert.ok(editor.hasAttribute("data-dnd-no-drag"));
		const down = new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
		Object.defineProperties(down, {
			clientX: { value: 12 }, clientY: { value: 12 }, pointerId: { value: 1 }, button: { value: 0 },
		});
		await act(async () => { editor.dispatchEvent(down); });
		assert.equal(bubbled, 0, "the editor stops pointerdown before a drag handle can see it");
		assert.equal(strip.hasAttribute("data-dnd-active"), false);
		strip.remove();
	});

	it("the drag hook refuses a pointerdown armed from a tile body", async () => {
		const apiRef: { current: ReturnType<typeof useWorkspaceDrag> | null } = { current: null };
		function Harness() {
			apiRef.current = useWorkspaceDrag({ dispatch() {}, measure: () => null });
			return <div data-dnd-strip><div data-dnd-tile-body><span data-inside-note /></div></div>;
		}
		const hostDrag = document.createElement("div");
		document.body.append(hostDrag);
		const rootDrag = createRoot(hostDrag);
		await act(async () => { rootDrag.render(<Harness />); });
		const inside = hostDrag.querySelector<HTMLElement>("[data-inside-note]")!;
		await act(async () => {
			apiRef.current!.begin(
				{ kind: "tab", tabId: "n", fromGroupId: "g" },
				{ clientX: 0, clientY: 0, pointerId: 1, button: 0, currentTarget: inside, preventDefault() {} },
			);
		});
		assert.equal(apiRef.current!.drag.source, null, "no drag is armed from a note body");
		await act(async () => { rootDrag.unmount(); });
		hostDrag.remove();
	});
});

/** T157 step 3 — the shared editor changes apply to the subject reader's Edit mode too. */
describe("reader Edit mode", () => {
	const readerMaterial = material("mat_reader", "Reader note.md", 1);

	it("mounts an editable textarea, keeps the load/save guard, and stops pointerdown before a drag", async () => {
		const loaded = "Reader loaded body";
		stubFetch(libraryOf([readerMaterial]), { mat_reader: { 1: loaded } });
		mountReader("mat_reader");
		await flush();
		assert.match(host.textContent ?? "", /Reader loaded body/, "the note text is loaded before Edit is offered");
		const edit = host.querySelector<HTMLElement>('[data-testid="note-edit"]');
		assert.ok(edit, "the reader offers Edit once its text has arrived");
		await act(async () => { edit!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		await flush();

		const editor = host.querySelector<HTMLElement>('[data-testid="note-editor"]');
		assert.ok(editor, "the reader's Edit mode mounts the shared Markdown editor");
		assert.ok(editor!.hasAttribute("data-lh-note-editor"), "the editor carries the drag guard marker");
		const block = host.querySelector<HTMLElement>('[data-focus-block="0"]');
		assert.ok(block, "the loaded prose is an editable block");
		await act(async () => { block!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const area = host.querySelector<HTMLTextAreaElement>('[data-editor-key="b0"]');
		assert.ok(area, "an editable textarea appears in the reader");
		if (!area!.value) area!.value = area!.defaultValue;
		assert.match(area!.value, /Reader loaded body/);

		// The shared guard still refuses a write made before load is ready, and
		// an unforced blank draft may not overwrite the loaded reader text.
		assert.deepEqual(
			noteSaveDecision({ loadState: "loading", saved: loaded, next: "premature write" }),
			{ save: false, reason: "loading" },
		);
		const propsKey = Object.keys(area!).find((key) => key.startsWith("__reactProps"));
		const props = (area as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[propsKey!];
		assert.equal(typeof props?.onChange, "function");
		await act(async () => { props!.onChange!({ target: { value: "" } }); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
		assert.equal(saves().length, 0, "the reader's guard blocks a blank overwrite of a loaded note");

		// A pointerdown inside the reader editor must not arm a tile drag.
		const strip = document.createElement("div");
		strip.setAttribute("data-dnd-strip", "");
		const body = document.createElement("div");
		body.setAttribute("data-dnd-tile-body", "");
		body.append(host);
		strip.append(body);
		document.body.append(strip);
		let bubbled = 0;
		strip.addEventListener("pointerdown", () => { bubbled++; });
		const down = new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
		Object.defineProperties(down, {
			clientX: { value: 12 }, clientY: { value: 12 }, pointerId: { value: 1 }, button: { value: 0 },
		});
		await act(async () => { editor!.dispatchEvent(down); });
		assert.equal(bubbled, 0, "the reader editor stops pointerdown before a drag handle can see it");
		assert.equal(strip.hasAttribute("data-dnd-active"), false);
		strip.remove();
	});
});
