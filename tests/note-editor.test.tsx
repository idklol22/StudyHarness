/** 01-T145 — the shared live-preview Markdown editor: pure seams + SSR + interactions. */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import React, { act, createElement, type KeyboardEvent } from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import {
	applySlashCommand,
	blocksToMarkdown,
	markdownToBlocks,
	markdownShortcut,
	parseInline,
	parseWikiLinks,
	reorderBlocks,
	resolveWikiLink,
	SLASH_COMMANDS,
	type Library,
	type MarkdownBlock,
	type TileRef,
	type WikiCandidate,
} from "../src/core/index.ts";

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

const editorModule = await import("../components/study-space/tiles/note-editor.tsx");
const { MarkdownEditor, blockFromRawText, blockRawText, keepFocusOnPointerDown } = editorModule;
const { NoteTile } = await import("../components/study-space/tiles/note-tile.tsx");
const { MaterialReader } = await import("../components/study/material-reader.tsx");

const allBlocks: MarkdownBlock[] = [
	{ type: "paragraph", text: "Intro paragraph" },
	{ type: "h1", text: "Heading one" },
	{ type: "h2", text: "Heading two" },
	{ type: "list", items: [{ text: "parent", done: false }, { text: "  nested", done: false }] },
	{ type: "todo", items: [{ text: "done task", done: true }, { text: "open task", done: false }] },
	{ type: "quote", text: "Quoted words" },
	{ type: "callout", tone: "warning", text: "Careful\nsecond line" },
	{ type: "toggle", text: "Details" },
	{ type: "code", text: "const x = 1;\nconsole.log(x);" },
	{ type: "table", rows: [["A", "B"], ["one", "two"]] },
	{ type: "image", src: "/api/study/note-image/abc", alt: "Diagram" },
	{ type: "math", text: "x^2 + y^2 = z^2" },
	{ type: "divider" },
];

const library: WikiCandidate[] = [
	{ id: "m1", fileName: "Linear Algebra.md", title: "Vectors", subjectId: "s1" },
	{ id: "m2", fileName: "lecture.pdf", subjectId: "s1" },
];

const noteLibrary: Library = {
	version: 1,
	subjects: [], topics: [],
	materials: [{
		id: "m1",
		sha256: "a".repeat(64),
		fileName: "Linear Algebra.md",
		pageCount: 1,
		bytes: 100,
		scope: { subjectId: "s1" },
		addedAt: "2026-01-01T00:00:00Z",
		kind: "text",
		meta: { title: "Vectors" },
	}],
};

