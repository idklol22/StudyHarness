/**
 * Cross-topic concept links (01-T164). A `same` link says two topics/ideas are the same concept,
 * even when they sit in different subjects. Pure: no IO; the store persists the Library.
 */
import { subjectOf, topicOf, type Idea, type Library } from "./model.ts";

/** "same" concept across subjects; ideas may live in a subject or in one of its topics. */
export type LinkTarget = { kind: "topic" | "idea"; id: string };
export type StudyLink = { id: string; a: LinkTarget; b: LinkTarget; relation: "same" | "related" };

const key = (target: LinkTarget): string => `${target.kind}:${target.id}`;
/** A link is undirected for dedupe: A↔B and B↔A are the same pair. */
const pairKey = (a: LinkTarget, b: LinkTarget): string => {
	const x = key(a); const y = key(b);
	return x <= y ? `${x}|${y}` : `${y}|${x}`;
};

/** All links touching a target (useful for the chip and for cleanup). */
export function linksOf(lib: Library, target: LinkTarget): StudyLink[] {
	return (lib.links ?? []).filter((l) => key(l.a) === key(target) || key(l.b) === key(target));
}

/** Add a link unless that pair is already linked; always returns a library. */
export function addLink(lib: Library, a: LinkTarget, b: LinkTarget, relation: StudyLink["relation"]): Library {
	if (key(a) === key(b)) return lib; // a concept is not linked to itself
	if ((lib.links ?? []).some((l) => pairKey(l.a, l.b) === pairKey(a, b))) return lib;
	const id = `link_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
	return { ...lib, links: [...(lib.links ?? []), { id, a, b, relation }] };
}

/** Whether a target still exists, anywhere in the library (unresolved targets get no chip). */
export function linkResolves(lib: Library, target: LinkTarget): boolean {
	if (target.kind === "topic") return !!topicOf(lib, target.id);
	for (const subject of lib.subjects) {
		if (subject.ideas?.some((i: Idea) => i.id === target.id)) return true;
		if (lib.topics.some((t) => t.subjectId === subject.id && t.ideas?.some((i: Idea) => i.id === target.id))) return true;
	}
	return false;
}

/** `"same as <Subject> › <Topic>"` (ideas append `› <Idea>`); unknown target → null. */
export function linkLabel(lib: Library, target: LinkTarget): string | null {
	if (target.kind === "topic") {
		const topic = topicOf(lib, target.id);
		if (!topic) return null;
		const subject = subjectOf(lib, topic.subjectId);
		return subject ? `same as ${subject.name} › ${topic.name}` : null;
	}
	for (const subject of lib.subjects) {
		const inSubject = subject.ideas?.find((i: Idea) => i.id === target.id);
		if (inSubject) return `same as ${subject.name} › ${inSubject.name}`;
		for (const topic of lib.topics.filter((t) => t.subjectId === subject.id)) {
			const idea = topic.ideas?.find((i: Idea) => i.id === target.id);
			if (idea) return `same as ${subject.name} › ${topic.name} › ${idea.name}`;
		}
	}
	return null;
}
