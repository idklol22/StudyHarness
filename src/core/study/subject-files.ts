/**
 * T79 — the pure rules behind the subject page's Files grid. Idea-derived summaries, reading state,
 * card view models and the toolbar's filter/group/sort are composed here from the library and the
 * progress rows already fetched by the subject page: no IO, no React, no invented summaries.
 */
import { materialTopicName, subjectOf, topicsOf, type Idea, type Library, type Material } from "./model.ts";
import { materialTitle, type MaterialProgress } from "./overview.ts";
import { uniqueMaterialsByHash } from "./reading-totals.ts";
import { mediaType } from "./media.ts";
import { noteMediaUrl } from "./note-media.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** A short local device date (`27 Nov`), used by media cards where pages would be meaningless. */
export function cardDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const month = MONTHS[d.getMonth()];
	return `${String(d.getDate()).padStart(2, "0")} ${month ?? ""}`.trim();
}

export interface FileCardState {
	label: string;
	tone: "warn" | "muted" | "ok";
}

export interface SubjectFileCard {
	id: string;
	name: string;
	/** Up to three idea names from the library, or a topic/empty fallback. */
	description: string;
	state: string;
	tone: FileCardState["tone"];
	/** T159: the topic digest failed (retry available) or is still running (indicator stays visible). */
	retryTopics?: boolean;
	/** T159: the digest is running; show "Retrying…" and disable the Retry action. */
	retrying?: boolean;
	/** T159: recorded digest error, exposed as a tooltip on the pending badge/action. */
	digestError?: string;
	ratio: number;
	pp: string;
	topicName: string;
	addedAt: string;
	isNote: boolean;
	href: string;
	/** Filed media only: "image" or "audio". */
	mediaKind?: "image" | "audio";
	/** Filed media only: the subject-scoped served URL. */
	mediaSrc?: string;
	/** Filed audio only: clip length in seconds. */
	durationSec?: number;
	/** "DD Mon" local-device date of the filed message (or the file's addedAt). */
	dateLabel?: string;
}

/** One section of the grouped grid. `name` is "" for the flat "All" view. */
export interface SubjectFileGroup {
	name: string;
	cards: SubjectFileCard[];
}

export type SubjectFilesGroup = "all" | "topic";
export type SubjectFilesSort = "unread" | "name" | "newest";

const clamp = (n: number, min: number, max: number): number =>
	(Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : min);

/**
 * A short, readable sentence from the ideas linked to `materialId`. The caller supplies ideas in
 * subject order followed by topic order; de-duplication keeps the first occurrence, acronyms keep
 * their capitals and every name after the first is lower-cased at its start.
 */
export function ideaSentence(ideas: readonly Idea[], materialId: string, fallbackTopic?: string): string {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const idea of ideas) {
		const name = (idea.name ?? "").trim();
		if (!name || !idea.files?.some((f) => f.materialId === materialId)) continue;
		const key = name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		names.push(name);
	}
	if (names.length === 0) {
		const topic = (fallbackTopic ?? "").trim();
		return topic ? `Slides on ${topic}.` : "No summary yet.";
	}
	const shown = names.slice(0, 3).map((name, index) =>
		(index > 0 && !/^[A-Z]{2}/.test(name)) ? name.charAt(0).toLowerCase() + name.slice(1) : name);
	if (shown.length > 0) {
		const first = shown[0]!;
		shown[0] = first.charAt(0).toUpperCase() + first.slice(1);
	}
	const extra = names.length - shown.length;
	return `${shown.join("; ")}${extra > 0 ? `; and ${extra} more` : ""}.`;
}

/** The reading-state badge of a card. A missing progress row is simply unread. */
export function fileCardState(m: Material, progress?: MaterialProgress): FileCardState {
	if (m.kind === "text") return { label: "Note", tone: "muted" };
	const pageCount = Math.max(1, progress?.pageCount ?? m.pageCount ?? 1);
	const readPages = clamp(progress?.readPages ?? 0, 0, pageCount);
	if (readPages === 0) return { label: "Not opened", tone: "warn" };
	if (readPages >= pageCount) return { label: "Read", tone: "ok" };
	return { label: `${readPages} of ${pageCount}`, tone: "muted" };
}

