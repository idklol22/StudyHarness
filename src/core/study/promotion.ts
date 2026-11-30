/**
 * 02-T161 — pure idea → subtopic promotion.
 *
 * Promoting an idea keeps everything attached to it reachable: the idea itself (with its summary, file
 * pages and chat links) is copied into the new child topic under a fresh id, every linked material is
 * re-scoped into that topic, and the old idea id is redirected to the new topic. The parent keeps its own
 * copy of the notes/cards docs (the service does that copy); this module only owns the Library rules.
 * No IO, no React — safe to use from the service and from tests alike.
 */
import { checkScope, createTopic, moveMaterial, topicOf, type Idea, type Library, type Topic } from "./model.ts";
import { MAX_TOPIC_DEPTH, topicDepth } from "./topic-tree.ts";

const fail = (message: string): never => { throw new Error(message); };
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** Where an idea id points after promotion: a topic page, or the plain idea card (also for unknown ids). */
export type IdeaTarget = { kind: "topic"; id: string } | { kind: "idea"; id: string };

/**
 * Resolve an id from an idea card or deep link. A redirected id opens its new topic; a topic id itself
 * also opens the topic. Everything else stays a plain idea id, including ids that are unknown to us.
 */
export function resolveIdeaTarget(lib: Library, ideaId: string): IdeaTarget {
	const redirected = typeof ideaId === "string" ? lib.ideaRedirects?.[ideaId] : undefined;
	if (redirected && topicOf(lib, redirected)) return { kind: "topic", id: redirected };
	if (topicOf(lib, ideaId)) return { kind: "topic", id: ideaId };
	return { kind: "idea", id: ideaId };
}

/**
 * The page an idea id navigates to. A promoted (redirected) id opens its new topic;
 * a plain or unknown idea id has no destination and stays on the idea card.
 */
export function ideaTargetHref(lib: Library, ideaId: string): string | undefined {
	const target = resolveIdeaTarget(lib, ideaId);
	if (target.kind !== "topic") return undefined;
	const topic = topicOf(lib, target.id);
	return topic ? `/subjects/${topic.subjectId}/${topic.id}` : undefined;
}

export interface Promotion {
	library: Library;
	topic: Topic;
	/** Material ids that were re-scoped into the new topic (the ideas' file links survive). */
	movedMaterialIds: string[];
}

/**
 * Promote a topic's idea into a child topic of that topic. The child inherits the idea's name, summary,
 * file links (with their page ranges) and chat links; linked materials move into the child's scope; the
 * idea is removed from the parent; and `ideaRedirects[oldId]` points at the child.
 *
 * A second call with an already-redirected id is idempotent: it returns the topic it already created.
 * Only ideas of the named topic can be promoted, and the child may not exceed MAX_TOPIC_DEPTH. A
 * same-name sibling is refused by `createTopic` rather than silently renamed.
 */
export function promoteIdea(
	lib: Library,
	target: { subjectId: string; topicId: string },
	ideaId: string,
	makeId: () => string = () => newId("top"),
): Promotion {
	const scope = checkScope(lib, target);
	const parent = topicOf(lib, scope.topicId!) ?? fail("That topic no longer exists.");

	// Idempotent: an id that already resolves to a topic is reported, never promoted twice.
	const redirected = typeof ideaId === "string" ? lib.ideaRedirects?.[ideaId] : undefined;
	if (redirected) {
		const existing = topicOf(lib, redirected);
		if (existing) return { library: lib, topic: existing, movedMaterialIds: [] };
	}
	if (topicDepth(lib, parent.id) >= MAX_TOPIC_DEPTH) fail(`A topic can be at most ${MAX_TOPIC_DEPTH} levels deep.`);
	const idea = (parent.ideas ?? []).find((i) => i.id === ideaId) ?? fail("Choose a topic idea.");

	// createTopic owns the sibling-name and depth rules; a collision throws instead of renaming.
	const created = createTopic(lib, scope.subjectId, idea.name, parent.id, () => ({ id: makeId(), at: new Date().toISOString() }));
	let next: Library = created.library;
	const topic: Topic = { ...created.topic, promotedFrom: ideaId };
	next = { ...next, topics: next.topics.map((t) => (t.id === topic.id ? topic : t)) };

	const copy: Idea = { ...idea, id: makeId(), files: idea.files.map((f) => ({ ...f })), chats: [...idea.chats] };
	next = {
		...next,
		topics: next.topics.map((t) => (t.id === parent.id
			? { ...t, ideas: (t.ideas ?? []).filter((i) => i.id !== ideaId) }
			: t.id === topic.id ? { ...t, ideas: [copy] } : t)),
	};

	const movedMaterialIds: string[] = [];
	for (const link of idea.files) {
		if (!next.materials.some((m) => m.id === link.materialId)) continue;
		next = moveMaterial(next, link.materialId, { subjectId: scope.subjectId, topicId: topic.id });
		movedMaterialIds.push(link.materialId);
	}
	next = { ...next, ideaRedirects: { ...(next.ideaRedirects ?? {}), [ideaId]: topic.id } };
	return { library: next, topic, movedMaterialIds };
}