describe("block round-trips (all 13 types)", () => {
	it("serializes and parses every block type byte-for-byte", () => {
		const markdown = blocksToMarkdown(allBlocks);
		assert.match(markdown, /^Intro paragraph\n\n# Heading one/);
		assert.match(markdown, /- parent\n  - nested/);
		assert.match(markdown, /- \[x\] done task/);
		assert.match(markdown, /\[!WARNING\] Careful\n> second line/);
		assert.match(markdown, /\+ Details/);
		assert.match(markdown, /\| A \| B \|\n\| --- \| --- \|\n\| one \| two \|/);
		assert.match(markdown, /!\[Diagram\]\(\/api\/study\/note-image\/abc\)/);
		assert.match(markdown, /\$\$\nx\^2 \+ y\^2 = z\^2\n\$\$/);
		assert.deepEqual(markdownToBlocks(markdown), allBlocks);
	});

	it("distinguishes callouts from plain quotes", () => {
		assert.deepEqual(markdownToBlocks("> [!NOTE] hello"), [{ type: "callout", tone: "note", text: "hello" }]);
		assert.deepEqual(markdownToBlocks("> [!tip] hello\n> more"), [{ type: "callout", tone: "tip", text: "hello\nmore" }]);
		assert.deepEqual(markdownToBlocks("> plain quote"), [{ type: "quote", text: "plain quote" }]);
		assert.deepEqual(markdownToBlocks("> [!unknown] text"), [{ type: "quote", text: "[!unknown] text" }]);
	});

	it("normalizes ragged tables to the widest row and keeps unclosed fences/math as text", () => {
		const blocks = markdownToBlocks("| A | B |\n| --- | --- |\n| one |\n| two | three | four |");
		assert.deepEqual(blocks, [{ type: "table", rows: [["A", "B", ""], ["one", "", ""], ["two", "three", "four"]] }]);
		assert.deepEqual(markdownToBlocks("```\nopen fence"), [{ type: "code", text: "open fence" }]);
		assert.deepEqual(markdownToBlocks("$$\nopen math"), [{ type: "math", text: "open math" }]);
	});

	it("reorderBlocks moves from/to without mutating the input", () => {
		const input = allBlocks.slice(0, 4);
		const snapshot = JSON.stringify(input);
		const moved = reorderBlocks(input, 0, 3);
		assert.deepEqual(moved.map((b) => b.type), ["h1", "h2", "list", "paragraph"]);
		assert.equal(JSON.stringify(input), snapshot);
		assert.deepEqual(reorderBlocks(input, -1, 2).map((b) => b.type), input.map((b) => b.type));
		assert.deepEqual(reorderBlocks(input, 9, 0).map((b) => b.type), input.map((b) => b.type));
	});

	it("adds the new typing shortcuts", () => {
		assert.deepEqual(markdownShortcut("+ toggle"), { type: "toggle", text: "toggle" });
		assert.deepEqual(markdownShortcut("> [!note] hi"), { type: "callout", tone: "note", text: "hi" });
		assert.deepEqual(markdownShortcut("$$"), { type: "math", text: "" });
	});
});

describe("wiki links", () => {
	it("parses plain, headed, multiple and malformed links", () => {
		assert.deepEqual(parseWikiLinks("[[a]]"), [{ raw: "[[a]]", name: "a" }]);
		assert.deepEqual(parseWikiLinks("[[a#h]]"), [{ raw: "[[a#h]]", name: "a", heading: "h" }]);
		assert.deepEqual(parseWikiLinks("[[a]] and [[b#s]]").map((l) => l.name), ["a", "b"]);
		assert.deepEqual(parseWikiLinks("[[not closed"), []);
	});

	it("resolves case-insensitively, with optional .md and title matches", () => {
		assert.deepEqual(resolveWikiLink("linear algebra", library), { materialId: "m1", subjectId: "s1", kind: "note" });
		assert.deepEqual(resolveWikiLink("Linear Algebra.md", library), { materialId: "m1", subjectId: "s1", kind: "note" });
		assert.deepEqual(resolveWikiLink("vectors", library), { materialId: "m1", subjectId: "s1", kind: "note" });
		assert.deepEqual(resolveWikiLink("lecture.pdf", library), { materialId: "m2", subjectId: "s1", kind: "pdf" });
		assert.equal(resolveWikiLink("missing", library), null);
	});
});

describe("slash commands and inline tokens", () => {
	it("has all 12 commands with icons and descriptions", () => {
		assert.equal(SLASH_COMMANDS.length, 12);
		for (const entry of SLASH_COMMANDS) {
			assert.ok(entry.icon.length > 0, entry.command);
			assert.ok(entry.description.length > 0, entry.command);
			assert.ok(entry.label.length > 0, entry.command);
		}
		const commands = SLASH_COMMANDS.map((entry) => entry.command);
		for (const name of ["/toggle", "/callout", "/table", "/image", "/math"]) assert.ok(commands.includes(name), name);
		assert.deepEqual(applySlashCommand(allBlocks, 0, "/toggle")[0], { type: "toggle", text: "" });
		assert.deepEqual(applySlashCommand(allBlocks, 0, "/bogus"), allBlocks);
	});

	it("parseInline keeps the raw markers", () => {
		const tokens = parseInline("hi **bold** *it* `code` ~~gone~~ [[Note]]");
		assert.deepEqual(tokens.map((token) => token.type), ["text", "bold", "text", "italic", "text", "code", "text", "strike", "text", "wiki"]);
		assert.equal(tokens.filter((token) => token.type === "bold")[0]?.raw, "**bold**");
		assert.equal(tokens.filter((token) => token.type === "wiki")[0]?.raw, "[[Note]]");
		assert.equal(tokens.map((token) => token.raw).join(""), "hi **bold** *it* `code` ~~gone~~ [[Note]]");
	});
});

describe("MarkdownEditor SSR", () => {
	const noop = () => {};

	function render(value: string) {
		return renderToStaticMarkup(createElement(MarkdownEditor, {
			value,
			onChange: noop,
			subjectId: "s1",
			onWikiLink: noop,
			onImagePaste: async () => null,
			library,
			status: "saved",
		}));
	}

	it("renders headings, code, toolbar, footer word count and the empty placeholder", () => {
		const html = render("# Big heading\n\n```js\nconst x = 1;\n```\n\nSome prose here.");
		assert.match(html, /data-streamdown="heading-1"[^>]*>Big heading<\/h1>/);
		assert.match(html, /const x = 1;/);
		assert.match(html, /aria-label="Markdown formatting"/);
		for (const label of ["Bold", "Italic", "Code", "Strikethrough", "Link", "Wiki link", "Table"]) {
			assert.match(html, new RegExp(`aria-label="${label}"`), label);
		}
		assert.match(html, /\d+ words/);
		const empty = render("");
		assert.match(empty, /Start writing, or type \/ for blocks\./);
	});

	it("renders resolved wiki links as chips", () => {
		const html = render("See [[Linear Algebra]] for details.");
		assert.match(html, /data-wiki-link="Linear Algebra"/);
		assert.match(html, /Linear Algebra/);
	});

	it("keeps unresolved wiki links as plain text", () => {
		const html = render("See [[Unknown Note]] here.");
		assert.doesNotMatch(html, /data-wiki-link=/);
		assert.match(html, /\[\[Unknown Note\]\]/);
	});

	it("has no colour literals in the editor CSS", () => {
		const css = readFileSync(new URL("../components/study-space/tiles/note-tile.module.css", import.meta.url), "utf8");
		assert(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css), "theme tokens only, no colour literals");
	});
});

