import assert from "node:assert/strict";
import { it } from "node:test";
import { parseFrontmatter, withFrontmatter } from "../src/core/study-space/frontmatter.ts";

it("withFrontmatter keeps untouched block lists, comments and unknown keys verbatim", () => {
	const note = "---\nsubject: Bio\ntags:\n  - a\n  - b\n# keep me\nowner: me\n---\n\nBody\n";
	const out = withFrontmatter(note, { subject: "Chem" });
	assert.equal(out, "---\nsubject: Chem\ntags:\n  - a\n  - b\n# keep me\nowner: me\n---\n\nBody\n");
});

it("withFrontmatter replaces a multi-line key, deletes and appends keys", () => {
	const note = "---\ntags:\n  - a\n  - b\nsubject: Bio\n---\nBody";
	const out = withFrontmatter(note, { tags: ["x", "y"], subject: undefined, tag: "t" });
	assert.equal(out, "---\ntags: [x, y]\ntag: t\n---\n\nBody");
	assert.deepEqual(parseFrontmatter(out).frontmatter.tags, ["x", "y"]);
});
