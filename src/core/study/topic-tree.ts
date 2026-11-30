/**
 * T160 — pure topic hierarchy. A topic may sit under one parent, at most three levels deep
 * (top level = depth 1). This module owns the tree rules and is browser-safe: no IO, no React.
 * The store migrates old libraries through `migrateTopicParents` on read; the service wraps
 * `validateMove` with its guard/change transaction. `topicsOf` stays deliberately flat —
 * callers that need ONE row per top-level topic use `topLevelTopicsOf` (model.ts).
 */
import { uniqueMaterialsByHash } from "./reading-totals.ts";
import type { Library, Material, Topic } from "./model.ts";

/** Top level is depth 1; a grandchild is the deepest allowed topic. */
export const MAX_TOPIC_DEPTH = 3;

/** "promote" (default) deletes one topic and moves its children/files up; "cascade" takes the whole branch. */
export type DeleteMode = "promote" | "cascade";

/** Old records have no field at all; blank ids are treated as top level. */
const parentOf = (topic: Topic): string | null =>
	typeof topic.parentId === "string" && topic.parentId.length > 0 ? topic.parentId : null;

const sameName = (a: string, b: string): boolean => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

const byId = (lib: Library): Map<string, Topic> => new Map(lib.topics.map((t) => [t.id, t]));

