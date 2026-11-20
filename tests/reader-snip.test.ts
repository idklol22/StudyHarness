/** Pure reader-snip helpers: citation text, composer draft insertion and the
 *  shared six-image count guard. No DOM, no network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readerSnipDraft, readerSnipReference } from "../lib/reader-snip.ts";
import { canAttachContentImage } from "../src/core/chat-images.ts";

test("a snip citation uses the app's (file, p. N) text", () => {
	assert.equal(readerSnipReference("Lecture 3.pdf", 12), "(Lecture 3.pdf, p. 12)");
});

test("a citation label wrapped in backticks or pipes is unwrapped first", () => {
	assert.equal(readerSnipReference("`Lecture 3.pdf`", 12), "(Lecture 3.pdf, p. 12)");
	assert.equal(readerSnipReference("|Lecture 3.pdf|", 12), "(Lecture 3.pdf, p. 12)");
});

test("an empty draft starts with the reference and one trailing newline", () => {
	assert.equal(readerSnipDraft("", "(Lecture 3.pdf, p. 12)"), "(Lecture 3.pdf, p. 12)\n");
});

test("existing text is preserved with exactly one newline separator before the reference", () => {
	const reference = "(Lecture 3.pdf, p. 12)";
	assert.equal(readerSnipDraft("What is this?", reference), `What is this?\n${reference}\n`);
	assert.equal(readerSnipDraft("What is this?\n\n", reference), `What is this?\n${reference}\n`);
	assert.equal(readerSnipDraft(`What is this?\n${reference}\n`, "(Other.pdf, p. 4)"),
		`What is this?\n${reference}\n(Other.pdf, p. 4)\n`);
});

test("the content-image count guard draws the line at six", () => {
	assert.equal(canAttachContentImage(5), true);
	assert.equal(canAttachContentImage(6), false);
});
