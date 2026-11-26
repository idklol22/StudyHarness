/**
 * T62: study widgets derived from injected cards, deadlines and page memories.
 * Every rule is pure; missing inputs yield null, never a fabricated zero/title.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSubjectBoard } from "../src/core/study/board.ts";
import type { Card } from "../src/core/study/cards.ts";
import { createSchedule, type Schedule } from "../src/core/study/fsrs.ts";
import { createSubject, createTopic, emptyLibrary, type Deadline, type Library } from "../src/core/study/model.ts";
import { buildWidgets, cardsDue, continueReading, leastRead, leastReadSubjects, nextExam, readiness, reviewHrefFor } from "../src/core/today/metrics.ts";

const NOW = new Date(2026, 10, 26, 12, 0, 0);
const DAY = 86_400_000;

const card = (id: string, group: string, over: Partial<Schedule> = {}): Card => ({
	id, q: `q-${id}`, a: `a-${id}`, group, createdBy: "learner",
	createdAt: NOW.getTime() - 30 * DAY, updatedAt: NOW.getTime() - 20 * DAY,
	schedule: { ...createSchedule(NOW.getTime() - 30 * DAY), ...over }, reviews: [],
});

const libraryWithTopics = (): { library: Library; subjectId: string } => {
	const created = createSubject(emptyLibrary(), "Math");
	const algebra = createTopic(created.library, created.subject.id, "Algebra");
	const geometry = createTopic(algebra.library, created.subject.id, "Geometry");
	return { library: geometry.library, subjectId: created.subject.id };
};

const exam = (id: string, due: string, over: Partial<Deadline> = {}): Deadline => ({
	id, subjectId: "s1", title: id, due, kind: "exam", ...over,
});

describe("readiness and cards due", () => {
	it("averages non-null topic masteries; null without cards", () => {
		const { library, subjectId } = libraryWithTopics();
		const cards = [
			card("a", "Algebra", { stability: 10 }),
			card("b", "Geometry", { stability: 1 }),
		];
		assert.equal(readiness(library, { [subjectId]: cards }, {}, NOW), 50);
		assert.equal(readiness(library, {}, {}, NOW), null);
		assert.equal(readiness(emptyLibrary(), {}, {}, NOW), null);
		// The underlying board still reports the individual topic masteries.
		assert.deepEqual(buildSubjectBoard({ subjectId, library, cards, chats: [], now: NOW }).map((t) => t.mastery).sort(), [0, 100]);
	});

	it("counts FSRS-due cards and returns null when no subjects were loaded", () => {
		const past = card("past", "General", { due: NOW.getTime() - 1000 });
		const future = card("future", "General", { due: NOW.getTime() + DAY });
		assert.equal(cardsDue({ s1: [past, future] }, NOW), 1);
		assert.equal(cardsDue({}, NOW), null);
		assert.equal(cardsDue({ s1: [] }, NOW), null, "a subject with no cards is still missing data");
		assert.equal(cardsDue({ s1: [future] }, NOW), 0, "cards that exist but are not due are a real zero");
	});

	it("links the subject with the most due cards, and omits the link when there are no cards", () => {
		const past = card("past", "General", { due: NOW.getTime() - 1000 });
		const future = card("future", "General", { due: NOW.getTime() + DAY });
		assert.equal(reviewHrefFor({ s1: [future], s2: [past, { ...past, id: "past2" }] }, NOW), "/subjects/s2#flashcards");
		assert.equal(reviewHrefFor({}, NOW), undefined);
	});
});

describe("nextExam", () => {
	it("picks the earliest not-done exam on or after today", () => {
		const due = (day: number) => new Date(2026, 10, 26 + day, 9, 0).toISOString();
		const result = nextExam([
			exam("late", due(9)),
			exam("done", due(1), { done: true }),
			exam("past", due(-1)),
			exam("assignment", due(1), { kind: "assignment" } as Partial<Deadline>),
			exam("soon", due(2)),
			exam("today", due(0)),
		], NOW);
		assert.deepEqual(result, { title: "today", date: "2026-11-26", days: 0 });
		assert.equal(nextExam([], NOW), null);
	});

	it("keeps a date-only due from being dropped west of UTC", () => {
		const previous = process.env.TZ;
		process.env.TZ = "America/New_York";
		try {
			// 12:00 local on 2026-11-26 in UTC-5; a raw date-only due parses as
			// UTC midnight and used to read as the previous local day (days = -1).
			const now = new Date("2026-11-26T17:00:00.000Z");
			assert.deepEqual(nextExam([exam("date-only", "2026-11-26")], now), {
				title: "date-only", date: "2026-11-26", days: 0,
			});
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
});

describe("continue reading", () => {
	const sha1 = "a".repeat(64);
	const sha2 = "b".repeat(64);
	const lib: Library = {
		version: 1,
		subjects: [{ id: "s1", name: "Physics", createdAt: "", context: "" }],
		topics: [],
		materials: [
			{ id: "m1", sha256: sha1, fileName: "One.pdf", pageCount: 10, bytes: 1, scope: { subjectId: "s1" }, addedAt: "" },
			{ id: "m2", sha256: sha2, fileName: "Two.pdf", pageCount: 20, bytes: 1, scope: { subjectId: "s1" }, addedAt: "" },
		],
	};

	it("skips the newest finished file and keeps the page below pages", () => {
		const memories = { [sha1]: { read: [1, 2, 30] }, [sha2]: { read: [4] } };
		const first = continueReading(lib, memories, { [sha1]: 100, [sha2]: 200 });
		assert.deepEqual(first, {
			fileId: "m2", name: "Two.pdf", page: 4, pages: 20, subjectId: "s1",
		});
		// The 10-page file is finished (read page 30), even with the newest mtime.
		const second = continueReading(lib, memories, { [sha1]: 300, [sha2]: 200 });
		assert.deepEqual(second, {
			fileId: "m2", name: "Two.pdf", page: 4, pages: 20, subjectId: "s1",
		});
		for (const result of [first, second]) {
			assert.ok(result && result.page < result.pages, `expected an unfinished page, got ${JSON.stringify(result)}`);
		}
	});

	it("falls back to page 1 when no memory has read pages, and is null for an empty library", () => {
		assert.deepEqual(continueReading(lib, { [sha1]: { read: [] } }, { [sha1]: 5 }), {
			fileId: "m2", name: "Two.pdf", page: 1, pages: 20, subjectId: "s1",
		});
		assert.equal(continueReading(emptyLibrary(), {}, {}), null);
	});
});

describe("least read", () => {
	const material = (id: string, sha: string, subjectId: string, pageCount: number) => ({
		id, sha256: sha, fileName: `${id}.pdf`, pageCount, bytes: 1, scope: { subjectId }, addedAt: "",
	});
	const sha1 = "c".repeat(64);
	const sha2 = "d".repeat(64);
	const sha3 = "e".repeat(64);

	it("dedupes shared files by subject then id and picks the lowest read share", () => {
		const lib: Library = {
			version: 1,
			subjects: [
				{ id: "s1", name: "Zoology", createdAt: "", context: "" },
				{ id: "s2", name: "Algebra", createdAt: "", context: "" },
			],
			topics: [],
			materials: [
				material("m1", sha1, "s1", 100),
				material("m2", sha2, "s2", 10),
				material("m3", sha3, "s2", 20),
				material("m4", sha1, "s2", 100), // same file, kept under s1
			],
		};
		const memories = { [sha1]: { read: [] }, [sha2]: { read: Array.from({ length: 5 }, (_, i) => i + 1) }, [sha3]: { read: [] } };
		assert.deepEqual(leastRead(lib, memories), { subject: "Zoology", read: 0, total: 100 });
		assert.deepEqual(leastRead({ ...lib, subjects: lib.subjects.map((s) => ({ ...s, name: s.id === "s2" ? "Algebra" : s.name })) }, memories),
			{ subject: "Zoology", read: 0, total: 100 });
		assert.equal(leastRead(emptyLibrary(), {}), null);
	});

	it("breaks a tie by subject name", () => {
		const lib: Library = {
			version: 1,
			subjects: [
				{ id: "s1", name: "Zoology", createdAt: "", context: "" },
				{ id: "s2", name: "Algebra", createdAt: "", context: "" },
			],
			topics: [],
			materials: [material("m1", sha1, "s1", 10), material("m2", sha2, "s2", 10)],
		};
		assert.deepEqual(leastRead(lib, {}), { subject: "Algebra", read: 0, total: 10 });
	});

	it("counts one hash in two topics of the same subject once, owned by the first material", () => {
		const lib: Library = {
			version: 1,
			subjects: [{ id: "s1", name: "Math", createdAt: "", context: "" }],
			topics: [],
			materials: [
				{ ...material("m2", sha1, "s1", 20), scope: { subjectId: "s1", topicId: "t2" } },
				{ ...material("m1", sha1, "s1", 8), scope: { subjectId: "s1", topicId: "t1" } },
			],
		};
		assert.deepEqual(leastReadSubjects(lib, { [sha1]: { read: [1, 2, 3, 4] } }), [
			{ subjectId: "s1", subject: "Math", read: 4, total: 8 },
		]);
	});
});

describe("buildWidgets", () => {
	it("reports null values (not zeros) when the study library is missing", () => {
		assert.deepEqual(buildWidgets({
			library: emptyLibrary(), cards: {}, chats: {}, deadlines: [], memories: {}, mtimes: {}, now: NOW,
		}), { readiness: null, cardsDue: null, nextExam: null, continue: null, leastRead: null });
	});

	it("reports cardsDue: null for a subject that has no cards", () => {
		const created = createSubject(emptyLibrary(), "Math");
		const widgets = buildWidgets({
			library: created.library, cards: { [created.subject.id]: [] }, chats: {},
			deadlines: [], memories: {}, mtimes: {}, now: NOW,
		});
		assert.equal(widgets.cardsDue, null);
		assert.equal(widgets.nextExam, null);
		assert.equal(widgets.reviewHref, undefined);
	});
});
