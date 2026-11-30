/**
 * Today's study widgets — pure derivations. All IO (cards, chats, deadlines,
 * memory files and their mtimes) has already been loaded by the caller and is
 * injected here; missing inputs produce `null`, never a fabricated value.
 */
import { buildSubjectBoard } from "../study/board.ts";
import type { Card } from "../study/cards.ts";
import { isDue } from "../study/fsrs.ts";
import type { StudyLink } from "../study/links.ts";
import type { ChatPlacement, Deadline, Library, Material } from "../study/model.ts";
import { daysUntil, materialTitle } from "../study/overview.ts";
import { readingTotals, uniqueMaterialsByHash, type FileReading } from "../study/reading-totals.ts";
import { dateKeyOf, parseDateISO } from "./date.ts";
import type { TodayContinue, TodayExam, TodayWidgets } from "./model.ts";

export type CardsBySubject = Readonly<Record<string, readonly Card[]>>;
export type ChatsBySubject = Readonly<Record<string, ReadonlyArray<{ updatedAt: string; placement?: ChatPlacement }>>>;
export type MemoryReads = Readonly<Record<string, { readonly read: readonly number[] }>>;
export type MemoryTimes = Readonly<Record<string, number>>;

const msOf = (now: Date | number | undefined): number => {
	const at = now ?? Date.now();
	return typeof at === "number" ? at : at.getTime();
};

/** Average of the non-null topic masteries of subjects that actually hold cards.
 *  With links, every subject's cards are in scope: a `same` peer in another subject
 *  contributes stats to a topic that holds no cards of its own. */
export function readiness(
	library: Library, cards: CardsBySubject, chats: ChatsBySubject, now?: Date | number, links: StudyLink[] = [],
): number | null {
	const values: number[] = [];
	const allCards = links.length ? Object.values(cards).flatMap((list) => [...list]) : [];
	for (const subject of library.subjects) {
		const mine = cards[subject.id] ?? [];
		if (!mine.length && !links.length) continue;
		const tiles = buildSubjectBoard(
			{ subjectId: subject.id, library, cards: links.length ? allCards : mine, chats: chats[subject.id] ?? [], now },
			links,
		);
		for (const tile of tiles) if (tile.mastery != null) values.push(tile.mastery);
	}
	return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

/** FSRS-due cards over every subject. Null when no card exists at all (not zero). */
export function cardsDue(cards: CardsBySubject, now?: Date | number): number | null {
	const at = msOf(now);
	let count = 0;
	let total = 0;
	for (const list of Object.values(cards)) {
		for (const card of list ?? []) {
			total++;
			try { if (isDue(card.schedule, at)) count++; } catch { /* malformed schedule: not due */ }
		}
	}
	return total ? count : null;
}

/**
 * Earliest not-done exam due on or after today. `days` is measured from the
 * local date key, never from a raw date-only string: `new Date("2026-11-26")`
 * is UTC midnight and reads as the previous day west of UTC.
 */
export function nextExam(deadlines: readonly Deadline[], now?: Date | number): TodayExam | null {
	const candidates = deadlines
		.filter((deadline) => !deadline.done && deadline.kind === "exam")
		.map((deadline) => ({ deadline, date: dateKeyOf(deadline.due) }))
		.filter((entry): entry is { deadline: Deadline; date: string } => entry.date !== null)
		.map((entry) => ({
			...entry,
			days: daysUntil(parseDateISO(entry.date).toISOString(), now),
			at: new Date(entry.deadline.due).getTime(),
		}))
		.filter((entry) => entry.days >= 0)
		.sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at || a.deadline.title.localeCompare(b.deadline.title));
	const first = candidates[0];
	return first ? { title: first.deadline.title, date: first.date, days: first.days } : null;
}

/**
 * The most recently touched unfinished file: a read file is finished once its
 * highest read page reaches the file's page count, so the tile never offers
 * `p. N / N`. A one-page file has no display page below `pages` either, so it is
 * ineligible even when never read. When nothing read is still unfinished, fall
 * back to the least-read subject's oldest-touched unfinished file; never-read
 * files start at page 1.
 */
