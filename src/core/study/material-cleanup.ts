/** Pure rules for removing a file together with what only it produced. */
import type { Idea, Library } from "./model.ts";

const soleSource = (idea: Idea, materialId: string): boolean => idea.files.length > 0 && idea.files.every((f) => f.materialId === materialId);

/** Topics that exist only because of this file: all their ideas came from it, nothing else lives in them. */
export function topicsOnlyFrom(lib: Library, materialId: string): string[] {
	return lib.topics.filter((t) => {
		const ideas = t.ideas ?? [];
		return ideas.length > 0
			&& ideas.every((i) => soleSource(i, materialId))
			&& !lib.topics.some((c) => c.parentId === t.id)
			&& !lib.materials.some((m) => m.id !== materialId && m.scope.topicId === t.id);
	}).map((t) => t.id);
}

/** Drop every idea (in any scope) whose only source file is this one; ideas also covered by other files keep those. */
export function dropIdeasOnlyFrom(lib: Library, materialId: string): Library {
	const keep = (ideas?: Idea[]) => ideas?.filter((i) => !soleSource(i, materialId));
	return {
		...lib,
		subjects: lib.subjects.map((s) => (s.ideas ? { ...s, ideas: keep(s.ideas) } : s)),
		topics: lib.topics.map((t) => (t.ideas ? { ...t, ideas: keep(t.ideas) } : t)),
	};
}
