/**
 * T184 — pure subject search. Filters/ranks subjects by name, instructor and
 * every topic/subtopic name. Case- and accent-insensitive, word-prefix based:
 * every whitespace token of the query must match the start of some word in a
 * field ("mat" matches "Mathematics"); multi-word queries need each token to
 * match some word (any field). Ranking is name > instructor > topic, and every
 * hit reports which field/topic matched so the UI can show a snippet.
 *
 * Pure: no IO, no browser globals. The map highlight decision and the palette
 * both reuse this same canon.
 */
import type { Library, Subject, Topic } from "./model.ts";
import { topicsOf } from "./model.ts";

/** Fold a string for matching: decompose accents, drop combining marks, lowercase, split into words. */
export function foldWords(value: string): string[] {
	return value
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

/** True when every query token is a prefix of at least one word in `words`. */
export function wordsMatch(queryTokens: readonly string[], words: readonly string[]): boolean {
	if (queryTokens.length === 0) return false;
	return queryTokens.every((token) => words.some((word) => word.startsWith(token)));
}

export type SubjectMatchField = "name" | "instructor" | "topic";

export interface SubjectSearchHit {
	subject: Subject;
	/** Lower is better: name (0) > instructor (1) > topic (2). */
	rank: number;
	match: {
		field: SubjectMatchField;
		/** The matched instructor name, or topic/subtopic name (never for a name hit). */
		value?: string;
		/** A display snippet for the UI, e.g. "matched in topic: Calculus". */
		snippet: string;
	};
}

/**
 * Filter and rank subjects for `query`. An empty/whitespace query returns all
 * subjects in library order with no match info (the UI shows the whole list).
 * Hidden subjects are never excluded here — they stay in search (T184).
 */
export function searchSubjects(library: Pick<Library, "subjects" | "topics">, query: string): SubjectSearchHit[] {
	const tokens = foldWords(query.trim());
	if (tokens.length === 0) return library.subjects.map((subject) => ({ subject, rank: 0, match: { field: "name", snippet: "" } }));
	const topics = library.topics ?? [];
	const hits: SubjectSearchHit[] = [];
	for (const subject of library.subjects) {
		const nameWords = foldWords(subject.name);
		if (wordsMatch(tokens, nameWords)) {
			hits.push({ subject, rank: 0, match: { field: "name", snippet: "" } });
			continue;
		}
		if (subject.instructor && wordsMatch(tokens, foldWords(subject.instructor))) {
			hits.push({ subject, rank: 1, match: { field: "instructor", value: subject.instructor, snippet: `Instructor: ${subject.instructor}` } });
			continue;
		}
		let topic: Topic | undefined;
		for (const candidate of topicsOf({ ...library, topics } as Library, subject.id)) {
			if (wordsMatch(tokens, foldWords(candidate.name))) { topic = candidate; break; }
		}
		if (topic) {
			hits.push({ subject, rank: 2, match: { field: "topic", value: topic.name, snippet: `matched in topic: ${topic.name}` } });
			continue;
		}
	}
	// Name hits (rank 0) first, then instructor (1), then topic (2); stable within a rank.
	return hits.sort((a, b) => a.rank - b.rank);
}

/**
 * Pure highlight/dim decision for the 3D map: the ids of matching subjects
 * (hubs and their nodes) vs all the rest. Empty query → no highlight (null).
 */
export function studyHighlightDecision(matchingSubjectIds: ReadonlySet<string>, query: string): { highlighted: ReadonlySet<string>; dimmed: boolean } | null {
	if (!query.trim()) return null;
	return { highlighted: matchingSubjectIds, dimmed: matchingSubjectIds.size > 0 };
}
