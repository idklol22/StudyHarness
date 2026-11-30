/**
 * Ideas and topic suggestions (owner 2026-11-19).
 *  - An IDEA is a key idea of a topic (or of the subject as a whole), linked to the files (with pages) and chats
 *    that cover it. The Subjects map shows subject → topics → ideas; clicking an idea lists its files and chats.
 *  - A SUGGESTION is the 1–2 broad topics proposed for a file added to a subject. Accepting creates the topic (or
 *    reuses a matching one) and moves the file there; with two topics the one stored file is referenced from both,
 *    each with its page range.
 * Pure: the service persists the Library.
 */
import { tagsOf } from "./material-role.ts";
import { addMaterial, checkScope, createTopic, moveMaterial, subjectOf, topicOf, topicsOf, type Idea, type Library, type Material, type SuggestedTopic, type Suggestion, type Topic } from "./model.ts";
import { addLink, linkResolves, type LinkTarget } from "./links.ts";
// The hierarchy rules are owned by topic-tree.ts (1-based depth); ideas.ts reuses them for suggestions.
import { MAX_TOPIC_DEPTH, topicDepth } from "./topic-tree.ts";

export const MAX_IDEAS = 12;
export const MAX_SUGGESTED_TOPICS = 2;

const key = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * 02-T161: a proposed subtopic parent is kept only when it is a topic of this subject with room for one
 * more level. A stale, foreign or depth-3 id simply falls back to top level — never a silent reparent.
 */
const parentFor = (lib: Library, raw: unknown, subjectId: string): string | undefined => {
	if (typeof raw !== "string" || !raw) return undefined;
	const topic = topicOf(lib, raw);
	return topic && topic.subjectId === subjectId && topicDepth(lib, raw) < MAX_TOPIC_DEPTH ? raw : undefined;
};

export interface IncomingIdea { name: string; summary?: string; file?: { materialId: string; pages?: string }; chat?: string }

/**
 * Fold new ideas into a list: same name (ignoring case/punctuation) → one idea whose links union and whose summary
 * is kept (or filled when empty); new names append. Capped at MAX_IDEAS (the oldest, most linked stay).
 */
export function mergeIdeas(existing: readonly Idea[], incoming: readonly IncomingIdea[], makeId: () => string = () => newId("idea")): Idea[] {
	const out = existing.map((i) => ({ ...i, files: [...i.files], chats: [...i.chats] }));
	for (const raw of incoming) {
		const name = clip(raw.name, 60);
		if (!name) continue;
		let idea = out.find((i) => key(i.name) === key(name));
		if (!idea) {
			if (out.length >= MAX_IDEAS) continue;
			idea = { id: makeId(), name, summary: clip(raw.summary, 240), files: [], chats: [] };
			out.push(idea);
		} else if (!idea.summary && raw.summary) idea.summary = clip(raw.summary, 240);
		if (raw.file && !idea.files.some((f) => f.materialId === raw.file!.materialId)) idea.files.push({ materialId: raw.file.materialId, ...(raw.file.pages ? { pages: clip(raw.file.pages, 40) } : {}) });
		if (raw.chat && !idea.chats.includes(raw.chat)) idea.chats.push(raw.chat);
	}
	return out;
}

