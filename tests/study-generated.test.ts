/** 02-T131 — pure helpers for generated study items (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	generatedFileName, generatedTileRef, resolveScope, MAX_CARDS_PER_CALL, MAX_QUESTIONS_PER_CALL,
} from "../src/core/study/generated.ts";
import { addMaterial, createSubject, emptyLibrary, type Library, type Material } from "../src/core/study/model.ts";

const NOW = Date.parse("2026-11-27T10:00:00Z");

function shelf(): { lib: Library; subjectId: string; otherSubjectId: string; topicId: string; otherTopicId: string; visible: Material[] } {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Algebra"); lib = a.library;
	const b = createSubject(lib, "Biology"); lib = b.library;
	lib = { ...lib, topics: [
		{ id: "t1", subjectId: a.subject.id, name: "Groups", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00Z", context: "" },
		{ id: "t2", subjectId: b.subject.id, name: "Cells", parentId: null, order: 0, createdAt: "2026-01-01T00:00:00Z", context: "" },
	] };
	const added = addMaterial(lib, { sha256: "a".repeat(64), fileName: "lecture.pdf", pageCount: 12, bytes: 10, scope: { subjectId: a.subject.id, topicId: "t1" } });
	lib = added.library;
	return { lib, subjectId: a.subject.id, otherSubjectId: b.subject.id, topicId: "t1", otherTopicId: "t2", visible: [added.material] };
}

describe("generatedFileName", () => {
	it("uses the kind prefix and the right extension", () => {
		assert.equal(generatedFileName("diagram", "Photosynthesis", NOW), "Diagram - Photosynthesis.svg");
		assert.equal(generatedFileName("flashcards", "Photosynthesis", NOW), "Flashcards - Photosynthesis.md");
		assert.equal(generatedFileName("questions", "Photosynthesis", NOW), "Questions - Photosynthesis.md");
	});

	it("collapses whitespace, trims and strips path separators", () => {
		assert.equal(generatedFileName("diagram", "  Cell\\respiration / pathways  ", NOW), "Diagram - Cellrespiration pathways.svg");
	});

	it("caps the whole name at 116 characters and is deterministic for the same topic+now", () => {
		const long = "x".repeat(500);
		const name = generatedFileName("flashcards", long, NOW);
		assert.ok(name.length <= 116, `name was ${name.length} chars`);
		assert.equal(name, generatedFileName("flashcards", long, NOW));
		assert.equal(generatedFileName("flashcards", "Groups", NOW), generatedFileName("flashcards", "Groups", NOW + 1));
	});

	it("falls back to a deterministic timestamp slug for a blank topic", () => {
		assert.equal(generatedFileName("diagram", " /\\ ", NOW), `Diagram - ${NOW.toString(36)}.svg`);
	});
});

describe("generatedTileRef", () => {
	it("maps a saved material to the tile fields minus the unique tile id", () => {
		const fields = generatedTileRef({ id: "mat_1", subjectId: "s1", fileName: "Diagram - X.svg", kind: "generated" });
		assert.deepEqual(fields, { kind: "generated", subjectId: "s1", fileId: "mat_1", title: "Diagram - X.svg" });
		assert.equal("id" in fields, false, "the pure helper never mints a tile id");
	});

	it("accepts an id seam for a complete TileRef", () => {
		assert.deepEqual(generatedTileRef({ id: "m2", subjectId: "s2", fileName: "lecture.pdf", kind: "pdf" }, "tile_1"), {
			id: "tile_1", kind: "pdf", subjectId: "s2", fileId: "m2", title: "lecture.pdf",
		});
	});
});

describe("resolveScope", () => {
	it("accepts a subject-wide scope and the chat's own topic", () => {
		const { subjectId, topicId, visible } = shelf();
		assert.deepEqual(resolveScope({ scope: { subjectId } }, visible), { ok: true, value: { subjectId } });
		assert.deepEqual(resolveScope({ scope: { subjectId, topicId } }, visible), { ok: true, value: { subjectId, topicId } });
	});

	it("rejects a topic from another subject and a foreign subject", () => {
		const { subjectId, otherSubjectId, otherTopicId, visible } = shelf();
		const badTopic = resolveScope({ scope: { subjectId, topicId: otherTopicId } }, visible);
		assert.equal(badTopic.ok, false);
		assert.match(badTopic.ok ? "" : badTopic.error, /not visible|another subject/i);
		const badSubject = resolveScope({ scope: { subjectId: otherSubjectId } }, visible);
		assert.equal(badSubject.ok, false);
		assert.match(badSubject.ok ? "" : badSubject.error, /not this chat's subject/i);
	});

	it("accepts a subject scope on an empty shelf but rejects a missing subject id", () => {
		assert.deepEqual(resolveScope({ scope: { subjectId: "s1" } }, []), { ok: true, value: { subjectId: "s1" } });
		assert.equal(resolveScope({ scope: { subjectId: "" } }, []).ok, false);
	});
});

describe("generation caps", () => {
	it("caps are the documented 24 cards and 12 questions", () => {
		assert.equal(MAX_CARDS_PER_CALL, 24);
		assert.equal(MAX_QUESTIONS_PER_CALL, 12);
	});
});
