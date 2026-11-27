/** The pure rules behind the subject Files grid (T79): node:test, no DOM. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cardDate, fileCardState, filterSubjectFiles, ideaSentence, subjectFileCards,
	type SubjectFileCard,
} from "../src/core/study/subject-files.ts";
import { topicsOf, type Idea, type Library, type Material, type Topic } from "../src/core/study/model.ts";
import { noteMediaUrl } from "../src/core/phone/note-markdown.ts";
import { materialTitle, type MaterialProgress } from "../src/core/study/overview.ts";

const idea = (name: string, materialId: string): Idea => ({
	id: `i_${name}`, name, summary: "", files: [{ materialId }], chats: [],
});

const material = (id: string, extra: Partial<Material> = {}): Material => ({
	id, sha256: id.padStart(64, "0"), fileName: `${id}.pdf`, pageCount: 10, bytes: 100,
	scope: { subjectId: "s1" }, addedAt: "2026-01-01T00:00:00Z", ...extra,
});

const progress = (id: string, readPages: number, extra: Partial<MaterialProgress> = {}): MaterialProgress => ({
	id, pageCount: 10, readPages, notedPages: 0, ...extra,
});

const libraryOf = (subjectIdeas: readonly Idea[] = [], topics: readonly Topic[] = [], materials: readonly Material[] = []): Library => ({
	version: 1,
	subjects: [{ id: "s1", name: "Biology", createdAt: "2026-01-01T00:00:00Z", context: "", ideas: [...subjectIdeas] }],
	topics: [...topics],
	materials: [...materials],
});

const topic = (id: string, name: string, ideas: readonly Idea[] = [], order = 0): Topic => ({
	id, subjectId: "s1", name, order, createdAt: "2026-01-01T00:00:00Z", context: "", ideas: [...ideas],
});

const card = (id: string, extra: Partial<SubjectFileCard> = {}): SubjectFileCard => ({
	id, name: id, description: "", state: "Not opened", tone: "warn", ratio: 0,
	pp: "0 / 10 pp", topicName: "", addedAt: "2026-01-01T00:00:00Z", isNote: false, href: "", ...extra,
});

describe("ideaSentence", () => {
	it("names three ideas, keeps acronyms and reports the rest", () => {
		const ideas = [
			idea("DNA replication", "m1"), idea("Mitosis", "m1"), idea("Cell signaling", "m1"),
			idea("Meiosis", "m1"), idea("Translation", "m1"),
		];
		assert.equal(ideaSentence(ideas, "m1"), "DNA replication; mitosis; cell signaling; and 2 more.");
	});

	it("falls back to the topic, then to no summary", () => {
		assert.equal(ideaSentence([], "m1", "Genetics"), "Slides on Genetics.");
		assert.equal(ideaSentence([], "m1"), "No summary yet.");
	});

	it("ignores ideas of other files, empty names and duplicates", () => {
		const ideas = [idea("Cell division", "m2"), idea("", "m1"), idea("Mitosis", "m1"), idea("mitosis", "m1")];
		assert.equal(ideaSentence(ideas, "m1"), "Mitosis.");
	});
});

describe("fileCardState", () => {
	it("reports notes, untouched, partly read and exactly read files", () => {
		assert.deepEqual(fileCardState(material("n1", { kind: "text" })), { label: "Note", tone: "muted" });
		assert.deepEqual(fileCardState(material("m1")), { label: "Not opened", tone: "warn" });
		assert.deepEqual(fileCardState(material("m1"), progress("m1", 3)), { label: "3 of 10", tone: "muted" });
		assert.deepEqual(fileCardState(material("m1"), progress("m1", 10)), { label: "Read", tone: "ok" });
	});
});

describe("materialTitle legacy repair", () => {
	it("restores one lost closing bracket without touching a learner's edit", () => {
		assert.equal(materialTitle(material("m1", { fileName: "13 (1).pdf", meta: { title: "13 (1" } })), "13 (1)");
		assert.equal(materialTitle(material("m1", { fileName: "notes [draft].pdf", meta: { title: "notes [draft" } })), "notes [draft]");
		assert.equal(materialTitle(material("m1", { fileName: "summary {final}.pdf", meta: { title: "summary {final" } })), "summary {final}");
		assert.equal(materialTitle(material("m1", { fileName: "13 (1).pdf", meta: { title: "13 (1)" } })), "13 (1)", "an already-correct title stays");
		assert.equal(materialTitle(material("m1", { fileName: "13 (1).pdf", meta: { title: "Exam notes" } })), "Exam notes", "an unrelated edit stays");
		assert.equal(materialTitle(material("m1", { fileName: "13 (1).pdf" })), "13 (1).pdf", "no meta still falls back to the raw file name");
	});
});

describe("subjectFileCards", () => {
	it("shows one card per sha256, repairing the legacy title of the winning copy", () => {
		const sha = "b".repeat(64);
		const first = material("x", { sha256: sha, fileName: "13 (1).pdf", meta: { title: "13 (1" }, scope: { subjectId: "s1", topicId: "t1" } });
		const second = material("y", { sha256: sha, fileName: "13 (1).pdf", scope: { subjectId: "s1", topicId: "t2" } });
		const lib = libraryOf([], [topic("t1", "Genetics"), topic("t2", "Chemistry")], [first, second]);
		const cards = subjectFileCards(lib, [first, second], [progress("x", 4), progress("y", 9)]);
		assert.equal(cards.length, 1, "two materials sharing a hash produce one card");
		assert.equal(cards[0]?.id, "x", "ties keep the first input material");
		assert.equal(cards[0]?.name, "13 (1)", "the closing bracket is repaired even when the other copy has no meta");
		assert.equal(cards[0]?.topicName, "Genetics", "the winner supplies the topic");
		assert.equal(cards[0]?.pp, "4 / 10 pp", "the winner's own progress row is used, not a merge");
		assert.equal(cards.some((c) => c.id === "y"), false);
	});

	it("lets the largest copy win and deduplicates notes too", () => {
		const sha = "c".repeat(64);
		const small = material("x", { sha256: sha, fileName: "13 (1).pdf", pageCount: 5 });
		const large = material("y", { sha256: sha, fileName: "13 (1).pdf", pageCount: 20, meta: { title: "13 (1" } });
		const cards = subjectFileCards(libraryOf([], [], [small, large]), [small, large], []);
		assert.equal(cards.length, 1);
		assert.equal(cards[0]?.id, "y", "largest page count wins");
		assert.equal(cards[0]?.name, "13 (1)");

		const noteSha = "d".repeat(64);
		const notes = [
			material("n1", { sha256: noteSha, kind: "text", fileName: "note.md", pageCount: 1 }),
			material("n2", { sha256: noteSha, kind: "text", fileName: "note.md", pageCount: 3 }),
		];
		const noteCards = subjectFileCards(libraryOf([], [], notes), notes, []);
		assert.equal(noteCards.length, 1, "de-duplication applies to notes");
		assert.equal(noteCards[0]?.id, "n2");
		assert.equal(noteCards[0]?.state, "Note");
	});

	it("clamps the reader page to the file and falls back to the material's first page", () => {
		const lib = libraryOf(
			[idea("DNA replication", "m1")],
			[topic("t1", "Genetics", [idea("Inheritance", "m1")])],
			[
				material("m1", { scope: { subjectId: "s1", topicId: "t1" }, pages: { from: 4, to: 9 } }),
				material("m2", { scope: { subjectId: "s1", topicId: "t1" } }),
				material("m3", { kind: "text", pageCount: 1, fileName: "note.md" }),
				material("m4", { kind: "text", pageCount: 3, fileName: "notes.md" }),
			],
		);
		const cards = subjectFileCards(lib, lib.materials, [
			progress("m1", 5, { lastReadPage: 99 }),
			progress("m2", 0, { lastReadPage: 0 }),
		]);
		assert.equal(cards[0]?.href, "/subjects/s1/read/m1?page=10");
		assert.equal(cards[0]?.description, "DNA replication; inheritance.");
		assert.equal(cards[0]?.topicName, "Genetics");
		assert.equal(cards[0]?.pp, "5 / 10 pp");
		assert.equal(cards[0]?.ratio, 0.5);
		assert.equal(cards[1]?.href, "/subjects/s1/read/m2?page=1", "lastReadPage 0 opens at page 1");
		assert.equal(cards[2]?.href, "/subjects/s1/read/m3?page=1", "notes with no memory open at page 1");
		assert.equal(cards[2]?.pp, "1 page");
		assert.equal(cards[2]?.ratio, 1);
		assert.equal(cards[2]?.state, "Note");
		assert.equal(cards[3]?.pp, "3 pages");
	});

	it("uses the material's first page when there is no progress row", () => {
		const m = material("m5", { pages: { from: 3, to: 6 } });
		const cards = subjectFileCards(libraryOf([], [], [m]), [m], []);
		assert.equal(cards[0]?.href, "/subjects/s1/read/m5?page=3");
		assert.equal(cards[0]?.description, "No summary yet.");
		assert.equal(cards[0]?.state, "Not opened");
	});

	it("gives phone media a served URL, kind, date and media-shaped metadata", () => {
		const image = material("img", {
			fileName: "photo.png", pageCount: 1, addedAt: "2026-11-27T09:30:00Z",
			phone: { mime: "image/png", messageId: "m1", sentAt: "2026-11-27T09:30:00Z" },
		});
		const audio = material("aud", {
			fileName: "voice.m4a", pageCount: 1, addedAt: "2026-11-26T18:45:00Z",
			phone: { mime: "audio/mp4", messageId: "m2", sentAt: "2026-11-26T18:45:00Z", durationSec: 42 },
		});
		// Add a real stored copy of the image in the store so the URL resolves.
		const lib = libraryOf([], [], [image, audio]);
		const cards = subjectFileCards(lib, [image, audio], []);
		const imageDate = cardDate("2026-11-27T09:30:00Z");
		const audioDate = cardDate("2026-11-26T18:45:00Z");

		const imageCard = cards.find((c) => c.id === "img")!;
		assert.equal(imageCard.mediaKind, "image");
		assert.equal(imageCard.mediaSrc, `/api/study/subjects/s1/files/${image.sha256}`);
		assert.equal(imageCard.dateLabel, imageDate);
		assert.equal(imageCard.durationSec, undefined);
		assert.equal(imageCard.state, "Image");
		assert.equal(imageCard.pp, imageDate);
		assert.equal(imageCard.ratio, 1);

		const audioCard = cards.find((c) => c.id === "aud")!;
		assert.equal(audioCard.mediaKind, "audio");
		assert.equal(audioCard.mediaSrc, noteMediaUrl(audio.sha256, "s1"));
		assert.equal(audioCard.dateLabel, audioDate);
		assert.equal(audioCard.durationSec, 42);
		assert.equal(audioCard.state, "42s");
		assert.equal(audioCard.pp, audioDate);
		assert.equal(audioCard.description, `Phone · ${audioDate}`);
		assert.ok(audioCard.href.startsWith("/subjects/s1/read/"));
	});

	it("falls back to the added date when a phone message has no usable sentAt", () => {
		const addedAt = "2026-01-01T12:00:00Z";
		const audio = material("aud2", {
			fileName: "clip.mp3", pageCount: 1, addedAt,
			phone: { mime: "audio/mpeg", messageId: "m3", sentAt: "not-a-date" },
		});
		const label = cardDate(addedAt);
		const cards = subjectFileCards(libraryOf([], [], [audio]), [audio], []);
		assert.equal(cards[0]?.mediaKind, "audio");
		assert.equal(cards[0]?.dateLabel, label);
		assert.equal(cards[0]?.state, "Audio");
		assert.equal(cards[0]?.pp, label);
		assert.notEqual(cards[0]?.state, "Not opened");
		assert.notEqual(cards[0]?.description, "No summary yet.");
	});

	it("uses cardDate for the local DD Mon date label", () => {
		// No timezone suffix: parsed in local device time, so the expected day is stable.
		assert.equal(cardDate("2026-11-27T12:00:00"), "27 Nov");
		assert.equal(cardDate("bad"), "");
	});
});

describe("filterSubjectFiles", () => {
	it("matches ideas in the description, case-insensitively", () => {
		const cards = [card("a", { description: "Cell signaling; mitosis." }), card("b", { description: "Photo synthesis." })];
		assert.deepEqual(filterSubjectFiles(cards, "SIGNAL", "all", "name").map((c) => c.id), ["a"]);
		assert.deepEqual(filterSubjectFiles(cards, "nothing here", "all", "name"), []);
	});

	it("groups topics first, then Other, then Notes, excluding notes from topic groups", () => {
		const cards = [
			card("a", { topicName: "Genetics", name: "A" }),
			card("n1", { topicName: "Genetics", name: "N1", isNote: true }),
			card("b", { topicName: "Chemistry", name: "B" }),
			card("c", { topicName: "", name: "C" }),
			card("n2", { name: "N2", isNote: true }),
		];
		const groups = filterSubjectFiles(cards, "", "topic", "name");
		assert.deepEqual(groups.map((g) => g.name), ["Genetics", "Chemistry", "Other", "Notes"]);
		assert.deepEqual(groups[0]!.cards.map((c) => c.id), ["a"]);
		assert.deepEqual(groups[3]!.cards.map((c) => c.id), ["n1", "n2"]);
		assert.deepEqual(groups.map((g) => g.cards.length), [1, 1, 1, 2]);
	});

	it("orders topic groups by topicsOf, not by material input order", () => {
		// Genetics is topic 0 and Chemistry topic 1, but the Chemistry file was uploaded first.
		const genetics = topic("tg", "Genetics", [], 0);
		const chemistry = topic("tc", "Chemistry", [], 1);
		const files = [
			material("chem", { scope: { subjectId: "s1", topicId: "tc" }, fileName: "chem.pdf" }),
			material("gen", { scope: { subjectId: "s1", topicId: "tg" }, fileName: "gen.pdf" }),
			material("wide", { fileName: "wide.pdf" }),
			material("note", { kind: "text", fileName: "note.md" }),
		];
		const lib = libraryOf([], [genetics, chemistry], files);
		const cards = subjectFileCards(lib, files, []);
		const topicNames = topicsOf(lib, "s1").map((t) => t.name);
		assert.deepEqual(topicNames, ["Genetics", "Chemistry"]);

		const groups = filterSubjectFiles(cards, "", "topic", "name", topicNames);
		assert.deepEqual(groups.map((g) => g.name), ["Genetics", "Chemistry", "Other", "Notes"]);
		assert.deepEqual(groups[0]!.cards.map((c) => c.id), ["gen"]);
		assert.deepEqual(groups[1]!.cards.map((c) => c.id), ["chem"]);
		assert.deepEqual(groups[2]!.cards.map((c) => c.id), ["wide"]);
		assert.deepEqual(groups[3]!.cards.map((c) => c.id), ["note"]);
	});

	it("sorts unread first by ratio then name", () => {
		const cards = [
			card("a", { ratio: 0.5, name: "Zebra" }), card("b", { ratio: 0, name: "Beta" }),
			card("c", { ratio: 0.2, name: "Alpha" }), card("d", { ratio: 0, name: "Gamma" }),
		];
		assert.deepEqual(filterSubjectFiles(cards, "", "all", "unread").map((c) => c.id), ["b", "d", "c", "a"]);
	});

	it("sorts by numeric name and newest-added, keeping ties stable", () => {
		const cards = [
			card("a", { name: "File 10" }), card("b", { name: "File 2" }),
			card("c", { name: "File 2", addedAt: "2026-04-01T00:00:00Z" }),
		];
		assert.deepEqual(filterSubjectFiles(cards, "", "all", "name").map((c) => c.id), ["b", "c", "a"]);
		assert.deepEqual(filterSubjectFiles(cards, "", "all", "newest").map((c) => c.id), ["c", "b", "a"]);
		const ties = [card("1", { name: "Same" }), card("2", { name: "Same" }), card("3", { name: "Same" })];
		assert.deepEqual(filterSubjectFiles(ties, "", "all", "name").map((c) => c.id), ["1", "2", "3"]);
	});

	it("does not mutate its input", () => {
		const cards = [card("a", { name: "B", ratio: 0.5 }), card("b", { name: "A", ratio: 0 })];
		const before = structuredClone(cards);
		const out = filterSubjectFiles(cards, "", "all", "name");
		assert.deepEqual(cards, before);
		assert.notEqual(out, cards);
		assert.deepEqual(filterSubjectFiles(cards, "", "topic", "unread").map((g) => g.name), ["Other"]);
		assert.deepEqual(cards, before);
	});
});
