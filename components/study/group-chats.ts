/**
 * Group the session list by the Study library (Study overhaul, owner 2026-11-19): Subject → Topic → chats,
 * plus a "Not filed" bucket for chats with no (or a stale) placement. A chat is filed under EVERY topic it
 * draws on: placement topics and tag topics resolved against the library. `displayOrder` dedupes it so the
 * sidebar's keyboard walk still visits it once. Pure, so the sidebar tree and its keyboard walk share one order.
 */
import { placementTopicIds, taggedTopicIds, topicsOf, type Library, type Subject, type Topic } from "@/src/core";

export interface ChatLike {
	id: string;
	updatedAt: string;
	placement?: { subjectId: string; topicId?: string; topicIds?: string[] };
	/** T54 tag topics: ids first, old name-only records still resolve case-insensitively. */
	tags?: { topicIds?: string[]; topics?: string[] };
}

export interface TopicGroup<C> { topic: Topic; chats: C[] }
export interface SubjectGroup<C> {
	subject: Subject;
	/** Chats filed under the subject itself (no topic). */
	chats: C[];
	topics: Array<TopicGroup<C>>;
}
export interface Grouped<C> { subjects: Array<SubjectGroup<C>>; unfiled: C[] }

const newest = (a: ChatLike, b: ChatLike) => b.updatedAt.localeCompare(a.updatedAt);

/** Every subject (even an empty one) and every topic appears; chats sort newest first inside each bucket. */
export function groupChats<C extends ChatLike>(library: Library, chats: readonly C[]): Grouped<C> {
	const subjects = [...library.subjects].sort((a, b) => a.name.localeCompare(b.name)).map<SubjectGroup<C>>((subject) => ({
		subject,
		chats: [],
		topics: topicsOf(library, subject.id).map((topic) => ({ topic, chats: [] })),
	}));
	const bySubject = new Map(subjects.map((g) => [g.subject.id, g]));
	const byTopic = new Map(subjects.flatMap((g) => g.topics.map((t) => [t.topic.id, t] as const)));
	const unfiled: C[] = [];
	for (const chat of [...chats].sort(newest)) {
		const placement = chat.placement;
		const group = placement ? bySubject.get(placement.subjectId) : undefined;
		const targets: Array<TopicGroup<C>> = [];
		const seen = new Set<string>();
		const addTopic = (id: string, subjectId?: string) => {
			const target = byTopic.get(id);
			if (!target || (subjectId !== undefined && target.topic.subjectId !== subjectId) || seen.has(id)) return;
			seen.add(id);
			targets.push(target);
		};
		if (placement && !group) { unfiled.push(chat); continue; }
		if (group) {
			const ids = placementTopicIds(placement!);
			// A deleted topic: never guess a home. Several topics must ALL still exist under this subject.
			if (ids.some((id) => byTopic.get(id)?.topic.subjectId !== group.subject.id)) { unfiled.push(chat); continue; }
			for (const id of ids) addTopic(id, group.subject.id);
			// A valid placement keeps the chat in its subject: a tag topic from another subject is ignored.
			for (const t of taggedTopicIds(library, chat.tags)) addTopic(t.id, group.subject.id);
		} else {
			// No placement: each resolved tag topic supplies its own subject.
			for (const t of taggedTopicIds(library, chat.tags)) addTopic(t.id);
		}
		if (!targets.length) {
			if (group) group.chats.push(chat);
			else unfiled.push(chat);
			continue;
		}
		for (const topic of targets) topic.chats.push(chat);
	}
	return { subjects, unfiled };
}

/** The tree's chats in display order (subject chats, then each topic's, then not filed): the keyboard-walk order. */
export function displayOrder<C extends ChatLike>(grouped: Grouped<C>): C[] {
	const seen = new Set<string>();
	return [
		...grouped.subjects.flatMap((g) => [...g.chats, ...g.topics.flatMap((t) => t.chats)]),
		...grouped.unfiled,
	].filter((chat) => {
		if (seen.has(chat.id)) return false;
		seen.add(chat.id);
		return true;
	});
}
