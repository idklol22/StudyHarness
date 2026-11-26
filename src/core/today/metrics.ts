/**
 * Today's study widgets — pure derivations. All IO (cards, chats, deadlines,
 * memory files and their mtimes) has already been loaded by the caller and is
 * injected here; missing inputs produce `null`, never a fabricated value.
 */
import { buildSubjectBoard } from "../study/board.ts";
import type { Card } from "../study/cards.ts";
import { isDue } from "../study/fsrs.ts";
import type { ChatPlacement, Deadline, Library, Material } from "../study/model.ts";
import { daysUntil, materialTitle } from "../study/overview.ts";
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

/** Average of the non-null topic masteries of subjects that actually hold cards. */
export function readiness(library: Library, cards: CardsBySubject, chats: ChatsBySubject, now?: Date | number): number | null {
	const values: number[] = [];
	for (const subject of library.subjects) {
		const mine = cards[subject.id] ?? [];
		if (!mine.length) continue;
		const tiles = buildSubjectBoard({ subjectId: subject.id, library, cards: mine, chats: chats[subject.id] ?? [], now });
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

/** The file memory touched most recently; page is the highest read page clamped into the file. */
export function continueReading(library: Library, memories: MemoryReads, mtimes: MemoryTimes): TodayContinue | null {
	let best: { material: Material; mtime: number; page: number } | null = null;
	for (const material of library.materials) {
		const read = memories[material.sha256]?.read ?? [];
		if (!read.length) continue;
		const mtime = mtimes[material.sha256] ?? 0;
		let highest = 0;
		for (const page of read) if (Number.isFinite(page) && page > highest) highest = page;
		const page = Math.min(Math.max(Math.round(highest), 1), Math.max(1, material.pageCount));
		if (!best || mtime > best.mtime || (mtime === best.mtime && material.id < best.material.id)) {
			best = { material, mtime, page };
		}
	}
	if (!best) return null;
	const material = best.material;
	return {
		fileId: material.id,
		name: materialTitle(material),
		page: best.page,
		pages: Math.max(1, material.pageCount),
		subjectId: material.scope.subjectId,
	};
}

/** Shared file copies count once (first by subject id, then material id); lowest read share wins. */
export function leastRead(library: Library, memories: MemoryReads): { subject: string; read: number; total: number } | null {
	const byId = new Map(library.subjects.map((subject) => [subject.id, subject.name]));
	const seen = new Set<string>();
	const groups = new Map<string, { subject: string; read: number; total: number }>();
	const ordered = [...library.materials].sort((a, b) =>
		a.scope.subjectId.localeCompare(b.scope.subjectId) || a.id.localeCompare(b.id));
	for (const material of ordered) {
		if (seen.has(material.sha256)) continue;
		seen.add(material.sha256);
		const group = groups.get(material.scope.subjectId) ?? { subject: byId.get(material.scope.subjectId) ?? "", read: 0, total: 0 };
		group.read += (memories[material.sha256]?.read ?? []).length;
		group.total += material.pageCount;
		groups.set(material.scope.subjectId, group);
	}
	if (!groups.size) return null;
	const rows = [...groups.values()].sort((a, b) =>
		a.read / Math.max(1, a.total) - b.read / Math.max(1, b.total) || a.subject.localeCompare(b.subject));
	return rows[0] ?? null;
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
}

export function buildWidgets(input: WidgetInput): TodayWidgets {
	const { library, cards, chats, deadlines, memories, mtimes, now } = input;
	const widgets: TodayWidgets = {
		readiness: readiness(library, cards, chats, now),
		cardsDue: cardsDue(cards, now),
		nextExam: nextExam(deadlines, now),
		continue: continueReading(library, memories, mtimes),
		leastRead: leastRead(library, memories),
	};
	const href = reviewHrefFor(cards, now);
	if (href) widgets.reviewHref = href;
	return widgets;
}
