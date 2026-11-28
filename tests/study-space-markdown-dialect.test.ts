/** FIX A — the note dialect used to lose standard Markdown. Every case below
 *  is a regression for one item of the audit list in FIX-A-md-render.md.
 *  Pure seam: no React, no DOM, no IO. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  blocksToMarkdown,
  markdownShortcut,
  markdownToBlocks,
  parseInline,
  type MarkdownBlock,
} from "../src/core/study-space/markdown-blocks.ts";

describe("FIX A — note dialect keeps standard Markdown", () => {
  it("supports ### through ###### headings and round-trips them", () => {
    const doc = "# One\n\n### Three\n\n###### Six";
    assert.deepEqual(markdownToBlocks(doc), [
      { type: "h1", text: "One" },
      { type: "h3", text: "Three" },
      { type: "h6", text: "Six" },
    ]);
    assert.equal(blocksToMarkdown(markdownToBlocks(doc)), doc);
    assert.deepEqual(markdownShortcut("### Three"), { type: "h3", text: "Three" });
    assert.deepEqual(markdownShortcut("###### Six"), { type: "h6", text: "Six" });
  });

  it("supports ordered lists, including a non-canonical first number", () => {
    assert.deepEqual(markdownToBlocks("1. first\n2. second"), [{
      type: "ordered",
      items: [{ text: "first", done: false }, { text: "second", done: false }],
    }]);
    const offset: MarkdownBlock[] = markdownToBlocks("3. third\n4. fourth");
    assert.deepEqual(offset, [{ type: "ordered", start: 3, items: [
      { text: "third", done: false }, { text: "fourth", done: false },
    ] }]);
    assert.equal(blocksToMarkdown(offset), "3. third\n4. fourth");
    assert.deepEqual(markdownShortcut("1. first"), {
      type: "ordered", items: [{ text: "first", done: false }],
    });
  });

  it("preserves fenced-code info strings (syntax language and metastring)", () => {
    const doc = "```typescript startLine=4\nconst x: number = 1;\n```";
    assert.deepEqual(markdownToBlocks(doc), [{
      type: "code", lang: "typescript startLine=4", text: "const x: number = 1;",
    }]);
    assert.equal(blocksToMarkdown(markdownToBlocks(doc)), doc);
    // A bare fence still produces the canonical block with no `lang`.
    assert.deepEqual(markdownToBlocks("```\nx\n```"), [{ type: "code", text: "x" }]);
  });

  it("accepts both `[ ] ` and `- [ ] ` todo prefixes, serializing canonically", () => {
    assert.deepEqual(markdownToBlocks("- [ ] open\n- [x] done"), [{ type: "todo", items: [
      { text: "open", done: false }, { text: "done", done: true },
    ] }]);
    assert.deepEqual(markdownToBlocks("[ ] bare\n[x] checked"), [{ type: "todo", items: [
      { text: "bare", done: false }, { text: "checked", done: true },
    ] }]);
    assert.equal(blocksToMarkdown(markdownToBlocks("[ ] bare")), "- [ ] bare");
    assert.deepEqual(markdownShortcut("- [ ] task"), {
      type: "todo", items: [{ text: "task", done: false }],
    });
    assert.deepEqual(markdownShortcut("[x] task"), {
      type: "todo", items: [{ text: "task", done: true }],
    });
  });

  it("preserves GFM table alignment", () => {
    const doc = "| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |";
    assert.deepEqual(markdownToBlocks(doc), [{
      type: "table",
      rows: [["Left", "Center", "Right"], ["a", "b", "c"]],
      align: ["left", "center", "right"],
    }]);
    assert.equal(blocksToMarkdown(markdownToBlocks(doc)), doc);
  });

  it("keeps two-space hard line breaks but still drops stray single-space padding", () => {
    const doc = "line one  \nline two";
    assert.deepEqual(markdownToBlocks(doc), [{ type: "paragraph", text: doc }]);
    assert.equal(blocksToMarkdown(markdownToBlocks(doc)), doc);
    assert.equal(blocksToMarkdown(markdownToBlocks("# Head ")), "# Head");
  });

  it("parseInline handles links, images, autolinks, escapes, nested and underscore emphasis", () => {
    const md = "See [docs](https://x.test) and ![alt](/img.png).";
    assert.deepEqual(parseInline(md).map((token) => token.type), ["text", "link", "text", "image", "text"]);
    assert.equal(parseInline(md).map((token) => token.raw).join(""), md);

    assert.deepEqual(parseInline("<https://example.test> <a@b.test>").map((token) => token.type),
      ["autolink", "text", "autolink"]);
    assert.deepEqual(parseInline("https://bare.test/x").map((token) => token.type), ["autolink"]);

    const escaped = String.raw`\*literal\* **bold**`;
    assert.deepEqual(parseInline(escaped).map((token) => token.type),
      ["escape", "text", "escape", "text", "bold"]);
    assert.equal(parseInline(escaped).find((token) => token.type === "escape")?.text, "*");

    const nested = "**bold *with* nested** and ___triple___ and _under_ and __strong__";
    assert.deepEqual(parseInline(nested).map((token) => token.type),
      ["bold", "text", "bold", "text", "italic", "text", "bold"]);
    assert.equal(parseInline(nested).map((token) => token.raw).join(""), nested);
    // Intraword underscores are not emphasis.
    assert.deepEqual(parseInline("foo_bar_baz").map((token) => token.type), ["text"]);
  });

  it("accepts ***, ___ and --- as dividers and keeps the marker byte-for-byte", () => {
    for (const marker of ["---", "***", "___"]) {
      const blocks = markdownToBlocks(marker);
      assert.equal(blocks[0]!.type, "divider", marker);
      assert.equal(blocksToMarkdown(blocks), marker, marker);
    }
  });

  it("accepts all five callout kinds", () => {
    for (const kind of ["note", "tip", "important", "warning", "caution"] as const) {
      const doc = `> [!${kind.toUpperCase()}] Body`;
      assert.deepEqual(markdownToBlocks(doc), [{ type: "callout", tone: kind, text: "Body" }], kind);
      assert.equal(blocksToMarkdown(markdownToBlocks(doc)), doc, kind);
      assert.deepEqual(markdownShortcut(`> [!${kind}] Body`), {
        type: "callout", tone: kind, text: "Body",
      }, kind);
    }
  });

  it("round-trips a real-world GFM document byte-for-byte", () => {
    const gfm = [
      "# Study notes",
      "",
      "Intro with a hard break  ",
      "and the next line.",
      "",
      "### Details",
      "",
      "1. first",
      "2. second  ",
      "",
      "- [ ] open",
      "- [x] done",
      "",
      "```js startLine=2",
      "const x = 1;",
      "```",
      "",
      "| Left | Center | Right |",
      "| :--- | :---: | ---: |",
      "| a | b | c |",
      "",
      "***",
      "",
      "> [!IMPORTANT] Remember this.",
      "> Second line.",
      "",
      "See [docs](https://example.test/guide) and ![chart](/api/study/note-image/abc).",
    ].join("\n");
    assert.equal(blocksToMarkdown(markdownToBlocks(gfm)), gfm);
  });
});