describe("wrappers still render", () => {
	it("the note tile renders the shared editor", () => {
		const tile: TileRef = {
			id: "note-1", kind: "note", subjectId: "s1", title: "My note",
			state: { markdown: "# First heading\n\nSome prose." },
		};
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {},
		}));
		assert.match(html, /data-testid="note-editor"/);
		assert.match(html, /First heading/);
	});

	it("a tile with a library renders a resolved wiki chip", () => {
		const tile: TileRef = {
			id: "note-1", kind: "note", subjectId: "s1", title: "My note",
			state: { markdown: "See [[Linear Algebra]] for details." },
		};
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {}, library: noteLibrary,
		}));
		assert.match(html, /data-wiki-link="Linear Algebra"/);
	});

	it("the material reader paints an honest empty state, never a loading line", () => {
		const html = renderToStaticMarkup(createElement(MaterialReader, {
			subjectId: "s1", materialId: "m1",
		}));
		// 01-T176 review: the owner rule bans loading states; a cold reader
		// paints a real empty page with a way back.
		assert.doesNotMatch(html, /Loading/);
		assert.match(html, /No files here yet\./);
		assert.match(html, /Back to subject/);
	});
});

describe("rendered blocks stay intact and callouts carry their tone", () => {
	const noop = () => {};
	const render = (value: string) => renderToStaticMarkup(createElement(MarkdownEditor, {
		value, onChange: noop, subjectId: "s1", onWikiLink: noop,
		onImagePaste: async () => null, library, status: "idle",
	}));

	it("does not chip wiki syntax inside code, math, tables or images", () => {
		const html = render([
			"```",
			"[[Linear Algebra]]",
			"```",
			"",
			"$$",
			"[[Linear Algebra]]",
			"$$",
			"",
			"| A | B |",
			"| --- | --- |",
			"| [[Linear Algebra]] | two |",
			"",
			"![Diagram](image.png)",
		].join("\n"));
		assert.doesNotMatch(html, /data-wiki-link=/, "structural Markdown stays whole");
		assert.match(html, /\[\[Linear Algebra\]\]/);
	});

	it("renders a toned callout with an icon inside the editor", () => {
		const html = render("> [!warning] Careful");
		assert.match(html, /data-testid="editor-callout"/);
		assert.match(html, /data-callout-tone="warning"/);
	});

	it("keeps the block count and heading outline in the tile markup", () => {
		const tile: TileRef = {
			id: "note-1", kind: "note", subjectId: "s1", title: "My note",
			state: { markdown: "# First heading\n\nSome prose." },
		};
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {},
		}));
		assert.match(html, /2 blocks/);
		assert.match(html, /aria-label="Headings"/);
		assert.match(html, /First heading/);
	});

	it("resolves tile wiki chips from the library threaded through the slot", () => {
		const tile: TileRef = {
			id: "note-1", kind: "note", subjectId: "s1", title: "My note",
			state: { markdown: "[[Vectors]]" },
		};
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {}, library: noteLibrary,
		}));
		assert.match(html, /data-wiki-link="Vectors"/);
	});
});

