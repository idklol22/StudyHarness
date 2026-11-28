/** 02-T129 — pure Markdown blocks, slash commands, note-file replacement and rendering. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import {
	applySlashCommand,
	blocksFromState,
	blocksToMarkdown,
	emptyLibrary,
	emptyStudySpace,
	makeTileId,
	markdownShortcut,
	markdownToBlocks,
	normalizeSlash,
	replaceMaterialText,
	SLASH_COMMANDS,
	slashCommandAt,
	type Library,
	type MarkdownBlock,
	type Material,
	type TileRef,
} from "../src/core/index.ts";


// CSS modules are build-time only; tsx needs a loader shim for the tile's import.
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

const blocks: MarkdownBlock[] = [
	{ type: "paragraph", text: "Intro paragraph" },
	{ type: "h1", text: "Heading one" },
	{ type: "h2", text: "Heading two" },
	{ type: "list", items: [{ text: "parent", done: false }, { text: "  nested", done: false }] },
	{ type: "todo", items: [{ text: "done task", done: true }, { text: "open task", done: false }] },
	{ type: "quote", text: "Quoted words" },
	{ type: "code", text: "const x = 1;\nconsole.log(x);" },
	{ type: "divider" },
];

describe("blocksToMarkdown / markdownToBlocks", () => {
	it("round-trips all eight block types, nested list items and [x] todos", () => {
		const markdown = blocksToMarkdown(blocks);
		assert.match(markdown, /^Intro paragraph\n\n# Heading one/);
		assert.match(markdown, /- parent\n  - nested/);
		assert.match(markdown, /- \[x\] done task/);
		assert.match(markdown, /```\nconst x = 1;/);
		assert.deepEqual(markdownToBlocks(markdown), blocks);
	});

	it("normalises trailing blank lines and maps an empty document to one empty paragraph", () => {
		const markdown = `${blocksToMarkdown(blocks)}\n\n\n`;
		assert.deepEqual(markdownToBlocks(markdown), blocks);
		assert.deepEqual(blocksToMarkdown([]), "");
		assert.deepEqual(markdownToBlocks(""), [{ type: "paragraph", text: "" }]);
		assert.deepEqual(markdownToBlocks("   \n\n"), [{ type: "paragraph", text: "" }]);
	});

	it("ignores unknown block types when serialising", () => {
		const unknown = { type: "figure", text: "skipped" } as unknown as MarkdownBlock;
		assert.deepEqual(blocksToMarkdown([unknown, { type: "paragraph", text: "kept" }]), "kept");
	});

	it("reads defensive state: strings, arrays and malformed values", () => {
		assert.deepEqual(blocksFromState("# Hi"), [{ type: "h1", text: "Hi" }]);
		assert.deepEqual(blocksFromState([{ type: "h2", text: "Stored" }]), [{ type: "h2", text: "Stored" }]);
		assert.deepEqual(blocksFromState(null), [{ type: "paragraph", text: "" }]);
		assert.deepEqual(blocksFromState("not markdown"), [{ type: "paragraph", text: "not markdown" }]);
	});
});

describe("slash commands", () => {
	it("every command maps to the right block", () => {
		const expected: Record<string, MarkdownBlock> = {
			"/h1": { type: "h1", text: "" },
			"/h2": { type: "h2", text: "" },
			"/list": { type: "list", items: [{ text: "", done: false }] },
			"/todo": { type: "todo", items: [{ text: "", done: false }] },
			"/quote": { type: "quote", text: "" },
			"/code": { type: "code", text: "" },
			"/divider": { type: "divider" },
			"/toggle": { type: "toggle", text: "" },
			"/callout": { type: "callout", text: "", tone: "note" },
			"/table": { type: "table", rows: [["", ""], ["", ""]] },
			"/image": { type: "image", src: "", alt: "" },
			"/math": { type: "math", text: "" },
		};
		assert.equal(SLASH_COMMANDS.length, 12);
		for (const [command, block] of Object.entries(expected)) {
			assert.deepEqual(applySlashCommand([{ type: "paragraph", text: "" }], 0, command)[0], block, command);
		}
	});

	it("is case-insensitive and matches a line whose entire content is the command", () => {
		assert.equal(normalizeSlash(" /H1 "), "/h1");
		assert.equal(slashCommandAt("/H1"), "/h1");
		assert.equal(slashCommandAt(" /todo "), "/todo");
		assert.equal(slashCommandAt("text /h1 more"), null);
		assert.equal(slashCommandAt("/unknown"), null);
		assert.deepEqual(applySlashCommand(blocks, 0, "/H1")[0], { type: "h1", text: "" });
	});

	it("leaves the input untouched for an unknown command or bad index", () => {
		const input: MarkdownBlock[] = [{ type: "paragraph", text: "keep" }];
		assert.equal(applySlashCommand(input, 0, "/bogus"), input);
		assert.equal(applySlashCommand(input, 4, "/h1"), input);
		assert.deepEqual(input, [{ type: "paragraph", text: "keep" }]);
	});
});

describe("markdown typing shortcuts", () => {
	it("converts each prefix and returns null for a plain line", () => {
		assert.deepEqual(markdownShortcut("# Heading"), { type: "h1", text: "Heading" });
		assert.deepEqual(markdownShortcut("## Sub"), { type: "h2", text: "Sub" });
		assert.deepEqual(markdownShortcut("- item"), { type: "list", items: [{ text: "item", done: false }] });
		assert.deepEqual(markdownShortcut("[ ] task"), { type: "todo", items: [{ text: "task", done: false }] });
		assert.deepEqual(markdownShortcut("> quote"), { type: "quote", text: "quote" });
		assert.deepEqual(markdownShortcut("```"), { type: "code", text: "" });
		assert.equal(markdownShortcut("just text"), null);
		assert.equal(markdownShortcut("#not-a-shortcut"), null);
		assert.equal(markdownShortcut(""), null);
	});
});

describe("replaceMaterialText", () => {
	const hash = (letter: string) => letter.repeat(64);
	const material = (id: string, letter: string): Material => ({
		id,
		sha256: hash(letter),
		fileName: `${id}.md`,
		pageCount: 3,
		bytes: 100,
		scope: { subjectId: id === "m1" ? "s1" : "s2" },
		addedAt: "2026-01-01T00:00:00Z",
		kind: "text",
	});

	function library(): Library {
		return {
			version: 1,
			subjects: [
				{ id: "s1", name: "One", createdAt: "2026-01-01T00:00:00Z", context: "" },
				{ id: "s2", name: "Two", createdAt: "2026-01-01T00:00:00Z", context: "" },
			],
			topics: [],
			materials: [material("m1", "a"), material("m2", "b")],
		};
	}

	it("throws for an unknown id", () => {
		assert.throws(() => replaceMaterialText(library(), "missing", "text", { hash: hash("c"), bytes: 4, pageCount: 1 }));
	});

	it("updates only the named material and never mutates the input", () => {
		const original = library();
		const frozen = JSON.stringify(original);
		const updated = replaceMaterialText(original, "m1", "new note text", {
			hash: hash("c"), bytes: 24, pageCount: 7,
		});
		assert.equal(JSON.stringify(original), frozen, "input library is unchanged");
		assert.notEqual(updated, original);
		assert.notEqual(updated.materials, original.materials);
		assert.deepEqual(updated.materials[0], {
			...original.materials[0]!, sha256: hash("c"), bytes: 24, pageCount: 7, kind: "text",
		});
		assert.deepEqual(updated.materials[1], original.materials[1], "other materials are untouched");
		assert.deepEqual(updated.subjects, original.subjects, "scopes are untouched");
	});

	it("uses injected page counting when supplied", () => {
		const updated = replaceMaterialText(library(), "m2", "a\nb\nc", { hash: hash("d"), bytes: 5, pageCount: 2 });
		assert.equal(updated.materials[1]!.pageCount, 2);
	});
});

describe("NoteTile rendering", () => {
	it("shows the first block and the slash trigger, with no hard-coded colours in the CSS", () => {
		const tile: TileRef = {
			id: "note-1",
			kind: "note",
			subjectId: "s1",
			title: "My note",
			state: { markdown: "# First heading\n\n/for" },
		};
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile, focused: false, setState() {}, openTile() {},
		}));
		assert.match(html, /First heading/);
		assert.match(html, /data-testid="note-editor"/);
		assert.match(html, /\/ for blocks\./, "the slash trigger is available in the placeholder");

		const css = readFileSync(new URL("../components/study-space/tiles/note-tile.module.css", import.meta.url), "utf8");
		assert(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css), "theme tokens only, no colour literals");
	});

	it("uses no native dialogs and hides the duplicated empty-note welcome text", () => {
		const source = readFileSync(new URL("../components/study-space/tiles/note-tile.tsx", import.meta.url), "utf8");
		assert.doesNotMatch(source, /window\.(prompt|confirm)\s*\(/, "no native prompt/confirm call in the note flow");
		const css = readFileSync(new URL("../components/study-space/tiles/note-tile.module.css", import.meta.url), "utf8");
		assert.match(css, /\.blocks:has\(\.placeholder:not\(\.placeholderHidden\)\) \.textarea::placeholder/,
			"the overlay placeholder hides the focused textarea's identical copy");
	});

	it("registers itself for the note kind and resets malformed state", () => {
		assert.equal(typeof NoteTile, "function");
		assert.equal(typeof makeTileId, "function");
		assert.equal(typeof emptyStudySpace, "function");
		assert.equal(typeof emptyLibrary, "function");
		const html = renderToStaticMarkup(createElement(NoteTile, {
			tile: { id: "n", kind: "note", subjectId: "s", title: "t", state: "not-a-record" } as unknown as TileRef,
			focused: false, setState() {}, openTile() {},
		}));
		assert.match(html, /Start writing, or type \/ for blocks\./);
	});
});
