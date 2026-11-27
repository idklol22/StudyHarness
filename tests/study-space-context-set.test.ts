/** 03-T134 — pure context-set derivation and the popover list builder. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	contextListOf,
	contextSetOf,
	type TileRef,
} from "../src/core";

const tile = (over: Partial<TileRef> & { id: string }): TileRef => ({
	kind: "pdf", subjectId: "subject-1", title: over.id, ...over,
});

describe("contextSetOf", () => {
	it("returns an empty summary and empty lists for no tiles", () => {
		assert.deepEqual(contextSetOf([], []), { tiles: [], subjectIds: [], fileIds: [], summary: "No open files" });
	});

	it("counts unique file ids and subject ids in first-seen order", () => {
		const tiles: TileRef[] = [
			tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper" }),
			tile({ id: "b", subjectId: "s2", fileId: "f2", title: "Deck" }),
			tile({ id: "c", subjectId: "s1", fileId: "f1", title: "Paper copy" }),
		];
		const out = contextSetOf(tiles, ["a", "b", "c"]);
		assert.deepEqual(out.subjectIds, ["s1", "s2"]);
		assert.deepEqual(out.fileIds, ["f1", "f2"]);
		assert.equal(out.summary, "2 open files · 2 subjects");
		assert.deepEqual(out.tiles.map((entry) => entry.title), ["Paper", "Deck", "Paper copy"]);
	});

	it("produces the singular summary for one file and one subject", () => {
		const tiles = [tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper" })];
		assert.equal(contextSetOf(tiles, ["a"]).summary, "1 open file · 1 subject");
	});

	it("preserves input order and dedupes repeated ids", () => {
		const tiles: TileRef[] = [
			tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper" }),
			tile({ id: "b", subjectId: "s2", fileId: "f2", title: "Deck" }),
		];
		const out = contextSetOf(tiles, ["b", "a", "b", "missing"]);
		assert.deepEqual(out.tiles.map((entry) => entry.title), ["Deck", "Paper"]);
		assert.deepEqual(out.subjectIds, ["s2", "s1"]);
		assert.deepEqual(out.fileIds, ["f2", "f1"]);
	});

	it("skips malformed tile entries without mutating the inputs", () => {
		const good = tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper" });
		const malformed = [
			good,
			{ ...tile({ id: "bad", title: "Bad" }), state: "oops" as unknown as Record<string, unknown> },
			null as unknown as TileRef,
			"not a tile" as unknown as TileRef,
			tile({ id: "nofile", subjectId: "s2", title: "Note" }),
		];
		const ids = ["a", "bad", "nofile", "missing"];
		const tilesBefore = JSON.stringify(malformed);
		const idsBefore = JSON.stringify(ids);
		const out = contextSetOf(malformed, ids);
		assert.deepEqual(out.subjectIds, ["s1", "s2"]);
		assert.deepEqual(out.fileIds, ["f1"]);
		assert.equal(out.summary, "2 open files · 2 subjects");
		assert.equal(JSON.stringify(malformed), tilesBefore);
		assert.equal(JSON.stringify(ids), idsBefore);
	});

	it("counts a mixed set of two files, a chat and a note as 2 files and 2 subjects", () => {
		const tiles: TileRef[] = [
			tile({ id: "pdf", kind: "pdf", subjectId: "A", fileId: "f1", title: "Paper", state: { page: 3 } }),
			tile({ id: "chat", kind: "chat", subjectId: "B", title: "Chat" }),
			tile({ id: "note", kind: "note", subjectId: "A", title: "Notes" }),
		];
		const out = contextSetOf(tiles, ["pdf", "chat", "note"]);
		assert.equal(out.summary, "2 open files · 2 subjects");
		assert.deepEqual(out.subjectIds, ["A", "B"]);
		assert.deepEqual(out.fileIds, ["f1"]);
	});

	it("counts chat tiles without a fileId as tiles but not as files", () => {
		const tiles: TileRef[] = [
			tile({ id: "chat", kind: "chat", subjectId: "A", title: "Chat" }),
			tile({ id: "chat2", kind: "chat", subjectId: "A", title: "Chat 2" }),
		];
		const out = contextSetOf(tiles, ["chat", "chat2"]);
		assert.equal(out.summary, "0 open files · 1 subject");
		assert.deepEqual(out.subjectIds, ["A"]);
		assert.deepEqual(out.tiles.map((entry) => entry.kind), ["chat", "chat"]);
	});

	it("keeps the subject count when only chats from different subjects are open", () => {
		const tiles: TileRef[] = [
			tile({ id: "chat-a", kind: "chat", subjectId: "A", title: "Chat A" }),
			tile({ id: "chat-b", kind: "chat", subjectId: "B", title: "Chat B" }),
		];
		assert.equal(contextSetOf(tiles, ["chat-a", "chat-b"]).summary, "0 open files · 2 subjects");
	});
});

describe("contextListOf", () => {
	it("builds subject — title (p. N) rows in reading order with page numbers", () => {
		const tiles: TileRef[] = [
			tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper", state: { page: 3.7 } }),
			tile({ id: "b", kind: "slides", subjectId: "s2", fileId: "f2", title: "Deck", state: { page: 5 } }),
			tile({ id: "c", kind: "chat", subjectId: "s1", title: "Chat" }),
		];
		const set = contextSetOf(tiles, ["a", "b", "c"]);
		const rows = contextListOf(set, tiles, { s1: "Physics", s2: "Math" });
		assert.deepEqual(rows, [
			{ subject: "Physics", title: "Paper", page: 3 },
			{ subject: "Math", title: "Deck", page: 5 },
		]);
	});

	it("falls back to subject ids and omits chat rows", () => {
		const tiles: TileRef[] = [
			tile({ id: "a", subjectId: "s1", fileId: "f1", title: "Paper" }),
			tile({ id: "b", kind: "chat", subjectId: "s2", title: "Chat" }),
		];
		const rows = contextListOf(contextSetOf(tiles, ["a", "b"]), tiles);
		assert.deepEqual(rows, [{ subject: "s1", title: "Paper" }]);
	});

	it("returns an empty list for an empty set", () => {
		assert.deepEqual(contextListOf(contextSetOf([], []), []), []);
	});
});