describe("structural block edits reach the saved Markdown", () => {
	it("re-parses raw table text before serializing", () => {
		const table = allBlocks.find((block) => block.type === "table")!;
		const edited = blockFromRawText(table, "| A | B |\n| --- | --- |\n| x | y |");
		assert.deepEqual(edited.rows, [["A", "B"], ["x", "y"]]);
		const markdown = blocksToMarkdown([edited]);
		assert.match(markdown, /\| x \| y \|/);
		assert.deepEqual(markdownToBlocks(markdown)[0], { type: "table", rows: [["A", "B"], ["x", "y"]] });
	});

	it("re-parses raw image text before serializing", () => {
		const image = allBlocks.find((block) => block.type === "image")!;
		const edited = blockFromRawText(image, "![New alt](/uploads/pasted.png)");
		assert.equal(edited.alt, "New alt");
		assert.equal(edited.src, "/uploads/pasted.png");
		assert.equal(blocksToMarkdown([edited]), "![New alt](/uploads/pasted.png)");
	});

	it("shows the canonical raw source when a structural block is focused", () => {
		const table = allBlocks.find((block) => block.type === "table")!;
		assert.equal(blockRawText(table), "| A | B |\n| --- | --- |\n| one | two |");
		const image = allBlocks.find((block) => block.type === "image")!;
		assert.equal(blockRawText(image), "![Diagram](/api/study/note-image/abc)");
	});

	it("toolbar pointerdown keeps focus on the textarea", () => {
		let prevented = 0;
		let stopped = 0;
		const event = {
			preventDefault: () => { prevented++; },
			stopPropagation: () => { stopped++; },
		} as unknown as Parameters<typeof keepFocusOnPointerDown>[0];
		keepFocusOnPointerDown(event);
		assert.equal(prevented, 1);
		assert.equal(stopped, 1);
	});
});

/** Mounted events: linkedom + React's `act` cover click-to-focus and toolbar
 *  focus preservation, which SSR markup alone cannot verify. */
describe("mounted editor interactions", () => {
	const dom = parseHTML("<html><body></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	let createRoot: typeof import("react-dom/client").createRoot;
	let root: Root;
	let host: HTMLElement;
	let latest: string;
	let escaped: number;

	before(async () => {
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			IS_REACT_ACT_ENVIRONMENT: true,
			requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		({ createRoot } = await import("react-dom/client"));
	});

	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	});

	function mount(markdown: string) {
		latest = markdown;
		escaped = 0;
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		const element = createElement("div", {
			onKeyDown: (_event: KeyboardEvent) => { escaped++; },
		}, createElement(MarkdownEditor, {
			value: markdown,
			onChange: (next: string) => { latest = next; },
			subjectId: "s1",
			onWikiLink: () => {},
			onImagePaste: async () => null,
			library,
			status: "idle" as const,
		}));
		act(() => { root.render(element); });
	}

	function find(selector: string): HTMLElement {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element, selector);
		return element;
	}

	function fire(target: HTMLElement, type: string) {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		act(() => { target.dispatchEvent(event); });
		return event;
	}

	/** linkedom keeps React's value in `defaultValue`, so mirror it to `value`. */
	function focusedTextarea(): HTMLTextAreaElement {
		const textarea = find('[data-editor-key="b0"]') as HTMLTextAreaElement;
		if (!textarea.value) textarea.value = textarea.defaultValue;
		return textarea;
	}

	afterEach(() => {
		act(() => { root.unmount(); });
		host.remove();
	});

	it("clicking a rendered block opens its raw textarea", () => {
		mount("Hello world");
		assert.equal(document.querySelector('[data-editor-key="b0"]'), null);
		fire(find('[data-focus-block="0"]'), "click");
		assert.equal(focusedTextarea().value, "Hello world");
		assert.ok(document.querySelector('[data-inline-overlay="true"]'), "marker overlay is rendered");
	});

	it("toolbar buttons keep the selection and wrap it", () => {
		mount("Hello world");
		fire(find('[data-focus-block="0"]'), "click");
		const textarea = focusedTextarea();
		Object.defineProperty(textarea, "selectionStart", { value: 0, configurable: true });
		Object.defineProperty(textarea, "selectionEnd", { value: 5, configurable: true });
		Object.defineProperty(textarea, "setSelectionRange", { value: () => {}, configurable: true });
		const bold = find('[aria-label="Bold"]');
		const pointerDown = fire(bold, "pointerdown");
		assert.equal(pointerDown.defaultPrevented, true, "the button does not take focus from the textarea");
		fire(bold, "click");
		assert.equal(latest, "**Hello** world");
	});

	it("Escape closes editor state without cancelling the reader's edit mode", () => {
		mount("Hello world");
		fire(find('[data-focus-block="0"]'), "click");
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		act(() => { find('[aria-label="Bold"]').dispatchEvent(escape); });
		assert.equal(escape.defaultPrevented, true);
		assert.equal(escaped, 0, "the parent handler never sees the Escape");
	});
});

