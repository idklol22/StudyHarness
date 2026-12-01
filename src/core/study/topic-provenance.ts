/**
 * T185 topic provenance. A topic's coverage is DERIVED from the materials filed under it (and its
 * subtopics), never stored, so adding, removing or re-tagging a file recomputes it by construction.
 *   core: only core material (or nothing yet, so older topics never look reference-only);
 *   reference-only: only reference material covers it;
 *   mixed: both.
 */
import type { Library, Material } from "./model.ts";
import { isCore, sourceOf, tagsOf } from "./material-role.ts";
import { descendantTopicIds } from "./topic-tree.ts";

export type TopicCoverage = "core" | "reference-only" | "mixed";

/** The materials covering a topic, including those filed under its subtopics. */
export function topicMaterials(lib: Library, topicId: string): Material[] {
	const ids = new Set([topicId, ...descendantTopicIds(lib, topicId)]);
	return lib.materials.filter((m) => m.scope.topicId && ids.has(m.scope.topicId));
}

export function coverageOf(lib: Library, topicId: string): TopicCoverage {
	const mats = topicMaterials(lib, topicId);
	const core = mats.some(isCore);
	const ref = mats.some((m) => !isCore(m));
	return core ? (ref ? "mixed" : "core") : ref ? "reference-only" : "core";
}

/** Coverage of every topic of a subject. */
export function coverageMap(lib: Library, subjectId: string): Map<string, TopicCoverage> {
	return new Map(lib.topics.filter((t) => t.subjectId === subjectId).map((t) => [t.id, coverageOf(lib, t.id)]));
}

/** Topics a study focus may use: "syllabus only" hides reference-only topics. */
export const topicsForFocus = (lib: Library, subjectId: string, syllabusOnly: boolean) =>
	lib.topics.filter((t) => t.subjectId === subjectId && (!syllabusOnly || coverageOf(lib, t.id) !== "reference-only"));

/** The one-time "Now in your current material" moment: reference-only before, anything else now. */
export const becameCurrent = (before: Library, after: Library, topicId: string): boolean =>
	coverageOf(before, topicId) === "reference-only" && coverageOf(after, topicId) !== "reference-only";

/** Tooltip/legend text: where a non-core topic came from; empty for core. */
export function provenanceNote(lib: Library, topicId: string): string {
	const c = coverageOf(lib, topicId);
	if (c === "core") return "";
	const sources = [...new Set(topicMaterials(lib, topicId).filter((m) => !isCore(m)).map((m) => sourceOf(tagsOf(m))))].join(", ");
	return c === "mixed" ? `Also covered by ${sources}` : `From ${sources} only; not in your current material yet`;
}
