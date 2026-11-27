/** 01-T145 — the shared live-preview Markdown editor: pure seams + SSR. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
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

const { MarkdownEditor } = await import("../components/study-space/tiles/note-editor.tsx");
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

	it("the material reader renders its loading state", () => {
		const html = renderToStaticMarkup(createElement(MaterialReader, {
			subjectId: "s1", materialId: "m1",
		}));
		assert.match(html, /Loading/);
	});
});
