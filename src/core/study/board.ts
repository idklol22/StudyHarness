/**
 * Subject board (T07): one dense tile per topic with mastery, a 14-day review trend, due count and last-studied
 * time. Pure stats + sort: no IO, no React. The client component feeds it the library, chat list and the small
 * cards payload from GET /api/study/cards.
 */
import { createSchedule, isDue, rate, studyDay } from "./fsrs.ts";
import type { Card } from "./cards.ts";
import { mergedProgress, type ProgressStat, type StudyLink } from "./links.ts";
import { placementIncludesTopic, topLevelTopicsOf, type ChatPlacement, type Library } from "./model.ts";
import { topicBranch } from "./topic-tree.ts";
import { timeAgo } from "./overview.ts";

const DAY = 86_400_000;

export interface BoardTile {
	topicId: string;
	name: string;
	/** null = the topic has no cards. */
	mastery: number | null;
	/** Percentage points vs 7 days ago; null when there is no mastery to compare. */
	masteryDelta: number | null;
	/** Length 14, oldest → newest. */
	reviews14d: number[];
	reviewsTotal: number;
	due: number;
	/** ISO timestamp for timeAgo(). */
	lastStudied: string | null;
}

const mastered = (stability: number | null | undefined): boolean => Number.isFinite(stability) && stability! >= 7;

/** The persisted stat shape `mergedProgress` sums. Shared by this subject's tiles and every topic
 *  that could be a peer of one of them (so a linked topic with no local cards still shows its group). */
function statsOf(cards: readonly Card[], nowMs: number): ProgressStat {
	let total = 0, done = 0, due = 0, lastStudied: string | null = null;
	const considerMs = (ms: number) => {
		if (!Number.isFinite(ms)) return;
		const at = new Date(ms);
		if (!Number.isFinite(at.getTime())) return;
		const iso = at.toISOString();
		if (!lastStudied || iso > lastStudied) lastStudied = iso;
	};
	for (const card of cards) {
		total++;
		if (mastered(card.schedule?.stability)) done++;
		try { if (card.schedule && isDue(card.schedule, nowMs)) due++; } catch { /* malformed schedule: not due */ }
		for (const review of card.reviews ?? []) if (Number.isFinite(review?.at)) considerMs(review.at);
		if (card.schedule?.last_review != null) considerMs(card.schedule.last_review);
	}
	return { total, mastered: done, due, lastStudied };
}

/**
 * Build the board tiles for one subject. One tile per TOP-LEVEL topic: cards and chats from every descendant
 * are folded into it (cards by each branch topic's name, chats by any branch topic id); subtopics get no tile.
 * Subject-wide "General" cards (and any group whose name is no longer a branch topic) match no tile and are
 * ignored here — they stay visible on the Flashcards tab.
 */
export function buildSubjectBoard(input: {
	subjectId: string;
	library: Library;
	cards: readonly Card[];
	chats: ReadonlyArray<{ updatedAt: string; placement?: ChatPlacement }>;
	now?: Date | number;
}, links: StudyLink[] = []): BoardTile[] {
	const { subjectId, library, cards, chats } = input;
	const nowMs = input.now == null ? Date.now() : (typeof input.now === "number" ? input.now : input.now.getTime());
	const cutoff = nowMs - 7 * DAY;

	// Study-day keys for the 14 slots, oldest first. A key can repeat across a DST change, so map each key to
	// every slot it owns and count a review into each matching slot.
	const keys: string[] = [];
	for (let i = 0; i < 14; i++) keys.push(studyDay(nowMs - (13 - i) * DAY));
	const slotsByDay = new Map<string, number[]>();
	keys.forEach((key, i) => slotsByDay.set(key, [...(slotsByDay.get(key) ?? []), i]));

	// Per-topic stats for every topic in the library, not only this subject: a `same` link
	// brings a peer topic's cards into this tile even when the local topic has none.
	const statsById: Record<string, ProgressStat> = {};
	if (links.length) {
		for (const candidate of library.topics ?? []) statsById[candidate.id] = statsOf(cards.filter((c) => c.group === candidate.name), nowMs);
	}

	const tiles: BoardTile[] = [];
	for (const topic of topLevelTopicsOf(library, subjectId)) {
		const branch = topicBranch(library, topic.id);
		const branchIds = new Set(branch.topicIds);
		const branchNames = new Set(branch.names);
		const mine = cards.filter((card) => branchNames.has(card.group));
		const own = statsOf(mine, nowMs);
		const merged = links.length ? mergedProgress(links, topic.id, statsById) : null;
		const mastery = merged && merged.total ? merged.mastery : own.total ? Math.round((100 * own.mastered) / own.total) : null;

		// Best-effort historical mastery: replay only reviews at/before the cutoff with valid ratings.
		let pastMastered = 0;
		for (const card of mine) {
			try {
				let s = createSchedule(card.createdAt);
				for (const review of card.reviews ?? []) {
					if (!Number.isFinite(review?.at) || review.at > cutoff) continue;
					if (!Number.isInteger(review.rating) || review.rating < 1 || review.rating > 4) continue;
					try { s = rate(s, review.rating, review.at); } catch { /* skip a bad review */ }
				}
				if (mastered(s.stability)) pastMastered++;
			} catch { /* malformed older card: counts as not mastered */ }
		}
		const pastPct = mine.length ? Math.round((100 * pastMastered) / mine.length) : null;
		const masteryDelta = mastery != null && pastPct != null ? mastery - pastPct : null;

		const due = merged ? merged.due : own.due;

		const reviews14d = new Array<number>(14).fill(0);
		for (const card of mine) {
			for (const review of card.reviews ?? []) {
				if (!Number.isFinite(review?.at)) continue;
				const slots = slotsByDay.get(studyDay(review.at));
				if (slots) for (const i of slots) reviews14d[i]!++;
			}
		}
		const reviewsTotal = reviews14d.reduce((sum, n) => sum + n, 0);

		let lastMs = Number.NEGATIVE_INFINITY;
		const consider = (ms: number) => { if (Number.isFinite(ms) && ms > lastMs) lastMs = ms; };
		// Card recency comes from the merged group; chats still belong to this topic alone.
		const cardLast = merged?.lastStudied ?? own.lastStudied;
		if (cardLast) consider(Date.parse(cardLast));
		for (const chat of chats) {
			if (chat.placement?.subjectId !== subjectId) continue;
			if (![...branchIds].some((id) => placementIncludesTopic(chat.placement!, id))) continue;
			consider(Date.parse(chat.updatedAt));
		}

		tiles.push({
			topicId: topic.id,
			name: topic.name,
			mastery,
			masteryDelta,
			reviews14d,
			reviewsTotal,
			due,
			lastStudied: Number.isFinite(lastMs) ? new Date(lastMs).toISOString() : null,
		});
	}

	return tiles.sort((a, b) =>
		b.due - a.due ||
		(a.mastery ?? Infinity) - (b.mastery ?? Infinity) ||
		a.name.localeCompare(b.name),
	);
}