/** Direct children of one parent (`null` = every top-level topic), in order then name. */
export function childrenOf(lib: Library, parentId: string | null): Topic[] {
	return lib.topics
		.filter((t) => parentOf(t) === parentId)
		.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/** 1-based depth, stopping at a missing parent or a cycle (never loops forever). */
export function topicDepth(lib: Library, topicId: string): number {
	const topics = byId(lib);
	if (!topics.has(topicId)) return 1;
	let current = topicId;
	let depth = 1;
	const seen = new Set<string>([topicId]);
	let pid = parentOf(topics.get(current)!);
	while (pid && !seen.has(pid)) {
		const parent = topics.get(pid);
		if (!parent) break;
		seen.add(pid);
		current = pid;
		depth++;
		pid = parentOf(parent);
	}
	return depth;
}

/** Everything strictly below a topic, breadth-first; the id itself is excluded, cycles cannot repeat a node. */
export function descendantTopicIds(lib: Library, topicId: string): string[] {
	const topics = byId(lib);
	if (!topics.has(topicId)) return [];
	const children = new Map<string, Topic[]>();
	for (const topic of lib.topics) {
		const pid = parentOf(topic);
		if (pid) children.set(pid, [...(children.get(pid) ?? []), topic]);
	}
	for (const list of children.values()) list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
	const out: string[] = [];
	const seen = new Set<string>([topicId]);
	let frontier = [topicId];
	while (frontier.length) {
		const next: string[] = [];
		for (const id of frontier) {
			for (const child of children.get(id) ?? []) {
				if (seen.has(child.id)) continue;
				seen.add(child.id);
				out.push(child.id);
				next.push(child.id);
			}
		}
		frontier = next;
	}
	return out;
}

/** Height of the branch rooted here, counting the root: a leaf is 1, root+child is 2. Cycle-safe. */
function branchHeight(lib: Library, topicId: string): number {
	const seen = new Set<string>([topicId]);
	const walk = (id: string): number => {
		let below = 0;
		for (const child of childrenOf(lib, id)) {
			if (seen.has(child.id)) continue;
			seen.add(child.id);
			below = Math.max(below, walk(child.id));
		}
		return 1 + below;
	};
	return walk(topicId);
}

/**
 * Error message (or null when the move is safe). Refuses an unknown or foreign parent, a self-parent,
 * a cycle (the parent is this topic or one of its descendants), a branch that would end up deeper than
 * MAX_TOPIC_DEPTH, and a sibling with the same case-insensitive name under the target parent.
 * `parentId: null` means "move to top level".
 */
export function validateMove(lib: Library, topicId: string, parentId: string | null): string | null {
	const topics = byId(lib);
	const topic = topics.get(topicId);
	if (!topic) return "That topic no longer exists.";
	const height = branchHeight(lib, topicId);
	const siblings = (parent: string | null) => childrenOf(lib, parent).filter((t) => t.id !== topicId);

	if (parentId === null) {
		if (height > MAX_TOPIC_DEPTH) return `A topic branch can be at most ${MAX_TOPIC_DEPTH} levels deep.`;
		if (siblings(null).some((t) => sameName(t.name, topic.name))) return "A topic with that name already exists here.";
		return null;
	}
	const parent = topics.get(parentId);
	if (!parent) return "That topic no longer exists.";
	if (parent.subjectId !== topic.subjectId) return "That topic belongs to another subject.";
	if (parentId === topic.id) return "A topic cannot be its own parent.";
	if (descendantTopicIds(lib, topicId).includes(parentId)) return "A topic cannot move under its own subtopic.";
	if (topicDepth(lib, parentId) + height > MAX_TOPIC_DEPTH) return `A topic branch can be at most ${MAX_TOPIC_DEPTH} levels deep.`;
	if (siblings(parentId).some((t) => sameName(t.name, topic.name))) return "A topic with that name already exists here.";
	return null;
}

/** Depth from a mutable parent map, cycle-safe (used while migrating before the library is normalised). */
function depthIn(parents: ReadonlyMap<string, string | null>, id: string): number {
	let current = id;
	let depth = 1;
	const seen = new Set<string>([id]);
	let pid = parents.get(current) ?? null;
	while (pid && !seen.has(pid) && parents.has(pid)) {
		seen.add(pid);
		current = pid;
		depth++;
		pid = parents.get(current) ?? null;
	}
	return depth;
}

/**
 * Normalise topics read from disk: a missing `parentId` becomes null, a dangling or foreign parent
 * becomes null, the topic where a cycle closes is unparented, and anything deeper than MAX_TOPIC_DEPTH
 * is reparented to its grandparent until it fits. Deterministic (library order), idempotent, and it
 * never touches `Library.version`. Other library fields are passed through untouched.
 */
export function migrateTopicParents(lib: Library): Library {
	const topics = byId(lib);
	const parents = new Map<string, string | null>();
	const normalized: Topic[] = lib.topics.map((t) => {
		const raw = (t as Partial<Topic>).parentId;
		const pid = typeof raw === "string" && raw.length > 0 ? raw : null;
		const parent = pid ? topics.get(pid) : undefined;
		const valid = parent && parent.subjectId === t.subjectId ? pid : null;
		parents.set(t.id, valid);
		return { ...t, parentId: valid };
	});
	const setParent = (id: string, pid: string | null) => {
		parents.set(id, pid);
		const i = normalized.findIndex((t) => t.id === id);
		if (i >= 0) normalized[i] = { ...normalized[i]!, parentId: pid };
	};

	// Break cycles from the first topic in library order; the closing node loses its parent.
	for (const topic of normalized) {
		const seen = new Set<string>([topic.id]);
		let current = topic.id;
		let pid = parents.get(current) ?? null;
		while (pid) {
			if (seen.has(pid)) { setParent(current, null); break; }
			seen.add(pid);
			current = pid;
			pid = parents.get(current) ?? null;
		}
	}
	// Clamp depth: each pass moves an offending topic up by one level, so this terminates.
	let changed = true;
	while (changed) {
		changed = false;
		for (const topic of normalized) {
			if (depthIn(parents, topic.id) <= MAX_TOPIC_DEPTH) continue;
			const parent = parents.get(topic.id) ?? null;
			setParent(topic.id, parent ? (parents.get(parent) ?? null) : null);
			changed = true;
		}
	}
	return { ...lib, topics: normalized };
}

/** The topic itself plus its descendants, their names, and the branch's files deduped by hash (largest page count wins). */
export function topicBranch(lib: Library, topicId: string): { topicIds: string[]; names: string[]; materials: Material[] } {
	const topics = byId(lib);
	if (!topics.has(topicId)) return { topicIds: [], names: [], materials: [] };
	const topicIds = [topicId, ...descendantTopicIds(lib, topicId)].filter((id) => topics.has(id));
	const names = topicIds.map((id) => topics.get(id)!.name);
	const files = lib.materials.filter((m) => m.scope.topicId && topicIds.includes(m.scope.topicId));
	return { topicIds, names, materials: uniqueMaterialsByHash(files) };
}
