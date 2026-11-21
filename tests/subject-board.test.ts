/**
 * T07: the subject Board's pure stats — mastery and its 7-day delta, the 14-day review trend, due counts,
 * last-studied attribution and sort order. node:test + assert/strict, fixed clock, no IO.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSubjectBoard } from "../src/core/study/board.ts";
import type { Card, Review } from "../src/core/study/cards.ts";
import { createSchedule, isDue, rate, type Rating } from "../src/core/study/fsrs.ts";
import { createSubject, createTopic, emptyLibrary, type Library, type Topic } from "../src/core/study/model.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number): number => NOW.getTime() - daysAgo * DAY;
const iso = (daysAgo: number): string => new Date(at(daysAgo)).toISOString();

const base = (id: string, group: string): Card => ({
	id, q: `q-${id}`, a: `a-${id}`, group, createdBy: "agent",
	createdAt: at(30), updatedAt: at(20),
	schedule: createSchedule(at(30)), reviews: [],
});

/** Replay ratings oldest-first and keep the resulting schedule + review log on the card. */
function reviewed(card: Card, ratings: ReadonlyArray<readonly [number, number]>): Card {
	let schedule = createSchedule(card.createdAt);
	const reviews: Review[] = [];
	for (const [daysAgo, rating] of ratings) {
		schedule = rate(schedule, rating, at(daysAgo));
		reviews.push({ at: at(daysAgo), rating: rating as Rating });
	}
	return { ...card, schedule, reviews };
}

/** A library with one subject and the given topics (in order). */
function libraryWith(names: readonly string[]) {
	let library: Library = emptyLibrary();
	const created = createSubject(library, "Algorithms");
	library = created.library;
	const topics: Topic[] = [];
	for (const name of names) {
		const t = createTopic(library, created.subject.id, name);
		library = t.library;
		topics.push(t.topic);
	}
	return { library, subjectId: created.subject.id, topics };
}

const board = (subjectId: string, library: Library, cards: readonly Card[], chats: Parameters<typeof buildSubjectBoard>[0]["chats"] = []) =>
	buildSubjectBoard({ subjectId, library, cards, chats, now: NOW });

describe("mastery", () => {
	it("rounds the share of cards with stability >= 7 days; null when the topic has no cards", () => {
		const { library, subjectId } = libraryWith(["Graphs", "Empty"]);
		const tiles = board(subjectId, library, [
			reviewed(base("a", "Graphs"), [[20, 4]]), // stability 8.3
			reviewed(base("b", "Graphs"), [[20, 4]]),
			reviewed(base("c", "Graphs"), [[20, 1]]), // stability 0.2
		]);
		assert.equal(tiles.find((t) => t.name === "Graphs")!.mastery, 67);
		assert.equal(tiles.find((t) => t.name === "Empty")!.mastery, null);
	});

	it("treats a non-finite stability as not mastered", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const bad = { ...base("a", "Graphs"), schedule: { ...createSchedule(at(30)), stability: Number.NaN } };
		assert.equal(board(subjectId, library, [bad])[0]!.mastery, 0);
	});
});

describe("due", () => {
	it("matches isDue for a past-due review card and a future-due one", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const past = reviewed(base("past", "Graphs"), [[20, 4]]);
		const future = reviewed(base("future", "Graphs"), [[0, 4]]);
		assert.equal(isDue(past.schedule, NOW.getTime()), true);
		assert.equal(isDue(future.schedule, NOW.getTime()), false);
		assert.equal(board(subjectId, library, [past, future])[0]!.due, 1);
	});
});

describe("14-day review trend", () => {
	it("buckets reviews into the right daily slots; older and future reviews do not count", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const card = reviewed(base("a", "Graphs"), [[14, 3], [13, 3], [1, 3], [0, 3], [-1, 3]]);
		const tile = board(subjectId, library, [card])[0]!;
		assert.equal(tile.reviews14d.length, 14);
		assert.equal(tile.reviews14d[0], 1, "13 days ago → oldest slot");
		assert.equal(tile.reviews14d[12], 1, "yesterday");
		assert.equal(tile.reviews14d[13], 1, "today");
		assert.equal(tile.reviewsTotal, 3);
		assert.equal(tile.reviews14d.reduce((a, b) => a + b, 0), 3);
	});

	it("is 14 zeros with no reviews", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const tile = board(subjectId, library, [base("a", "Graphs")])[0]!;
		assert.deepEqual(tile.reviews14d, new Array<number>(14).fill(0));
		assert.equal(tile.reviewsTotal, 0);
	});
});

