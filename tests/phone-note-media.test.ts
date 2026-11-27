/**
 * T133 — pure phone-note media tokens. Prose is preserved byte-for-byte; only
 * whole media links whose sha belongs to this subject become media segments.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	noteMediaUrl, resolveNoteMediaUrl, splitNoteMedia,
	type NoteMediaLookup, type NoteMediaValue,
} from "../src/core/phone/note-markdown.ts";

const IMG = "a".repeat(64);
const AUD = "b".repeat(64);

const mediaOf: NoteMediaLookup = (sha) => {
	if (sha === IMG) return { name: "photo.png", mime: "image/png", type: "image" };
	if (sha === AUD) return { name: "voice.m4a", mime: "audio/mp4", type: "audio", durationSec: 42 };
	return undefined;
};

describe("splitNoteMedia", () => {
	it("keeps prose byte-for-byte around tokens", () => {
		const proseBefore = "# Heading\n\nSome # prose with `code` and | pipes |\n\n";
		const proseAfter = "\n\n- [ ] task\n- [x] done\nTail.";
		const text = `${proseBefore}![pic](phone://${IMG})\n\n[v](phone://${AUD})${proseAfter}`;
		const segments = splitNoteMedia(text, mediaOf);
		assert.deepEqual(segments.map((s) => s.kind), ["markdown", "image", "markdown", "audio", "markdown"]);
		assert.equal(segments[0]?.kind === "markdown" ? segments[0].text : "", proseBefore);
		assert.deepEqual(segments[1], { kind: "image", sha: IMG, alt: "pic" });
		assert.equal(segments[2]?.kind === "markdown" ? segments[2].text : "", "\n\n");
		assert.deepEqual(segments[3], { kind: "audio", sha: AUD, name: "v" });
		assert.equal(segments[4]?.kind === "markdown" ? segments[4].text : "", proseAfter);
		// Re-joining the prose in order leaves the original note unchanged.
		const rebuilt = segments.map((s) => {
			if (s.kind === "markdown") return s.text;
			if (s.kind === "image") return `![${s.alt}](phone://${s.sha})`;
			return `[${s.name}](phone://${s.sha})`;
		}).join("");
		assert.equal(rebuilt, text);
	});

	it("handles inline image and audio links on one line", () => {
		const segments = splitNoteMedia(`before ![x](phone://${IMG}) middle [v](phone://${AUD}) after`, mediaOf);
		assert.deepEqual(segments, [
			{ kind: "markdown", text: "before " },
			{ kind: "image", sha: IMG, alt: "x" },
			{ kind: "markdown", text: " middle " },
			{ kind: "audio", sha: AUD, name: "v" },
			{ kind: "markdown", text: " after" },
		]);
	});

	it("resolves legacy /api/phone/file/<sha> links to the served URL", () => {
		const segments = splitNoteMedia(`![legacy](/api/phone/file/${IMG})`, mediaOf);
		assert.deepEqual(segments, [{ kind: "image", sha: IMG, alt: "legacy" }]);
		assert.equal(noteMediaUrl(IMG, "sub_1"), `/api/study/subjects/sub_1/files/${IMG}`);
	});

	it("leaves a bare link with an unknown sha as plain Markdown", () => {
		const unknown = "c".repeat(64);
		const text = `see [download](phone://${unknown}) here`;
		assert.deepEqual(splitNoteMedia(text, mediaOf), [{ kind: "markdown", text }]);
	});

	it("accepts a plain mime/name lookup value", () => {
		const lookup: NoteMediaLookup = (sha) => sha === IMG ? "photo.png" as NoteMediaValue : undefined;
		assert.deepEqual(splitNoteMedia(`![p](phone://${IMG})`, lookup), [{ kind: "image", sha: IMG, alt: "p" }]);
	});

	it("has no media tokens when there are no attachments", () => {
		const text = "# Just prose\n\nNo media here.";
		assert.deepEqual(splitNoteMedia(text, () => undefined), [{ kind: "markdown", text }]);
	});
});

describe("resolveNoteMediaUrl", () => {
	it("maps accepted token shapes to the subject-scoped served URL", () => {
		const expected = noteMediaUrl(IMG, "sub_1");
		assert.equal(resolveNoteMediaUrl(`phone://${IMG}`, "sub_1"), expected);
		assert.equal(resolveNoteMediaUrl(`/api/phone/file/${IMG}`, "sub_1"), expected);
		assert.equal(resolveNoteMediaUrl(`/api/study/subjects/sub_1/files/${IMG}`, "sub_1"), expected);
	});

	it("rejects traversal, absolute URLs and non-hex shas", () => {
		assert.equal(resolveNoteMediaUrl(`phone://../${IMG}`, "sub_1"), null);
		assert.equal(resolveNoteMediaUrl(`/api/phone/file/../${IMG}`, "sub_1"), null);
		assert.equal(resolveNoteMediaUrl(`https://evil.test/api/phone/file/${IMG}`, "sub_1"), null);
		assert.equal(resolveNoteMediaUrl(`phone://${IMG}/extra`, "sub_1"), null);
		assert.equal(resolveNoteMediaUrl("phone://nope", "sub_1"), null);
		assert.equal(resolveNoteMediaUrl(`phone://${IMG}?x=1`, "sub_1"), null);
	});
});
