/** FIX B2 — pure rules behind the Obsidian-like note features. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	findBacklinks,
	findHeadingMatch,
	headingAnchor,
	parseWikiLinks,
	resolveWikiLink,
	resolveWikiLinks,
	type NoteDocument,
	type WikiCandidate,
} from "../src/core/study-space/wiki-links.ts";
import { overlayTokens } from "../src/core/study-space/editor-overlay.ts";
import { parseFrontmatter, setRawFrontmatter, stripFrontmatter, withFrontmatter } from "../src/core/study-space/frontmatter.ts";
import { searchNotes } from "../src/core/study-space/note-search.ts";
import { BUILTIN_TEMPLATES, renderTemplate, templateById } from "../src/core/study-space/note-templates.ts";
import { addVersion, historyKey, MAX_NOTE_VERSIONS, normalizeHistory } from "../src/core/study-space/note-history.ts";

const candidates: WikiCandidate[] = [
	{ id: "a", fileName: "Vectors.md", title: "Linear algebra", subjectId: "s1" },
	{ id: "b", fileName: "Vectors.md", subjectId: "s2" },
	{ id: "c", fileName: "lecture.pdf", subjectId: "s1" },
];

describe("wiki links: aliases, disambiguation, headings and backlinks", () => {
	it("parses aliases without changing plain links", () => {
		assert.deepEqual(parseWikiLinks("[[Vectors]]"), [{ raw: "[[Vectors]]", name: "Vectors" }]);
		assert.deepEqual(parseWikiLinks("[[Vectors#Intro|the basics]]"), [{
			raw: "[[Vectors#Intro|the basics]]", name: "Vectors", heading: "Intro", alias: "the basics",
		}]);
		assert.deepEqual(parseWikiLinks("[[Vectors|LA]] and [[lecture.pdf#p3]]").map((link) => link.alias), ["LA", undefined]);
	});

	it("finds cross-subject matches instead of stopping at the first", () => {
		assert.deepEqual(resolveWikiLinks("vectors", candidates).map((match) => match.materialId), ["a", "b"]);
		assert.deepEqual(resolveWikiLinks("missing", candidates), []);
		assert.equal(resolveWikiLink("Vectors", candidates)!.materialId, "a", "exact file name wins");
		assert.equal(resolveWikiLink("Linear algebra", candidates)!.materialId, "a");
		assert.equal(resolveWikiLink("lecture.pdf", candidates)!.kind, "pdf");
	});

	it("verifies heading anchors and never invents one", () => {
		const headings = ["## Intro", "## Deep Dive", "## Deep Dive (cont.)"];
		assert.equal(findHeadingMatch(headings, "intro"), "## Intro");
		assert.equal(findHeadingMatch(headings, "#Deep Dive"), "## Deep Dive");
		assert.equal(findHeadingMatch(headings, "Deep"), undefined, "ambiguous prefix");
		assert.equal(findHeadingMatch(headings, "Nowhere"), undefined);
		assert.match(headingAnchor("m1", "Deep Dive"), /^note-heading-m1-deep-dive$/);
	});

	it("lists notes that link to a target, once each, with context", () => {
		const docs: NoteDocument[] = [
			{ id: "n1", title: "First", subjectId: "s1", text: "Before [[Vectors]] after." },
			{ id: "n2", title: "Second", subjectId: "s2", text: "See [[Vectors|LA]] twice [[Vectors]]." },
			{ id: "n3", title: "Third", subjectId: "s1", text: "Nothing here." },
			{ id: "a", title: "Self", subjectId: "s1", text: "[[Vectors]]" },
		];
		const links = findBacklinks(docs, { id: "a", name: "Vectors" }, candidates);
		assert.deepEqual(links.map((entry) => entry.id), ["n1", "n2"]);
		assert.match(links[0]!.context, /Before \[\[Vectors\]\] after/);
		assert.equal(findBacklinks(docs, { id: "b", name: "Vectors" }, candidates).length, 0, "same name resolves to the first target");
	});
});

describe("overlay tokens cover standard Markdown without losing source bytes", () => {
	it("recognises links, images, autolinks and escapes", () => {
		const source = "See [site](https://x.test) and ![pic](a.png) <https://x.test> \\*literal\\*";
		const tokens = overlayTokens(source);
		assert.deepEqual(tokens.map((token) => token.type), ["text", "link", "text", "image", "text", "autolink", "text", "escape", "text", "escape"]);
		assert.equal(tokens.map((token) => token.raw).join(""), source);
	});

	it("recognises nested and underscore emphasis", () => {
		const tokens = overlayTokens("**outer *inner* tail** __bold__ _it_ ***both***");
		const types: string[] = tokens.map((token) => token.type);
		for (const type of ["bold", "italic", "boldItalic"]) assert.ok(types.includes(type), type);
		assert.equal(tokens.map((token) => token.raw).join(""), "**outer *inner* tail** __bold__ _it_ ***both***");
	});

	it("recognises ordered lists, ###+ headings and fence languages", () => {
		const tokens = overlayTokens("### Deep\n\n1. one\n\n```js\nlet x = 1;\n```");
		assert.ok(tokens.some((token) => token.type === "heading" && token.raw === "### "));
		assert.ok(tokens.some((token) => token.type === "ordered" && token.raw === "1. "));
		const fence = tokens.find((token) => token.type === "fence");
		assert.equal(fence?.text, "js");
		assert.equal(tokens.map((token) => token.raw).join(""), "### Deep\n\n1. one\n\n```js\nlet x = 1;\n```");
	});
});

describe("frontmatter read/edit keeps the body intact", () => {
	const note = "---\nsubject: s1\ntag: lecture\n---\n\n# Heading\n\nBody text.";
	it("reads subject and tag", () => {
		const parsed = parseFrontmatter(note);
		assert.equal(parsed.frontmatter.subject, "s1");
		assert.equal(parsed.frontmatter.tag, "lecture");
		assert.equal(parsed.body, "# Heading\n\nBody text.");
	});
	it("edits one key and preserves the rest", () => {
		const next = withFrontmatter(note, { tag: "exam" });
		assert.match(next, /tag: exam/);
		assert.match(next, /subject: s1/);
		assert.equal(stripFrontmatter(next), "# Heading\n\nBody text.");
	});
	it("reattaches the exact raw block", () => {
		const parsed = parseFrontmatter(note);
		assert.equal(setRawFrontmatter("# New body", parsed.raw), "---\nsubject: s1\ntag: lecture\n---\n\n# New body");
		assert.equal(setRawFrontmatter(note, ""), "# Heading\n\nBody text.");
	});
	it("leaves notes without frontmatter alone", () => {
		assert.deepEqual(parseFrontmatter("# Plain").frontmatter, {});
		assert.equal(stripFrontmatter("# Plain"), "# Plain");
	});
});

describe("note search ranks titles and returns snippets with subjects", () => {
	const docs: NoteDocument[] = [
		{ id: "1", title: "Vectors", subjectId: "s1", text: "A vector space has basis vectors." },
		{ id: "2", title: "Lecture 3", subjectId: "s2", text: "Today: linear combinations of vectors." },
	];
	it("returns title hits first with a snippet", () => {
		const results = searchNotes(docs, "vectors");
		assert.deepEqual(results.map((entry) => entry.id), ["1", "2"]);
		assert.equal(results[0]!.subjectId, "s1");
		assert.match(results[0]!.snippet, /vector space/);
	});
	it("is blank-safe and limit-bounded", () => {
		assert.deepEqual(searchNotes(docs, "  "), []);
		assert.equal(searchNotes(docs, "vectors", 1).length, 1);
	});
});

describe("templates and version history", () => {
	it("ships daily, meeting and concept templates with date/title substitution", () => {
		const ids = BUILTIN_TEMPLATES.map((entry) => entry.id);
		assert.deepEqual(ids, ["daily", "meeting", "concept"]);
		const daily = renderTemplate(templateById("daily")!, new Date("2026-11-29T12:00:00Z"));
		assert.match(daily, /# 2026-11-29/);
		assert.match(renderTemplate(templateById("concept")!, new Date(), "Entropy"), /# Entropy/);
	});

	it("caps, de-duplicates and defensively reads snapshots", () => {
		const first = addVersion([], "one", "2026-01-01T00:00:00Z");
		assert.equal(addVersion(first, "one", "2026-01-02T00:00:00Z").length, 1);
		let history = first;
		for (let i = 0; i < MAX_NOTE_VERSIONS + 3; i++) history = addVersion(history, `v${i}`);
		assert.equal(history.length, MAX_NOTE_VERSIONS);
		assert.equal(history[0]!.markdown, "v" + (MAX_NOTE_VERSIONS + 2));
		assert.equal(normalizeHistory([{ markdown: "x", savedAt: "now" }, null]).length, 1);
		assert.match(historyKey("m1"), /^lh:note-history:m1$/);
	});
});