export function continueReading(library: Library, memories: MemoryReads, mtimes: MemoryTimes): TodayContinue | null {
	type FileState = { raw: number | null; pages: number; page: number; finished: boolean; eligible: boolean };
	const stateOf = (material: Material): FileState => {
		const read = memories[material.sha256]?.read ?? [];
		let raw: number | null = null;
		for (const page of read) if (Number.isFinite(page) && (raw === null || page > raw)) raw = page;
		const pages = Math.max(1, material.pageCount);
		const page = raw === null ? 1 : Math.min(Math.max(raw, 1), pages - 1);
		const finished = raw !== null && raw >= material.pageCount;
		return {
			raw,
			pages,
			page,
			finished,
			// A single-page file can only display `p. 1 / 1`, which is the
			// finished state the tile must never offer.
			eligible: !finished && page < pages,
		};
	};
	const tile = (material: Material, state: FileState): TodayContinue => ({
		fileId: material.id,
		name: materialTitle(material),
		page: state.page,
		pages: state.pages,
		subjectId: material.scope.subjectId,
	});

	let primary: { material: Material; mtime: number; state: FileState } | null = null;
	for (const material of library.materials) {
		const state = stateOf(material);
		if (state.raw === null || !state.eligible) continue;
		const mtime = mtimes[material.sha256] ?? 0;
		if (!primary || mtime > primary.mtime || (mtime === primary.mtime && material.id < primary.material.id)) {
			primary = { material, mtime, state };
		}
	}
	if (primary) return tile(primary.material, primary.state);

	// Shared copies belong to the first subject by the leastRead rules, so the
	// fallback considers exactly the files each least-read subject was built from.
	const owned = new Map<string, Material[]>();
	const ordered = [...library.materials].sort((a, b) =>
		a.scope.subjectId.localeCompare(b.scope.subjectId) || a.id.localeCompare(b.id));
	for (const material of uniqueMaterialsByHash(ordered, "first")) {
		const list = owned.get(material.scope.subjectId) ?? [];
		list.push(material);
		owned.set(material.scope.subjectId, list);
	}
	for (const row of leastReadSubjects(library, memories)) {
		let fallback: { material: Material; mtime: number; state: FileState } | null = null;
		for (const material of owned.get(row.subjectId) ?? []) {
			const state = stateOf(material);
			if (!state.eligible) continue;
			const mtime = mtimes[material.sha256] ?? 0;
			if (!fallback || mtime < fallback.mtime || (mtime === fallback.mtime && material.id < fallback.material.id)) {
				fallback = { material, mtime, state };
			}
		}
		if (fallback) return tile(fallback.material, fallback.state);
	}
	return null;
}

/** Shared file copies count once (first by subject id, then material id); lowest read share first. */
export function leastReadSubjects(
	library: Library, memories: MemoryReads,
): Array<{ subjectId: string; subject: string; read: number; total: number }> {
	const byId = new Map(library.subjects.map((subject) => [subject.id, subject.name]));
	const ordered = [...library.materials]
		.filter((material) => material.kind !== "text")
		.sort((a, b) => a.scope.subjectId.localeCompare(b.scope.subjectId) || a.id.localeCompare(b.id));
	// The first copy in sorted order owns a shared file, across subjects and topics alike.
	const groups = new Map<string, FileReading[]>();
	for (const material of uniqueMaterialsByHash(ordered, "first")) {
		const readings = groups.get(material.scope.subjectId) ?? [];
		readings.push({
			sha256: material.sha256,
			subjectId: material.scope.subjectId,
			materialId: material.id,
			pages: material.pageCount,
			readPages: (memories[material.sha256]?.read ?? []).length,
		});
		groups.set(material.scope.subjectId, readings);
	}
	const rows = [...groups].map(([subjectId, readings]) => {
		const totals = readingTotals(readings, "first");
		return { subjectId, subject: byId.get(subjectId) ?? "", read: totals.readPages, total: totals.pages };
	});
	return rows.sort((a, b) =>
		a.read / Math.max(1, a.total) - b.read / Math.max(1, b.total) || a.subject.localeCompare(b.subject));
}

/** The least-read subject, unchanged: shared files count once, lowest read share wins. */
export function leastRead(library: Library, memories: MemoryReads): { subject: string; read: number; total: number } | null {
	const first = leastReadSubjects(library, memories)[0];
	return first ? { subject: first.subject, read: first.read, total: first.total } : null;
}

/** Subject with the most due cards; omitted entirely when no cards exist. */
export function reviewHrefFor(cards: CardsBySubject, now?: Date | number): string | undefined {
	const at = msOf(now);
	let bestId: string | null = null;
	let bestDue = -1;
	for (const [subjectId, list] of Object.entries(cards)) {
		if (!list.length) continue;
		let due = 0;
		for (const card of list) {
			try { if (isDue(card.schedule, at)) due++; } catch { /* malformed schedule: not due */ }
		}
		if (due > bestDue) { bestDue = due; bestId = subjectId; }
	}
	return bestId ? `/subjects/${bestId}#flashcards` : undefined;
}

export interface WidgetInput {
	library: Library;
	cards: CardsBySubject;
	chats: ChatsBySubject;
	deadlines: readonly Deadline[];
	memories: MemoryReads;
	mtimes: MemoryTimes;
	now?: Date | number;
	/** 02-T163: the same link store the client reads; merged into readiness via `same` groups. */
	links?: StudyLink[];
}

export function buildWidgets(input: WidgetInput): TodayWidgets {
	const { library, cards, chats, deadlines, memories, mtimes, now, links } = input;
	const widgets: TodayWidgets = {
		readiness: readiness(library, cards, chats, now, links),
		cardsDue: cardsDue(cards, now),
		nextExam: nextExam(deadlines, now),
		continue: continueReading(library, memories, mtimes),
		leastRead: leastRead(library, memories),
	};
	const href = reviewHrefFor(cards, now);
	if (href) widgets.reviewHref = href;
	return widgets;
}
