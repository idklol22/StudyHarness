/** Pure view logic behind the T78 subject page: whole-subject reading totals and the two pick-up rows. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickUps, progressTotals, type PickUpChat } from "../src/core/study/subject-view.ts";
import type { MaterialProgress } from "../src/core/study/overview.ts";
import type { Library, Material } from "../src/core/study/model.ts";

const material = (id: string, subjectId: string, pageCount: number, title?: string): Material => ({
	id,
	sha256: id.padEnd(64, "0"),
	fileName: `${id}.pdf`,
	pageCount,
	bytes: 100,
	scope: { subjectId },
	addedAt: "2026-01-01T00:00:00Z",
	...(title ? { meta: { title } } : {}),
});

const library = (materials: Material[]): Library => ({
	version: 1,
	subjects: [
		{ id: "s1", name: "Math", createdAt: "2026-01-01T00:00:00Z", context: "" },
		{ id: "s2", name: "Physics", createdAt: "2026-01-01T00:00:00Z", context: "" },
	],
	topics: [],
	materials,
});

const row = (id: string, pageCount: number, readPages: number, extra: Partial<MaterialProgress> = {}): MaterialProgress => ({
	id, pageCount, readPages, notedPages: 0, ...extra,
});

const chat = (id: string, updatedAt: string, subjectId: string): PickUpChat => ({
	id, title: `Chat ${id}`, updatedAt, placement: { subjectId },
});

describe("progressTotals", () => {
	it("returns zeros for no files and counts material pages with zero read when progress is missing", () => {
		assert.deepEqual(progressTotals([], []), { pages: 0, readPages: 0, readPct: 0 });
		assert.deepEqual(progressTotals([material("a", "s1", 10)], []), { pages: 10, readPages: 0, readPct: 0 });
		assert.deepEqual(progressTotals([material("a", "s1", 10)], [row("other", 10, 5)]), { pages: 10, readPages: 0, readPct: 0 });
	});

	it("sums every file's pages, caps reads at each file's page count, and treats no row as zero", () => {
		const files = [material("a", "s1", 10), material("b", "s1", 20), material("c", "s1", 5)];
		const progress = [row("a", 10, 4), row("b", 20, 25), row("missing", 100, 100)];
		assert.deepEqual(progressTotals(files, progress), { pages: 35, readPages: 24, readPct: 69 });
	});

	it("counts a shared hash once with the largest pages and reads, even with duplicate progress rows", () => {
		const shared = material("a", "s1", 8);
		const topicCopy = { ...material("b", "s1", 8), sha256: shared.sha256 };
		assert.deepEqual(
			progressTotals([shared, topicCopy], [row("a", 8, 2), row("a", 8, 6), row("b", 8, 4)]),
			{ pages: 8, readPages: 4, readPct: 50 },
		);
	});
});

describe("pickUps", () => {
	const now = new Date("2026-01-04T00:00:00Z");
	const files = [
		material("m1", "s1", 20, "Lecture One"),
		material("m2", "s1", 10, "Lecture Two"),
		material("m3", "s1", 10),
		material("m4", "s1", 10),
		material("o1", "s2", 10),
	];

	it("picks the most recently touched unfinished file, with the highest read page", () => {
		const progress = [
			row("m1", 20, 5, { lastReadPage: 5, lastReadAt: 1_000 }),
			row("m2", 10, 3, { lastReadPage: 9, lastReadAt: 2_000 }),
			row("m3", 10, 10, { lastReadPage: 10, lastReadAt: 3_000 }), // fully read
			row("m4", 10, 0, { lastReadPage: 0, lastReadAt: 0 }), // never touched
			row("o1", 10, 2, { lastReadPage: 2, lastReadAt: 9_000 }), // other subject
		];
		assert.deepEqual(pickUps(library(files), [], progress, now, "s1").file, {
			title: "Lecture Two",
			sub: "Stopped on page 9 of 10",
			cta: "Continue",
			href: "/subjects/s1/read/m2?page=9",
		});
	});

	it("breaks file ties by material id", () => {
		const progress = [
			row("m2", 10, 2, { lastReadPage: 2, lastReadAt: 5_000 }),
			row("m1", 20, 2, { lastReadPage: 2, lastReadAt: 5_000 }),
		];
		assert.equal(pickUps(library(files), [], progress, now, "s1").file?.href, "/subjects/s1/read/m1?page=2");
	});

	it("picks the latest chat placed on the subject, including topic chats", () => {
		const chats = [
			chat("c1", "2026-01-02T00:00:00Z", "s1"),
			chat("c2", "2026-01-03T00:00:00Z", "s2"),
			chat("c3", "2026-01-01T00:00:00Z", "s1"),
		];
		assert.deepEqual(pickUps(library(files), chats, [], now, "s1").chat, {
			title: "Chat c1",
			sub: "Chat · 2d ago",
			cta: "Open",
			href: "/chat/c1",
		});
	});

	it("breaks chat ties by id", () => {
		const chats = [
			{ ...chat("b", "2026-01-02T00:00:00Z", "s1") },
			{ ...chat("a", "2026-01-02T00:00:00Z", "s1") },
		];
		assert.equal(pickUps(library(files), chats, [], now, "s1").chat?.href, "/chat/a");
	});

	it("returns no rows when nothing is unfinished and no chat is placed here", () => {
		const progress = [
			row("m1", 20, 20, { lastReadPage: 20, lastReadAt: 1_000 }),
			row("m2", 10, 0, { lastReadPage: 0, lastReadAt: 0 }),
		];
		assert.deepEqual(pickUps(library(files), [chat("c1", "2026-01-02T00:00:00Z", "s2")], progress, now, "s1"), {});
	});
});