/** Cards for the subject's files, in the given order, with notes included. */
export function subjectFileCards(library: Library, files: readonly Material[], progress: readonly MaterialProgress[]): SubjectFileCard[] {
	// One card per content hash: the winning material supplies its own id, href, topic, description
	// and progress row. There is no synthetic material and no progress merge.
	const unique = uniqueMaterialsByHash(files, "largest");
	const byId = new Map(progress.map((p) => [p.id, p]));
	const ideasBySubject = new Map<string, readonly Idea[]>();
	const ideasFor = (subjectId: string): readonly Idea[] => {
		const cached = ideasBySubject.get(subjectId);
		if (cached) return cached;
		const subject = subjectOf(library, subjectId);
		const ideas = [
			...(subject?.ideas ?? []),
			...topicsOf(library, subjectId).flatMap((t) => t.ideas ?? []),
		];
		ideasBySubject.set(subjectId, ideas);
		return ideas;
	};

	return unique.map((m) => {
		const p = byId.get(m.id);
		const pageCount = Math.max(1, p?.pageCount ?? m.pageCount ?? 1);
		const readPages = clamp(p?.readPages ?? 0, 0, pageCount);
		const isNote = m.kind === "text";
		const mediaKind = m.phone ? mediaType(m.fileName, m.phone.mime) : null;
		const dateLabel = m.phone ? (cardDate(m.phone.sentAt) || cardDate(m.addedAt)) : undefined;
		// T133: no path input — the served URL is keyed by the subject and the
		// validated media sha, so a moved note cannot reach its old subject's files.
		const mediaSrc = m.phone && mediaKind ? noteMediaUrl(m.sha256, m.scope.subjectId) : undefined;
		const media = mediaKind && dateLabel
			? { mediaKind, mediaSrc, durationSec: m.phone?.durationSec, dateLabel }
			: undefined;
		const state: FileCardState = media
			? {
				label: media.mediaKind === "image"
					? "Image"
					: media.durationSec !== undefined ? `${Math.max(0, Math.round(media.durationSec))}s` : "Audio",
				tone: "muted",
			}
			: fileCardState(m, p);
		const topicName = materialTopicName(library, m);
		return {
			id: m.id,
			name: materialTitle(m),
			description: media
				? `Filed · ${media.dateLabel}`
				: ideaSentence(ideasFor(m.scope.subjectId), m.id, topicName || undefined),
			state: state.label,
			tone: state.tone,
			retryTopics: m.digest?.status === "failed" || m.digest?.status === "pending",
			retrying: m.digest?.status === "pending",
			digestError: m.digest?.error,
			ratio: media || isNote ? 1 : Math.min(1, readPages / Math.max(1, pageCount)),
			pp: media ? media.dateLabel : isNote ? `${pageCount} page${pageCount === 1 ? "" : "s"}` : `${readPages} / ${pageCount} pp`,
			topicName,
			addedAt: m.addedAt,
			isNote,
			href: `/subjects/${m.scope.subjectId}/read/${m.id}?page=${clamp(p?.lastReadPage ?? m.pages?.from ?? 1, 1, pageCount)}`,
			...(media ? { mediaKind: media.mediaKind, mediaSrc: media.mediaSrc, durationSec: media.durationSec, dateLabel: media.dateLabel } : {}),
		};
	});
}

export function filterSubjectFiles(cards: readonly SubjectFileCard[], query: string, group: "all", sort: SubjectFilesSort, orderedTopics?: readonly string[]): SubjectFileCard[];
export function filterSubjectFiles(cards: readonly SubjectFileCard[], query: string, group: "topic", sort: SubjectFilesSort, orderedTopics?: readonly string[]): SubjectFileGroup[];
export function filterSubjectFiles(cards: readonly SubjectFileCard[], query: string, group: SubjectFilesGroup, sort: SubjectFilesSort, orderedTopics?: readonly string[]): SubjectFileCard[] | SubjectFileGroup[];
/** Search, sort and (optionally) group cards. Ties keep their input order; the input is never mutated. */
export function filterSubjectFiles(cards: readonly SubjectFileCard[], query: string, group: SubjectFilesGroup, sort: SubjectFilesSort, orderedTopics?: readonly string[]): SubjectFileCard[] | SubjectFileGroup[] {
	const q = query.trim().toLowerCase();
	const decorated = cards.map((card, index) => ({ card, index }));
	const matched = q
		? decorated.filter(({ card }) => `${card.name} ${card.description} ${card.topicName}`.toLowerCase().includes(q))
		: decorated;
	const byName = (a: typeof matched[number], b: typeof matched[number]): number =>
		a.card.name.localeCompare(b.card.name, undefined, { numeric: true });
	const compare = (a: typeof matched[number], b: typeof matched[number]): number => {
		switch (sort) {
			case "unread": return a.card.ratio - b.card.ratio || byName(a, b);
			case "name": return byName(a, b);
			case "newest": return b.card.addedAt.localeCompare(a.card.addedAt) || byName(a, b);
		}
	};
	const sorted = matched.slice().sort((a, b) => compare(a, b) || a.index - b.index).map(({ card }) => card);
	if (group === "all") return sorted;

	// Group headings follow the library's topic sequence (topicsOf → names), then Other, then Notes —
	// never the material input order, which can differ from the topic order. Callers that don't supply
	// the ordered names (e.g. direct callers) fall back to first appearance in the cards.
	const presentTopics: string[] = [];
	for (const card of cards) {
		if (card.isNote || !card.topicName || presentTopics.includes(card.topicName)) continue;
		presentTopics.push(card.topicName);
	}
	const seenTopics = new Set<string>();
	const topicOrder: string[] = [];
	const addTopic = (name: string) => {
		if (seenTopics.has(name)) return;
		seenTopics.add(name);
		topicOrder.push(name);
	};
	for (const name of orderedTopics ?? []) if (presentTopics.includes(name)) addTopic(name);
	for (const name of presentTopics) addTopic(name);
	const groups: SubjectFileGroup[] = [];
	const hasOther = sorted.some((c) => !c.isNote && !c.topicName);
	const notes = sorted.filter((c) => c.isNote);
	for (const name of topicOrder) {
		const groupCards = sorted.filter((c) => !c.isNote && c.topicName === name);
		if (groupCards.length > 0) groups.push({ name, cards: groupCards });
	}
	if (hasOther) groups.push({ name: "Other", cards: sorted.filter((c) => !c.isNote && !c.topicName) });
	if (notes.length > 0) groups.push({ name: "Notes", cards: notes });
	return groups;
}