describe("mastery delta", () => {
	it("is positive when a card crossed stability 7 inside the last 7 days", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const card = reviewed(base("a", "Graphs"), [[20, 1], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4]]);
		assert.ok(card.schedule.stability >= 7, "current stability is mastered");
		const tile = board(subjectId, library, [card])[0]!;
		assert.equal(tile.mastery, 100);
		assert.equal(tile.masteryDelta, 100, "a week ago only the rating-1 review had happened");
	});

	it("is zero with no reviews", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const tile = board(subjectId, library, [base("a", "Graphs")])[0]!;
		assert.equal(tile.mastery, 0);
		assert.equal(tile.masteryDelta, 0);
	});
});

describe("last studied", () => {
	it("takes the max of chat updatedAt and review time; ignores other subjects and topics", () => {
		const { library, subjectId, topics } = libraryWith(["Graphs", "Trees"]);
		const otherSubject = createSubject(library, "Biology");
		const otherTopic = createTopic(otherSubject.library, otherSubject.subject.id, "Graphs");
		const placement = (sid: string, topicIds: string[]) => ({ subjectId: sid, topicIds, startMode: "scratch" as const });
		const chats = [
			{ updatedAt: iso(1), placement: placement(subjectId, [topics[0]!.id]) }, // this topic
			{ updatedAt: iso(0.5), placement: placement(subjectId, [topics[1]!.id]) }, // other topic
			{ updatedAt: iso(0.25), placement: placement(otherSubject.subject.id, [otherTopic.topic.id]) }, // other subject
			{ updatedAt: iso(0.1), placement: placement(subjectId, ["stale-id"]) }, // deleted topic id
			{ updatedAt: iso(0.05) }, // subject-wide chat
		];
		const tile = board(subjectId, library, [reviewed(base("a", "Graphs"), [[20, 4]])], chats)[0]!;
		assert.equal(tile.lastStudied, iso(1));
	});

	it("prefers a newer review over an older chat, and is null when there is nothing", () => {
		const { library, subjectId, topics } = libraryWith(["Graphs"]);
		const chats = [{ updatedAt: iso(2), placement: { subjectId, topicIds: [topics[0]!.id], startMode: "scratch" as const } }];
		const card = reviewed(base("a", "Graphs"), [[0.25, 4]]);
		assert.equal(board(subjectId, library, [card], chats)[0]!.lastStudied, iso(0.25));
		assert.equal(board(subjectId, library, [base("a", "Graphs")], [])[0]!.lastStudied, null);
	});
});

describe("sorting and scoping", () => {
	it("sorts by due desc, then mastery asc (empty topics last), then name", () => {
		const { library, subjectId } = libraryWith(["Zebra", "Alpha", "Beta", "Delta", "Gamma"]);
		const cards = [
			reviewed(base("z1", "Zebra"), [[20, 4]]), reviewed(base("z2", "Zebra"), [[20, 1]]), // due 2, mastery 50
			reviewed(base("a1", "Alpha"), [[20, 4]]), reviewed(base("a2", "Alpha"), [[20, 4]]), // due 2, mastery 100
			reviewed(base("b1", "Beta"), [[0, 1]]), // not due, mastery 0
			// Delta and Gamma have no cards.
		];
		const tiles = board(subjectId, library, cards);
		assert.deepEqual(tiles.map((t) => t.name), ["Zebra", "Alpha", "Beta", "Delta", "Gamma"]);
		assert.deepEqual(tiles.map((t) => t.due), [2, 2, 0, 0, 0]);
		assert.deepEqual(tiles.map((t) => t.mastery), [50, 100, 0, null, null]);
	});

	it("excludes General and unknown card groups without inventing tiles", () => {
		const { library, subjectId } = libraryWith(["Graphs"]);
		const tiles = board(subjectId, library, [
			reviewed(base("g", "General"), [[20, 4]]),
			reviewed(base("x", "Renamed topic"), [[20, 4]]),
			reviewed(base("a", "Graphs"), [[0, 4]]),
		]);
		assert.deepEqual(tiles.map((t) => t.name), ["Graphs"]);
		assert.equal(tiles[0]!.mastery, 100);
		assert.equal(tiles[0]!.reviewsTotal, 1, "only the Graphs card's in-window review is counted");
	});
});
