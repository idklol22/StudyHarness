import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildContextHeader,
	sanitizeViewContext,
	type VisibleContextEntry,
} from "../src/core";

const entry = (kind: VisibleContextEntry["kind"], title: string, extra: Partial<VisibleContextEntry> = {}): VisibleContextEntry => ({ kind, title, ...extra });

describe("buildContextHeader", () => {
	it("returns an empty string for no entries", () => {
		assert.equal(buildContextHeader([]), "");
	});

	it("formats one compact line per tile with floored pages and chat labels", () => {
		const out = buildContextHeader([
			entry("pdf", "vm-smalltables", { fileId: "f1", page: 5.8 }),
			entry("slides", "Lecture 3"),
			entry("chat", "notes"),
			entry("note", "Scratch", { fileId: "f2", page: 2.2 }),
		]);
		assert.equal(out, "- vm-smalltables p. 5\n- Lecture 3 (slides)\n- Chat: notes\n- Scratch p. 2");
	});

	it("drops duplicate {fileId,page} pairs and repeated chats", () => {
		const out = buildContextHeader([
			entry("pdf", "Paper", { fileId: "f1", page: 3 }),
			entry("pdf", "Paper copy", { fileId: "f1", page: 3 }),
			entry("chat", "notes"),
			entry("chat", "notes"),
		]);
		assert.equal(out, "- Paper p. 3\n- Chat: notes");
	});

	it("truncates long titles to 60 characters with an ellipsis", () => {
		const long = "x".repeat(120);
		const line = buildContextHeader([entry("pdf", long, { fileId: "f" })]);
		assert.ok(line.length <= 60, `line length ${line.length} must be <= 60`);
		assert.ok(line.endsWith("…"));
	});

	it("caps at 12 lines and 1200 characters", () => {
		const entries = Array.from({ length: 60 }, (_, i) => entry("pdf", `file-${i}`, { fileId: `f${i}` }));
		const out = buildContextHeader(entries);
		assert.ok(out.split("\n").length <= 12);
		assert.ok(out.length <= 1200, `header length ${out.length} must be <= 1200`);
	});

	it("drops everything past the character budget", () => {
		const entries = Array.from({ length: 20 }, (_, i) => entry("pdf", `x`.repeat(80) + i, { fileId: `f${i}` }));
		const out = buildContextHeader(entries);
		assert.ok(out.length <= 1200);
	});

	it("does not mutate its input", () => {
		const entries = [entry("pdf", "Paper", { fileId: "f", page: 2.5 })];
		const before = JSON.stringify(entries);
		buildContextHeader(entries);
		assert.equal(JSON.stringify(entries), before);
	});
});

describe("sanitizeViewContext", () => {
	it("rejects non-strings and blank strings", () => {
		assert.equal(sanitizeViewContext(undefined), undefined);
		assert.equal(sanitizeViewContext(null), undefined);
		assert.equal(sanitizeViewContext(42), undefined);
		assert.equal(sanitizeViewContext({ text: "x" }), undefined);
		assert.equal(sanitizeViewContext("   \n\t  "), undefined);
	});

	it("replaces newlines with spaces and strips other control characters", () => {
		assert.equal(sanitizeViewContext("a\nb\rc\td\u0000e"), "a b c d e");
	});

	it("caps length at 1500 characters", () => {
		assert.equal(sanitizeViewContext("x".repeat(2000))!.length, 1500);
	});

	it("keeps ordinary text verbatim apart from whitespace normalization", () => {
		assert.equal(sanitizeViewContext("- vm-smalltables p. 5"), "- vm-smalltables p. 5");
	});
});