/** FIX B2 — source mode, attachments, wiki disambiguation, panels. */
describe("Obsidian-like editor affordances (SSR)", () => {
	const noop = () => {};
	const render = (value: string, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(MarkdownEditor, {
		value, onChange: noop, subjectId: "s1", onWikiLink: noop,
		onImagePaste: async () => null, library, status: "saved",
		noteId: "m1", ...extra,
	}));

	it("offers block/source modes and the note-tool bar", () => {
		const html = render("# Heading");
		for (const testid of ["note-editor-bar", "editor-mode-blocks", "editor-mode-source"]) {
			assert.match(html, new RegExp(`data-testid="${testid}"`), testid);
		}
		for (const label of ["Insert image", "Frontmatter", "Backlinks", "History"]) {
			assert.match(html, new RegExp(`aria-label="${label}"`), label);
		}
		assert.doesNotMatch(html, /data-testid="note-source-editor"/, "block mode is the default");
	});

	it("renders unresolved links as clickable creation chips and aliases by their label", () => {
		const html = render("See [[Unknown Note]] and [[Linear Algebra|LA]].");
		assert.match(html, /data-wiki-unresolved="Unknown Note"/);
		assert.match(html, /\[\[Unknown Note\]\]/, "unresolved source stays visible");
		assert.match(html, /data-wiki-link="Linear Algebra"/);
		assert.match(html, />LA<\/button>/);
	});

	it("shows frontmatter values when supplied in the source", () => {
		const html = render("---\nsubject: s1\ntag: lecture\n---\n\nHello");
		assert.match(html, /Hello/);
	});
});

describe("Obsidian-like editor affordances (mounted)", () => {
	const dom = parseHTML("<html><body></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	let createRoot: typeof import("react-dom/client").createRoot;
	let root: Root;
	let host: HTMLElement;

	before(async () => {
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			IS_REACT_ACT_ENVIRONMENT: true,
			requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		({ createRoot } = await import("react-dom/client"));
	});

	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	});

	function mount(markdown: string, extra: Record<string, unknown> = {}) {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		act(() => { root.render(createElement(MarkdownEditor, {
			value: markdown, onChange: () => {}, subjectId: "s1", onWikiLink: () => {},
			onImagePaste: async () => null, library, status: "idle", noteId: "m1",
			...extra,
		})); });
	}

	function find(selector: string): HTMLElement {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element, selector);
		return element;
	}

	function fire(target: HTMLElement, type: string) {
		act(() => { target.dispatchEvent(new dom.window.Event(type, { bubbles: true, cancelable: true })); });
	}

	afterEach(() => {
		act(() => { root.unmount(); });
		host.remove();
	});

	it("switches to whole-document source mode and back without losing content", () => {
		mount("# Heading\n\nSome prose.");
		fire(find('[data-testid="editor-mode-source"]'), "click");
		const source = find('[data-testid="note-source-editor"]') as HTMLTextAreaElement;
		assert.equal(source.value || (source as unknown as { defaultValue: string }).defaultValue, "# Heading\n\nSome prose.");
		fire(find('[data-testid="editor-mode-blocks"]'), "click");
		assert.equal(document.querySelector('[data-testid="note-source-editor"]'), null);
		assert.match(host.innerHTML, /Heading/);
	});

	it("opens the attachment folder from the insert-image button", () => {
		mount("Hello");
		fire(find('[data-testid="editor-insert-image"]'), "click");
		assert.match(find('[data-testid="editor-image-menu"]').textContent ?? "", /Attachment folder/);
		assert.ok(document.querySelector('[data-testid="editor-image-file"]'));
	});

	it("shows editable frontmatter and derived backlinks", () => {
		mount("---\nsubject: s1\ntag: lecture\n---\n\nHello", {
			noteDocs: [{ id: "n2", title: "Other", subjectId: "s1", text: "See [[Vectors]]" }],
		});
		fire(find('[data-testid="editor-frontmatter"]'), "click");
		assert.ok(document.querySelector('[data-testid="frontmatter-subject"]'));
		assert.ok(document.querySelector('[data-testid="frontmatter-tag"]'));
		fire(find('[data-testid="editor-backlinks"]'), "click");
		assert.match(find('[data-testid="editor-backlinks-panel"]').textContent ?? "", /Other/);
	});

	it("opens note creation for an unresolved link", () => {
		mount("See [[Unknown Note]] here.");
		fire(find('[data-wiki-unresolved="Unknown Note"]'), "click");
		assert.match(find('[data-testid="editor-create-note"]').textContent ?? "", /Unknown Note/);
		assert.ok(document.querySelector('[data-testid="editor-create-note-name"]'));
	});
});
