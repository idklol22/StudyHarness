/**
 * 02-T131 — argument validation for the five new study tools, plus the
 * reserved-name contract (node:test via tsx).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Type } from "typebox";
import { studyTools, type StudyToolPorts } from "../src/agent/tools/study.ts";
import { STUDY_TOOL_NAMES } from "../src/core/study/doctrine.ts";
import { emptyCards } from "../src/core/study/cards.ts";
import { addMaterial, createSubject, createTopic, emptyLibrary, placementWriteScope } from "../src/core/study/model.ts";
import {
	MAX_CARDS_PER_CALL,
	MAX_QUESTIONS_PER_CALL,
	validateCards,
	validateOpenFile,
	validatePageSnapshot,
	validateQuestions,
} from "../src/core/study/generated.ts";

const NEW_NAMES = ["open_file", "page_snapshot", "make_diagram", "make_flashcards", "make_questions"] as const;

function fixture() {
	let lib = emptyLibrary();
	const created = createSubject(lib, "Maths"); lib = created.library;
	const topic = createTopic(lib, created.subject.id, "Algebra"); lib = topic.library;
	const added = addMaterial(lib, { sha256: "a".repeat(64), fileName: "lecture.pdf", pageCount: 10, bytes: 5, scope: { subjectId: created.subject.id } });
	lib = added.library;
	const text = addMaterial(lib, { sha256: "b".repeat(64), fileName: "notes.md", pageCount: 3, bytes: 5, scope: { subjectId: created.subject.id, topicId: topic.topic.id }, kind: "text" });
	lib = text.library;
	return { lib, subjectId: created.subject.id, topicId: topic.topic.id, pdf: added.material, text: text.material, visible: [added.material, text.material] };
}

describe("validateOpenFile", () => {
	it("accepts a known file by id or name, with an optional in-range page", () => {
		const f = fixture();
		const byId = validateOpenFile({ fileId: f.pdf.id, page: 3 }, f.visible);
		assert.equal(byId.ok, true);
		if (byId.ok) assert.deepEqual(byId.value, { material: f.pdf, page: 3 });
		const byName = validateOpenFile({ fileId: "lecture.pdf" }, f.visible);
		assert.equal(byName.ok, true);
		if (byName.ok) assert.equal(byName.value.page, undefined);
	});

	it("rejects an unknown file and an out-of-range page", () => {
		const f = fixture();
		const unknown = validateOpenFile({ fileId: "missing.pdf" }, f.visible);
		assert.equal(unknown.ok, false);
		if (!unknown.ok) assert.match(unknown.error, /Unknown file/);
		const noFiles = validateOpenFile({ fileId: "anything" }, []);
		assert.equal(noFiles.ok, false);
		if (!noFiles.ok) assert.equal(noFiles.error, "No files in this subject yet.");
		const outOfRange = validateOpenFile({ fileId: f.pdf.id, page: 11 }, f.visible);
		assert.equal(outOfRange.ok, false);
		if (!outOfRange.ok) assert.match(outOfRange.error, /10 pages/);
	});
});

describe("validatePageSnapshot", () => {
	it("accepts a PDF page and an optional rect", () => {
		const f = fixture();
		const checked = validatePageSnapshot({ fileId: f.pdf.id, page: 2, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }, f.visible);
		assert.equal(checked.ok, true);
		if (checked.ok) assert.deepEqual(checked.value.rect, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
	});

	it("rejects a rect outside [0,1] and a non-integer page", () => {
		const f = fixture();
		const badRect = validatePageSnapshot({ fileId: f.pdf.id, page: 2, rect: { x: 1.2, y: 0, w: 0.3, h: 0.4 } }, f.visible);
		assert.equal(badRect.ok, false);
		if (!badRect.ok) assert.match(badRect.error, /x.*between 0 and 1/);
		const badPage = validatePageSnapshot({ fileId: f.pdf.id, page: 2.5 }, f.visible);
		assert.equal(badPage.ok, false);
		if (!badPage.ok) assert.match(badPage.error, /whole page/);
		const textFile = validatePageSnapshot({ fileId: f.text.id, page: 1 }, f.visible);
		assert.equal(textFile.ok, false);
		if (!textFile.ok) assert.match(textFile.error, /Text files have no pages/);
	});
});

describe("validateCards", () => {
	const scope = { subjectId: "s1" };
	it("accepts a small set and trims whitespace", () => {
		const checked = validateCards({ scope, cards: [{ q: "  Q?  ", a: " A ", page: 4 }] });
		assert.equal(checked.ok, true);
		if (checked.ok) assert.deepEqual(checked.value.cards, [{ q: "Q?", a: "A", page: 4 }]);
	});
	it("rejects empty q/a and the 24-card cap", () => {
		const empty = validateCards({ scope, cards: [{ q: "  ", a: "yes" }] });
		assert.equal(empty.ok, false);
		if (!empty.ok) assert.match(empty.error, /non-empty question/);
		const tooMany = validateCards({ scope, cards: Array.from({ length: MAX_CARDS_PER_CALL + 1 }, () => ({ q: "q", a: "a" })) });
		assert.equal(tooMany.ok, false);
		if (!tooMany.ok) assert.match(tooMany.error, /At most 24/);
	});
});

describe("validateQuestions", () => {
	const scope = { subjectId: "s1" };
	it("accepts a valid MCQ", () => {
		const checked = validateQuestions({ scope, questions: [{ q: "Why?", options: ["Because", "Maybe"], answer: "Because" }] });
		assert.equal(checked.ok, true);
	});
	it("rejects empty options, the 12-question cap and an answer not in the options", () => {
		const empty = validateQuestions({ scope, questions: [{ q: "Q", options: [], answer: "A" }] });
		assert.equal(empty.ok, false);
		if (!empty.ok) assert.match(empty.error, /at least two options/);
		const tooMany = validateQuestions({ scope, questions: Array.from({ length: MAX_QUESTIONS_PER_CALL + 1 }, () => ({ q: "q", options: ["a", "b"], answer: "a" })) });
		assert.equal(tooMany.ok, false);
		if (!tooMany.ok) assert.match(tooMany.error, /At most 12/);
		const badAnswer = validateQuestions({ scope, questions: [{ q: "Q", options: ["a", "b"], answer: "c" }] });
		assert.equal(badAnswer.ok, false);
		if (!badAnswer.ok) assert.match(badAnswer.error, /one of its options/);
	});
});

describe("reserved names and plain registry", () => {
	it("reserves all five names and exposes them in a plain study chat", () => {
		for (const name of NEW_NAMES) assert.ok((STUDY_TOOL_NAMES as readonly string[]).includes(name), `${name} must be reserved`);
		const f = fixture();
		const ports: StudyToolPorts = {
			library: () => f.lib,
			placement: () => ({ subjectId: f.subjectId, startMode: "scratch" as const }),
			async lookup() { return ""; },
			async read() { return ""; },
			async pageTextRuns() { return []; },
			async figure() { return { data: "", mimeType: "image/png" as const, width: 1, height: 1, snapshotId: "" }; },
			async pageFigure() { return { data: "", mimeType: "image/png" as const, width: 1, height: 1, snapshotId: "" }; },
			async addMaterial(input) {
				return { id: "saved1", subjectId: input.scope.subjectId, ...(input.scope.topicId ? { topicId: input.scope.topicId } : {}), fileName: input.fileName };
			},
			async visualSpawn() { return { svg: "<svg/>" }; },
			cards: () => [{ key: f.subjectId, group: "General", set: emptyCards() }],
			saveCards() {},
			ownCardKey: () => ({ key: f.subjectId, group: "General" }),
			notes: {
				outline: () => "",
				async add() { return ""; },
				async edit() { return ""; },
			},
		};
		const tools = studyTools(ports, "plain");
		for (const name of NEW_NAMES) assert.ok(tools[name], `${name} must be available in a plain study chat`);
	});
});