/** Replace the ideas of a topic or of the subject itself. */
export function setIdeas(lib: Library, target: { subjectId: string; topicId?: string }, ideas: Idea[]): Library {
	if (target.topicId) {
		if (!topicOf(lib, target.topicId)) throw new Error("That topic no longer exists.");
		return { ...lib, topics: lib.topics.map((t) => (t.id === target.topicId ? { ...t, ideas } : t)) };
	}
	if (!subjectOf(lib, target.subjectId)) throw new Error("That subject no longer exists.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id === target.subjectId ? { ...s, ideas } : s)) };
}

export const ideasOf = (lib: Library, target: { subjectId: string; topicId?: string }): Idea[] =>
	(target.topicId ? topicOf(lib, target.topicId)?.ideas : subjectOf(lib, target.subjectId)?.ideas) ?? [];

/** Record suggestions for a file (replacing any earlier ones for it). Bounded to MAX_SUGGESTED_TOPICS topics. */
export function addSuggestion(lib: Library, materialId: string, topics: readonly SuggestedTopic[], at = new Date().toISOString(), id = newId("sug"), batch?: { batchId: string; materialIds: string[] }): { library: Library; suggestion: Suggestion | null } {
	const material = lib.materials.find((m) => m.id === materialId);
	if (!material) throw new Error("That file no longer exists.");
	const clean = topics.slice(0, MAX_SUGGESTED_TOPICS).flatMap((t): SuggestedTopic[] => {
		const name = clip(t.name, 80);
		if (!name) return [];
		const existing = t.topicId && topicOf(lib, t.topicId)?.subjectId === material.scope.subjectId ? t.topicId : undefined;
		const parentTopicId = parentFor(lib, t.parentTopicId, material.scope.subjectId);
		const from = Math.max(1, Math.min(material.pageCount, Math.round(t.pages?.from ?? 1)));
		const to = Math.max(from, Math.min(material.pageCount, Math.round(t.pages?.to ?? material.pageCount)));
		return [{ name, ...(existing ? { topicId: existing } : {}), ...(parentTopicId ? { parentTopicId } : {}), pages: { from, to }, summary: clip(t.summary, 600), ideas: (t.ideas ?? []).slice(0, 8).map((i) => ({ name: clip(i.name, 60), summary: clip(i.summary, 240), ...(i.pages ? { pages: clip(i.pages, 40) } : {}) })).filter((i) => i.name), ...(t.linkTo ? { linkTo: t.linkTo } : {}), ...(t.referenceOnly ? { referenceOnly: true } : {}) }];
	});
	const rest = (lib.suggestions ?? []).filter((s) => s.materialId !== materialId && (!batch || s.batchId !== batch.batchId));
	if (!clean.length) return { library: { ...lib, suggestions: rest }, suggestion: null };
	const suggestion: Suggestion = { id, materialId, createdAt: at, topics: clean, ...(batch ? { batchId: batch.batchId, materialIds: batch.materialIds } : {}) };
	return { library: { ...lib, suggestions: [...rest, suggestion] }, suggestion };
}

export function dismissSuggestion(lib: Library, id: string): Library {
	if (!(lib.suggestions ?? []).some((s) => s.id === id)) throw new Error("That suggestion is gone.");
	return { ...lib, suggestions: (lib.suggestions ?? []).filter((s) => s.id !== id) };
}

export interface Accepted { library: Library; topics: Array<{ topicId: string; material: Material; suggested: SuggestedTopic; created: boolean }> }

/**
 * Accept a suggestion: each suggested topic is created (or the matching one reused, or one with the same name).
 * One topic → the file moves into it. Two topics → the file is referenced from both (one stored copy), each with
 * its page range. The topics get the suggested ideas linked to the file. `edits` (by index) are the learner's changes:
 * a new name (or just a string), an existing topic to use instead, and the edited idea list.
 */
export interface SuggestionEdit { name?: string; topicId?: string; ideas?: Array<{ name: string; summary?: string; pages?: string }>; parentTopicId?: string }
export function acceptSuggestion(lib: Library, id: string, edits: Readonly<Record<number, string | SuggestionEdit>> = {}): Accepted {
	const suggestion = (lib.suggestions ?? []).find((s) => s.id === id);
	if (!suggestion) throw new Error("That suggestion is gone.");
	const source = lib.materials.find((m) => m.id === suggestion.materialId);
	if (!source) throw new Error("That file no longer exists.");
	const subjectId = source.scope.subjectId;
	let next: Library = { ...lib, suggestions: (lib.suggestions ?? []).filter((s) => s.id !== id) };
	const out: Accepted["topics"] = [];
	suggestion.topics.forEach((suggested, index) => {
		const raw = edits[index];
		const edit: SuggestionEdit = typeof raw === "string" ? { name: raw } : raw ?? {};
		const wanted = clip(edit.name, 80) || suggested.name;
		const chosen = edit.topicId && topicOf(next, edit.topicId)?.subjectId === subjectId ? edit.topicId : undefined;
		let topicId = chosen ?? (clip(edit.name, 80) ? undefined : suggested.topicId && topicOf(next, suggested.topicId) ? suggested.topicId : undefined);
		// 02-T161: a new topic lands under the learner's chosen parent (or the proposed one); stale ids fall back to top level.
		const parentId = parentFor(next, edit.parentTopicId ?? suggested.parentTopicId, subjectId);
		let created = false;
		if (!topicId) { const r = createTopic(next, subjectId, wanted, parentId); next = r.library; topicId = r.topic.id; created = r.created; }
		// A suggested subtopic sits under its parent when that parent is still usable; a stale,
		// foreign, self-referential, deeper or descendant parent leaves it at top level. createTopic
		// already applies this for a new topic; this also covers an existing topic chosen by an edit.
		if (suggested.parentTopicId && canSubtopicOf(next, topicId, suggested.parentTopicId)) {
			const parentTopicId = suggested.parentTopicId;
			next = { ...next, topics: next.topics.map((t) => (t.id === topicId ? { ...t, parentId: parentTopicId } : t)) };
		}
		// The "same" concept link is stored even when an edit chose an existing topic; dedupe lives in addLink.
		if (suggested.linkTo && linkResolves(next, suggested.linkTo)) next = addLink(next, { kind: "topic", id: topicId }, suggested.linkTo, "same");
		const scope = checkScope(next, { subjectId, topicId });
		const whole = suggestion.topics.length === 1;
		const pages = whole ? undefined : suggested.pages;
		let material: Material;
		if (index === 0) {
			// The original reference moves (it may merge into an identical file already in the topic).
			next = moveMaterial(next, source.id, scope);
			material = next.materials.find((m) => m.sha256 === source.sha256 && m.scope.topicId === topicId)!;
			if (pages) next = { ...next, materials: next.materials.map((m) => (m.id === material.id ? { ...m, pages } : m)) };
		} else {
			const r = addMaterial(next, { sha256: source.sha256, fileName: source.fileName, pageCount: source.pageCount, bytes: source.bytes, scope, ...(source.kind === "text" ? { kind: "text" as const } : {}), tags: tagsOf(source) });
			next = r.library;
			material = r.material;
			if (pages) next = { ...next, materials: next.materials.map((m) => (m.id === material.id ? { ...m, pages } : m)) };
		}
		material = next.materials.find((m) => m.id === material.id)!;
		const ideas = edit.ideas ?? suggested.ideas;
		next = setIdeas(next, scope, mergeIdeas(ideasOf(next, scope), ideas.map((i) => ({ name: i.name, summary: i.summary, file: { materialId: material.id, pages: i.pages } }))));
		out.push({ topicId, material, suggested, created });
	});
	// T185: a batch suggestion covers several files; the rest are filed in the first accepted topic (the lead file already moved).
	const firstTopic = out[0]?.topicId;
	if (firstTopic) {
		for (const mid of suggestion.materialIds ?? []) {
			if (mid === source.id) continue;
			const other = next.materials.find((m) => m.id === mid);
			if (other && other.scope.subjectId === subjectId) next = moveMaterial(next, mid, checkScope(next, { subjectId, topicId: firstTopic }));
		}
	}
	return { library: next, topics: out };
}

/** A topic can be a subtopic of `parentTopicId` only if the parent is a valid, shallow, non-descendant topic of the same subject. */
export function canSubtopicOf(lib: Library, topicId: string, parentTopicId: string): boolean {
	const parent = topicOf(lib, parentTopicId);
	const topic = topicOf(lib, topicId);
	if (!parent || !topic || parent.subjectId !== topic.subjectId) return false;
	if (parentTopicId === topicId) return false;
	// Reject a parent that is one of the topic's own descendants (would make a cycle).
	let ancestor: Topic | undefined = parent;
	const seen = new Set<string>();
	while (ancestor?.parentId && !seen.has(ancestor.parentId)) {
		if (ancestor.parentId === topicId) return false;
		seen.add(ancestor.parentId);
		ancestor = topicOf(lib, ancestor.parentId);
	}
	return topicDepth(lib, parentTopicId) < MAX_TOPIC_DEPTH;
}

/** One flat row of the subject/topic tree as the sidebar shows it: a real topic or an inline suggestion. */
export interface TopicTreeRow {
	kind: "topic" | "ghost";
	id: string;
	name: string;
	depth: number;
	parentId: string | null;
	chatCount: number;
	reason: string;
	linkTo?: LinkTarget;
	topicId?: string;
	suggestionId?: string;
}

/**
 * Ordered flat rows: real topics by `order` (depth-first), then that parent's ghosts by `createdAt`/id.
 * A ghost whose parent cannot be resolved in this subject sits at top level; depth is capped at 3.
 */
export function topicTreeRows(
	lib: Library,
	subjectId: string,
	suggestions: readonly Suggestion[] = lib.suggestions ?? [],
	chatCounts: ReadonlyMap<string, number> = new Map(),
): TopicTreeRow[] {
	const topics = topicsOf(lib, subjectId);
	const ghosts = [...suggestions]
		.filter((s) => lib.materials.find((m) => m.id === s.materialId)?.scope.subjectId === subjectId)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
		.flatMap((s) => s.topics.map((t, index) => ({ suggestion: s, topic: t, index })));
	const rows: TopicTreeRow[] = [];
	const walk = (parentId: string | null, depth: number) => {
		const here = Math.min(depth, 3);
		const children = topics.filter((t) => (t.parentId ?? null) === parentId);
		for (const topic of children) {
			rows.push({ kind: "topic", id: topic.id, name: topic.name, depth: here, parentId, chatCount: chatCounts.get(topic.id) ?? 0, reason: "", topicId: topic.id });
		}
		for (const { suggestion, topic, index } of ghosts) {
			const wanted = topic.parentTopicId;
			const parent = wanted && topicOf(lib, wanted)?.subjectId === subjectId ? wanted : null;
			if (parent !== parentId) continue;
			const file = lib.materials.find((m) => m.id === suggestion.materialId);
			rows.push({
				kind: "ghost",
				id: `${suggestion.id}:${index}`,
				name: topic.name,
				depth: here,
				parentId,
				chatCount: 0,
				reason: topic.summary?.trim() || `${file?.fileName ?? "file"} · pp. ${topic.pages.from}–${topic.pages.to}`,
				...(topic.linkTo ? { linkTo: topic.linkTo } : {}),
				suggestionId: suggestion.id,
			});
		}
		for (const topic of children) walk(topic.id, depth + 1);
	};
	walk(null, 0);
	return rows;
}

/** Sequentially accept every waiting suggestion (optionally of one subject); later accepts see the updated library. */
export function acceptAllSuggestions(lib: Library, subjectId?: string): { library: Library; topics: string[]; accepted: Accepted["topics"] } {
	let next = lib;
	const ids = (next.suggestions ?? []).filter((s) => !subjectId || suggestionsIn(next, subjectId).some((x) => x.id === s.id)).map((s) => s.id);
	const topics: string[] = [];
	const accepted: Accepted["topics"] = [];
	for (const id of ids) {
		if (!(next.suggestions ?? []).some((s) => s.id === id)) continue;
		const r = acceptSuggestion(next, id);
		next = r.library;
		topics.push(...r.topics.map((t) => t.topicId));
		accepted.push(...r.topics);
	}
	return { library: next, topics, accepted };
}

/** Sequentially dismiss every waiting suggestion (optionally of one subject). */
export function dismissAllSuggestions(lib: Library, subjectId?: string): { library: Library; count: number } {
	let next = lib;
	const ids = (next.suggestions ?? []).filter((s) => !subjectId || suggestionsIn(next, subjectId).some((x) => x.id === s.id)).map((s) => s.id);
	let count = 0;
	for (const id of ids) {
		if (!(next.suggestions ?? []).some((s) => s.id === id)) continue;
		next = dismissSuggestion(next, id);
		count++;
	}
	return { library: next, count };
}

/** Drop links to files that no longer exist and suggestions for them (run after any library change). */
export function tidyLibrary(lib: Library): Library {
	const files = new Set(lib.materials.map((m) => m.id));
	const prune = (ideas?: Idea[]) => ideas?.map((i) => ({ ...i, files: i.files.filter((f) => files.has(f.materialId)) }));
	const suggestions = (lib.suggestions ?? []).filter((s) => files.has(s.materialId) && lib.materials.find((m) => m.id === s.materialId)!.scope.topicId === undefined);
	const changed = suggestions.length !== (lib.suggestions ?? []).length
		|| lib.topics.some((t) => t.ideas?.some((i) => i.files.some((f) => !files.has(f.materialId))))
		|| lib.subjects.some((s) => s.ideas?.some((i) => i.files.some((f) => !files.has(f.materialId))));
	if (!changed) return lib;
	return {
		...lib,
		subjects: lib.subjects.map((s) => (s.ideas ? { ...s, ideas: prune(s.ideas) } : s)),
		topics: lib.topics.map((t) => (t.ideas ? { ...t, ideas: prune(t.ideas) } : t)),
		suggestions,
	};
}

/** Suggestions waiting in a subject, newest last. */
export const suggestionsIn = (lib: Library, subjectId: string): Suggestion[] =>
	(lib.suggestions ?? []).filter((s) => lib.materials.find((m) => m.id === s.materialId)?.scope.subjectId === subjectId);

// ── the learner's own edits ─────────────────────────────────────────────────────────────────────────────────────

type Target = { subjectId: string; topicId?: string };

/** Add an idea by hand (merged with an existing one of the same name). */
export function addIdea(lib: Library, target: Target, idea: { name: string; summary?: string }): Library {
	if (!clip(idea.name, 60)) throw new Error("An idea needs a name.");
	return setIdeas(lib, target, mergeIdeas(ideasOf(lib, target), [{ name: idea.name, summary: idea.summary }]));
}

/** Rename an idea or change its summary. */
export function editIdea(lib: Library, target: Target, id: string, patch: { name?: string; summary?: string }): Library {
	const ideas = ideasOf(lib, target);
	if (!ideas.some((i) => i.id === id)) throw new Error("That idea no longer exists.");
	const name = patch.name === undefined ? undefined : clip(patch.name, 60);
	if (name === "") throw new Error("An idea needs a name.");
	if (name && ideas.some((i) => i.id !== id && key(i.name) === key(name))) throw new Error("Another idea already has that name.");
	return setIdeas(lib, target, ideas.map((i) => (i.id === id ? { ...i, ...(name ? { name } : {}), ...(patch.summary !== undefined ? { summary: clip(patch.summary, 240) } : {}) } : i)));
}

export function removeIdea(lib: Library, target: Target, id: string): Library {
	const ideas = ideasOf(lib, target);
	if (!ideas.some((i) => i.id === id)) throw new Error("That idea no longer exists.");
	return setIdeas(lib, target, ideas.filter((i) => i.id !== id));
}

/**
 * Put a file into a topic chosen by the learner (an existing topic, or a new one by name). Its pending suggestion
 * goes; the file's ideas are then found for that topic in the background.
 */
export function assignMaterial(lib: Library, materialId: string, to: { topicId?: string; newTopicName?: string }): { library: Library; topicId: string; material: Material } {
	const source = lib.materials.find((m) => m.id === materialId);
	if (!source) throw new Error("That file no longer exists.");
	let next: Library = { ...lib, suggestions: (lib.suggestions ?? []).filter((s) => s.materialId !== materialId) };
	let topicId = to.topicId && topicOf(next, to.topicId)?.subjectId === source.scope.subjectId ? to.topicId : undefined;
	if (!topicId) {
		if (!clip(to.newTopicName, 80)) throw new Error("Choose a topic or type a new topic name.");
		const r = createTopic(next, source.scope.subjectId, to.newTopicName);
		next = r.library; topicId = r.topic.id;
	}
	next = moveMaterial(next, materialId, { subjectId: source.scope.subjectId, topicId });
	const material = next.materials.find((m) => m.sha256 === source.sha256 && m.scope.topicId === topicId)!;
	return { library: next, topicId, material };
}

/**
 * Add a file to another topic as well (an existing one, or a new one by name), keeping it where it is. Both places
 * share the one stored copy and its page memory; removing it from one topic leaves the other.
 */
export function linkMaterial(lib: Library, materialId: string, to: { topicId?: string; newTopicName?: string }): { library: Library; topicId: string; material: Material } {
	const source = lib.materials.find((m) => m.id === materialId);
	if (!source) throw new Error("That file no longer exists.");
	let next = lib;
	let topicId = to.topicId && topicOf(next, to.topicId)?.subjectId === source.scope.subjectId ? to.topicId : undefined;
	if (!topicId) {
		if (!clip(to.newTopicName, 80)) throw new Error("Choose a topic or type a new topic name.");
		const r = createTopic(next, source.scope.subjectId, to.newTopicName);
		next = r.library; topicId = r.topic.id;
	}
	if (next.materials.some((m) => m.sha256 === source.sha256 && m.scope.topicId === topicId)) throw new Error("That file is already in that topic.");
	const r = addMaterial(next, { sha256: source.sha256, fileName: source.fileName, pageCount: source.pageCount, bytes: source.bytes, scope: { subjectId: source.scope.subjectId, topicId }, ...(source.kind === "text" ? { kind: "text" as const } : {}), tags: tagsOf(source) });
	return { library: r.library, topicId, material: r.material };
}

/** The other topics (of the same subject) that hold the same file. */
export function otherTopicsOf(lib: Library, materialId: string): Array<{ topicId: string; name: string }> {
	const m = lib.materials.find((x) => x.id === materialId);
	if (!m) return [];
	return lib.materials
		.filter((x) => x.id !== m.id && x.sha256 === m.sha256 && x.scope.subjectId === m.scope.subjectId && x.scope.topicId && x.scope.topicId !== m.scope.topicId)
		.flatMap((x) => { const t = topicOf(lib, x.scope.topicId!); return t ? [{ topicId: t.id, name: t.name }] : []; });
}
