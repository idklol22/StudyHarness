/**
 * The Study library (Study overhaul, owner 2026-11-19): SUBJECTS contain TOPICS; PDFs ("materials")
 * are uploaded at subject level (subject-wide context) or topic level (topic-wide context); every
 * chat lives in a subject or a topic of one. Subjects and topics are user-defined and can be created
 * ahead of time or on the spot.
 *
 * Pure: no IO. The store (src/store/study.ts) persists a `Library` and the managed PDF copies; this
 * module owns the rules:
 *   - names are unique (case-insensitively) within their parent;
 *   - a material is a managed copy of a file identified by its SHA-256; adding the same file again to
 *     the same scope is a no-op, and to another scope shares the one stored copy;
 *   - deleting a subject/topic cascades and reports which stored copies became unreferenced, so the
 *     store can remove them (never keep redundant PDFs).
 *
 * Each subject and topic carries a `context` document: a compact running summary kept by the context
 * keeper (see context.ts), injected into chats instead of raw material.
 */
import { readFocus, type StudyFocus } from "./chat-filter.ts";
import { applyMaterialTags, type MaterialKind, type MaterialRole, type MaterialTags } from "./material-role.ts";
import type { LinkTarget, StudyLink } from "./links.ts";
import { uniqueMaterialsByHash } from "./reading-totals.ts";
import { MAX_TOPIC_DEPTH, descendantTopicIds, topicDepth, type DeleteMode } from "./topic-tree.ts";

export interface StudyScope {
	subjectId: string;
	/** Absent = subject-wide. */
	topicId?: string;
}

export interface Subject {
	id: string;
	name: string;
	createdAt: string;
	/** Compact running context for the whole subject (maintained by the context keeper). */
	context: string;
	contextUpdatedAt?: string;
	/** Ideas from subject-wide files and chats (see ideas.ts). */
	ideas?: Idea[];
	/** Broad field of study (fields.ts): places related subjects near each other in the 3D graph. */
	field?: string;
	/** The learner's colour for this subject (a hue in degrees); absent = picked automatically. */
	color?: number;
	/** Optional instructor name, entered by hand and shown in lists, search and chat context. */
	instructor?: string;
	/** T184: hidden subjects (and their topic nodes) stay out of the 3D map; absent/legacy = visible. */
	hiddenInMap?: boolean;
}

export interface Topic {
	id: string;
	subjectId: string;
	name: string;
	/** Null = top level. Subtopics are at most three levels deep (see topic-tree.ts). */
	parentId: string | null;
	order: number;
	createdAt: string;
	/** Compact running context for this topic. */
	context: string;
	contextUpdatedAt?: string;
	/** The key ideas this topic covers, each linked to the files (pages) and chats about it (see ideas.ts). */
	ideas?: Idea[];
	/** 02-T161: the idea id this topic was promoted from (its files/notes/cards came along). */
	promotedFrom?: string;
}

/** A key idea of a topic or subject, linked to where it is covered. */
export interface Idea {
	id: string;
	name: string;
	summary: string;
	files: Array<{ materialId: string; pages?: string }>;
	chats: string[];
}

/** Topics suggested for a file just added to a subject; the learner accepts or dismisses them. */
export interface SuggestedTopic {
	name: string;
	/** An existing topic this matches (accepting adds to it instead of creating one). */
	topicId?: string;
	/** 02-T161: create this topic under here (same subject, room below it); a stale id falls back to top level on accept. */
	parentTopicId?: string;
	pages: { from: number; to: number };
	summary: string;
	ideas: Array<{ name: string; summary: string; pages?: string }>;
	/** "Same" concept elsewhere in the library, resolved against ANY subject. */
	linkTo?: LinkTarget;
	/** T185: only reference material proposed this topic (it is still created on accept, as reference-only). */
	referenceOnly?: boolean;
}
export interface Suggestion { id: string; materialId: string; createdAt: string; topics: SuggestedTopic[]; /** T185: one merged suggestion for a whole upload batch. */ batchId?: string; materialIds?: string[] }

/** T159: outcome of a file's background topic digest, so failures can be retried in the UI. */
export interface MaterialDigest {
	status: "pending" | "done" | "failed";
	at: string;
	/** The model/fallback error, when the topic finder had to fall back or failed. */
	error?: string;
}

/** One uploaded PDF, attached to a scope. `sha256` names the managed copy and its page memory. */
export interface Material {
	id: string;
	sha256: string;
	fileName: string;
	pageCount: number;
	bytes: number;
	scope: StudyScope;
	addedAt: string;
	/** "text" = a markdown/plain-text file split into virtual pages (no page images); absent = PDF. */
	kind?: "text" | MaterialKind;
	/** T185 tags; absent on older files, which read as core (see material-role.ts). */
	role?: MaterialRole;
	sourceLabel?: string;
	year?: number;
	batchId?: string;
	note?: string;
	/** Lecture metadata, guessed on upload and editable by the learner; absent on older files. */
	meta?: { lecture?: number; date?: string /* YYYY-MM-DD */; kind?: "slides" | "handwritten" | "assignment" | "other"; title?: string; /** Set on notes handed over by the Planner or migrated from a rich notebook (read-only here). */ source?: "planner" | "notes"; /** Planner notes: was the task finished when the note was sent? */ finished?: boolean; /** Rich notebook this note was migrated from (source: "notes"). */ notebookId?: string };
	/** The part of the file this scope uses (a file shared by two topics covers different pages in each). */
	pages?: { from: number; to: number };
	/** T159: last background topic-digest outcome; absent on files added before the status existed. */
	digest?: MaterialDigest;
	/**
	 * Legacy metadata of a filed image/audio material: stored on materials created
	 * by the removed Phone feature so their subject-scoped media links keep working.
	 * New materials no longer set it.
	 */
	phone?: { mime: string; durationSec?: number; messageId: string; sentAt: string; transcript?: string };
}

/** A dated to-do owned by the Harness for now (a Planner app will sync them later). */
export interface Deadline {
	id: string;
	subjectId: string;
	/** Absent = subject-wide. */
	topicId?: string;
	title: string;
	/** ISO date or datetime. */
	due: string;
	kind: "assignment" | "exam" | "quiz" | "other";
	done?: boolean;
	/** Extra detail, e.g. the syllabus an exam covers (set when a Planner note announced it). */
	notes?: string;
}

export interface Library {
	version: 1;
	subjects: Subject[];
	topics: Topic[];
	materials: Material[];
	/** Topic suggestions waiting for the learner. */
	suggestions?: Suggestion[];
	/** Deadlines of subjects (and, optionally, their topics). */
	deadlines?: Deadline[];
	/** Cross-topic concept links (see links.ts). */
	links?: StudyLink[];
	/** 02-T161: a promoted idea id → its new topic id, so old links keep working. */
	ideaRedirects?: Record<string, string>;
}

export const emptyLibrary = (): Library => ({ version: 1, subjects: [], topics: [], materials: [] });

export const NAME_MAX = 120;
export const SHA256 = /^[a-f0-9]{64}$/;

const fail = (message: string): never => { throw new Error(message); };

/** A trimmed, single-line, bounded name. */
export function cleanName(value: unknown, label = "Name"): string {
	if (typeof value !== "string") return fail(`${label} must be text.`);
	const name = value.replace(/\s+/g, " ").trim();
	if (!name) return fail(`${label} must not be empty.`);
	if (name.length > NAME_MAX) return fail(`${label} is at most ${NAME_MAX} characters.`);
	return name;
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

export const subjectOf = (lib: Library, id: string): Subject | undefined => lib.subjects.find((s) => s.id === id);
export const topicOf = (lib: Library, id: string): Topic | undefined => lib.topics.find((t) => t.id === id);
export const topicsOf = (lib: Library, subjectId: string): Topic[] =>
	lib.topics.filter((t) => t.subjectId === subjectId).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
/** The subject's top-level topics only; subtopics are folded into their parent's tile/list. */
export const topLevelTopicsOf = (lib: Library, subjectId: string): Topic[] =>
	topicsOf(lib, subjectId).filter((t) => (t.parentId ?? null) === null);
export const materialsIn = (lib: Library, scope: StudyScope): Material[] =>
	lib.materials.filter((m) => m.scope.subjectId === scope.subjectId && (m.scope.topicId ?? null) === (scope.topicId ?? null));

/**
 * Everything a scope holds, rolled up: a topic's own files PLUS every descendant's, deduped by hash
 * (largest page count wins, so a shared file is never counted twice); a subject's own files PLUS every
 * topic's. `materialsIn` still reads the exact scope only.
 * (Owner: whatever appears in a subtopic also appears in its parent's, and in the subject's files.)
 */
export const materialsUnder = (lib: Library, scope: StudyScope): Material[] => {
	if (!scope.topicId) return lib.materials.filter((m) => m.scope.subjectId === scope.subjectId);
	const ids = new Set([scope.topicId, ...descendantTopicIds(lib, scope.topicId)]);
	return uniqueMaterialsByHash(lib.materials.filter((m) => m.scope.topicId && ids.has(m.scope.topicId)));
};

/** Where a material lives, for labels: the topic's name, or "" for a subject-wide file. */
export const materialTopicName = (lib: Library, m: Material): string => (m.scope.topicId ? topicOf(lib, m.scope.topicId)?.name ?? "" : "");

/** The scope must exist (a topic must belong to the named subject). */
export function checkScope(lib: Library, scope: StudyScope): StudyScope {
	if (!subjectOf(lib, scope.subjectId)) fail("That subject no longer exists.");
	if (scope.topicId !== undefined) {
		const topic = topicOf(lib, scope.topicId);
		if (!topic) fail("That topic no longer exists.");
		if (topic?.subjectId !== scope.subjectId) fail("That topic belongs to another subject.");
	}
	return scope.topicId === undefined ? { subjectId: scope.subjectId } : { subjectId: scope.subjectId, topicId: scope.topicId };
}

export interface Fresh { id: string; at: string }
const fresh = (prefix: string, make?: () => Fresh): Fresh => make?.() ?? { id: `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`, at: new Date().toISOString() };

/** Create a subject, or return the existing one with this name (so "create on the spot" is idempotent). */
export function createSubject(lib: Library, name: unknown, make?: () => Fresh): { library: Library; subject: Subject; created: boolean } {
	const clean = cleanName(name, "Subject name");
	const existing = lib.subjects.find((s) => same(s.name, clean));
	if (existing) return { library: lib, subject: existing, created: false };
	const f = fresh("sub", make);
	const subject: Subject = { id: f.id, name: clean, createdAt: f.at, context: "" };
	return { library: { ...lib, subjects: [...lib.subjects, subject] }, subject, created: true };
}

/**
 * Create a topic under `parentId` (omitted/null = top level, as before). The parent must exist in this
 * subject and a new child may not exceed MAX_TOPIC_DEPTH. Top-level create-on-the-spot stays idempotent;
 * under a parent a same-name sibling is refused, exactly as `validateMove` refuses it.
 */
export function createTopic(lib: Library, subjectId: string, name: unknown, parentId?: string | null, make?: () => Fresh): { library: Library; topic: Topic; created: boolean } {
	if (!subjectOf(lib, subjectId)) fail("That subject no longer exists.");
	const clean = cleanName(name, "Topic name");
	let target: string | null = null;
	if (parentId !== undefined && parentId !== null) {
		const parent = topicOf(lib, parentId) ?? fail("That topic no longer exists.");
		if (parent.subjectId !== subjectId) fail("That topic belongs to another subject.");
		if (topicDepth(lib, parentId) >= MAX_TOPIC_DEPTH) fail(`A topic can be at most ${MAX_TOPIC_DEPTH} levels deep.`);
		target = parentId;
	}
	const existing = lib.topics.find((t) => t.subjectId === subjectId && (t.parentId ?? null) === target && same(t.name, clean));
	if (existing) {
		if (target !== null) fail("A topic with that name already exists here.");
		return { library: lib, topic: existing, created: false };
	}
	const f = fresh("top", make);
	const order = Math.max(-1, ...lib.topics.filter((t) => t.subjectId === subjectId).map((t) => t.order)) + 1;
	const topic: Topic = { id: f.id, subjectId, name: clean, parentId: target, order, createdAt: f.at, context: "" };
	return { library: { ...lib, topics: [...lib.topics, topic] }, topic, created: true };
}

export function renameSubject(lib: Library, id: string, name: unknown): Library {
	const clean = cleanName(name, "Subject name");
	if (!subjectOf(lib, id)) fail("That subject no longer exists.");
	if (lib.subjects.some((s) => s.id !== id && same(s.name, clean))) fail("Another subject already has that name.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id === id ? { ...s, name: clean } : s)) };
}

export function renameTopic(lib: Library, id: string, name: unknown): Library {
	const clean = cleanName(name, "Topic name");
	const topic = topicOf(lib, id) ?? fail("That topic no longer exists.");
	// Names are unique among siblings, not across the whole subject: the same name may live in another branch.
	if (lib.topics.some((t) => t.id !== id && t.subjectId === topic.subjectId && (t.parentId ?? null) === (topic.parentId ?? null) && same(t.name, clean))) fail("Another topic in this subject already has that name.");
	return { ...lib, topics: lib.topics.map((t) => (t.id === id ? { ...t, name: clean } : t)) };
}

/** Store the maintained context document of a subject or topic. */
export function setContext(lib: Library, target: { subjectId: string; topicId?: string }, context: string, at = new Date().toISOString()): Library {
	const text = String(context);
	if (target.topicId !== undefined) {
		if (!topicOf(lib, target.topicId)) fail("That topic no longer exists.");
		return { ...lib, topics: lib.topics.map((t) => (t.id === target.topicId ? { ...t, context: text, contextUpdatedAt: at } : t)) };
	}
	if (!subjectOf(lib, target.subjectId)) fail("That subject no longer exists.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id === target.subjectId ? { ...s, context: text, contextUpdatedAt: at } : s)) };
}

/** SHA-256 hashes still referenced by any material. */
export const referencedHashes = (lib: Library): Set<string> => new Set(lib.materials.map((m) => m.sha256));

export interface Removal { library: Library; /** Stored copies no material references any more: delete these files and their page memory. */ orphaned: string[] }
function reclaim(before: Library, after: Library): Removal {
	const kept = referencedHashes(after);
	return { library: after, orphaned: [...referencedHashes(before)].filter((h) => !kept.has(h)) };
}

/** Delete a subject with its topics, materials and deadlines; reports now-unreferenced stored copies. */
export function deleteSubject(lib: Library, id: string): Removal {
	if (!subjectOf(lib, id)) fail("That subject no longer exists.");
	const topicIds = new Set(lib.topics.filter((t) => t.subjectId === id).map((t) => t.id));
	return reclaim(lib, {
		...lib,
		subjects: lib.subjects.filter((s) => s.id !== id),
		topics: lib.topics.filter((t) => t.subjectId !== id),
		materials: lib.materials.filter((m) => m.scope.subjectId !== id),
		...(lib.deadlines ? { deadlines: lib.deadlines.filter((d) => d.subjectId !== id && !(d.topicId && topicIds.has(d.topicId))) } : {}),
	});
}

/**
 * Case-insensitively unique sibling name, using the same ` (2)`, ` (3)`… convention as note files.
 * Promote-delete uses it so reparenting can never leave two same-name siblings under one parent —
 * exactly the invariant `createTopic` and `validateMove` enforce.
 */
function uniqueSiblingName(name: string, used: string[]): string {
	if (!used.some((other) => same(other, name))) return name;
	const stem = name.slice(0, NAME_MAX);
	for (let n = 2; ; n++) {
		const suffix = ` (${n})`;
		const candidate = `${stem.slice(0, NAME_MAX - suffix.length).trimEnd()}${suffix}`;
		if (!used.some((other) => same(other, candidate))) return candidate;
	}
}

/**
 * Delete a topic. "promote" (default) removes only that topic: its direct children are reparented to
 * its parent, its files move to the parent's scope (or subject-wide), and its deadlines follow — nothing
 * is orphaned. "cascade" removes the topic and every descendant with their files and deadlines; the
 * service closes over both with `dropScopeDocs` for notes/cards. Stored hashes no longer referenced are
 * reported in `orphaned` in both modes.
 */
export function deleteTopic(lib: Library, id: string, mode: DeleteMode = "promote"): Removal {
	const topic = topicOf(lib, id) ?? fail("That topic no longer exists.");
	if (mode === "cascade") {
		const ids = new Set([id, ...descendantTopicIds(lib, id)]);
		return reclaim(lib, {
			...lib,
			topics: lib.topics.filter((t) => !ids.has(t.id)),
			materials: lib.materials.filter((m) => !(m.scope.topicId && ids.has(m.scope.topicId))),
			...(lib.deadlines ? { deadlines: lib.deadlines.filter((d) => !(d.topicId && ids.has(d.topicId))) } : {}),
		});
	}
	const parentId = topic.parentId ?? null;
	const childIds = new Set(lib.topics.filter((t) => (t.parentId ?? null) === id).map((t) => t.id));
	// Reparent through the same sibling-name check create/move use: the target parent's existing children
	// keep their names, and a colliding child gets a unique suffix instead of creating a duplicate sibling.
	const usedNames = lib.topics.filter((t) => t.subjectId === topic.subjectId && (t.parentId ?? null) === parentId && t.id !== id).map((t) => t.name);
	const renames = new Map<string, string>();
	for (const child of lib.topics.filter((t) => childIds.has(t.id))) {
		const unique = uniqueSiblingName(child.name, usedNames);
		usedNames.push(unique);
		if (unique !== child.name) renames.set(child.id, unique);
	}
	let next: Library = {
		...lib,
		topics: lib.topics.filter((t) => t.id !== id).map((t) => childIds.has(t.id)
			? { ...t, parentId, name: renames.get(t.id) ?? t.name }
			: t),
	};
	const targetScope: StudyScope = parentId ? { subjectId: topic.subjectId, topicId: parentId } : { subjectId: topic.subjectId };
	// Promote each file to the target scope. A non-note file already there with the same hash stays a single
	// reference — the copy with the larger page count wins (the roll-up rule); notes keep their own identity.
	for (const m of lib.materials.filter((m) => (m.scope.topicId ?? null) === id)) {
		const isNote = m.kind === "text" && /\.md$/i.test(m.fileName);
		const clash = isNote ? undefined : next.materials.find((x) =>
			x.id !== m.id && x.sha256 === m.sha256 && x.scope.subjectId === targetScope.subjectId && (x.scope.topicId ?? null) === (targetScope.topicId ?? null));
		if (!clash) {
			next = { ...next, materials: next.materials.map((x) => (x.id === m.id ? { ...x, scope: targetScope } : x)) };
		} else if (m.pageCount > clash.pageCount) {
			next = { ...next, materials: next.materials.filter((x) => x.id !== clash.id).map((x) => (x.id === m.id ? { ...x, scope: targetScope } : x)) };
		} else {
			next = { ...next, materials: next.materials.filter((x) => x.id !== m.id) };
		}
	}
	if (lib.deadlines) {
		next = {
			...next,
			deadlines: lib.deadlines.map((d) => {
				if ((d.topicId ?? null) !== id) return d;
				return parentId ? { ...d, topicId: parentId } : (({ topicId: _drop, ...rest }) => rest)(d);
			}),
		};
	}
	return reclaim(lib, next);
}

export interface NewMaterial { sha256: string; fileName: string; pageCount: number; bytes: number; scope: StudyScope; kind?: "text"; tags?: Partial<MaterialTags> }

/**
 * Attach a file to a scope. The same file (same hash) in the same scope is returned as is; in a different
 * scope it gets its own reference but shares the single stored copy (`shared` says the copy already existed).
 */
export function addMaterial(lib: Library, input: NewMaterial, make?: () => Fresh): { library: Library; material: Material; created: boolean; shared: boolean } {
	if (!SHA256.test(input.sha256)) fail("Invalid file hash.");
	const scope = checkScope(lib, input.scope);
	const fileName = cleanName(input.fileName.replace(/^.*[\\/]/, ""), "File name");
	if (!Number.isInteger(input.pageCount) || input.pageCount < 1) fail("The PDF has no pages.");
	// Notes are identified by name + scope, NEVER by content hash. Hashing a
	// note would make a different name with the same text silently re-point a
	// tile to (and later rename) an unrelated existing note; a hash is only a
	// storage identity for uploaded files. The service generates a unique name
	// for a name+scope collision (warn/suffix), so every note here is new.
	const isNote = input.kind === "text" && /\.md$/i.test(fileName);
	const existing = isNote ? undefined : lib.materials.find((m) => m.sha256 === input.sha256 && m.scope.subjectId === scope.subjectId && (m.scope.topicId ?? null) === (scope.topicId ?? null));
	if (existing) return { library: lib, material: existing, created: false, shared: true };
	const shared = lib.materials.some((m) => m.sha256 === input.sha256);
	const f = fresh("mat", make);
	const base: Material = { id: f.id, sha256: input.sha256, fileName, pageCount: input.pageCount, bytes: input.bytes, scope, addedAt: f.at, ...(input.kind ? { kind: input.kind } : {}) };
	const material = input.tags ? applyMaterialTags(base, input.tags) : base;
	return { library: { ...lib, materials: [...lib.materials, material] }, material, created: true, shared };
}

/** Save (or, with an empty patch, clear) a material's lecture details. */
export function setMaterialMeta(lib: Library, id: string, meta: Material["meta"]): Library {
	if (!lib.materials.some((m) => m.id === id)) fail("That file no longer exists.");
	const keep = meta && Object.values(meta).some((v) => v !== undefined) ? meta : undefined;
	return { ...lib, materials: lib.materials.map((m) => {
		if (m.id !== id) return m;
		return keep ? { ...m, meta: keep } : (({ meta: _drop, ...rest }) => rest)(m);
	}) };
}

/** Remove one material reference; the stored copy goes only when nothing else references it. */
export function removeMaterial(lib: Library, id: string): Removal {
	if (!lib.materials.some((m) => m.id === id)) fail("That file no longer exists.");
	return reclaim(lib, { ...lib, materials: lib.materials.filter((m) => m.id !== id) });
}

/** Move a material to another scope (e.g. a topic file promoted to subject-wide). */
export function moveMaterial(lib: Library, id: string, scope: StudyScope): Library {
	const target = checkScope(lib, scope);
	const material = lib.materials.find((m) => m.id === id) ?? fail("That file no longer exists.");
	const isNote = material.kind === "text" && /\.md$/i.test(material.fileName);
	if (!isNote && lib.materials.some((m) => m.id !== id && m.sha256 === material.sha256 && m.scope.subjectId === target.subjectId && (m.scope.topicId ?? null) === (target.topicId ?? null))) {
		// The same file is already in the target: drop this duplicate reference.
		return { ...lib, materials: lib.materials.filter((m) => m.id !== id) };
	}
	return { ...lib, materials: lib.materials.map((m) => (m.id === id ? { ...m, scope: target } : m)) };
}

/** A chat's place in the library, chosen when it starts. New writes use `topicIds`; `topicId` is read for
 *  chats saved before several topics per chat existed and is also written alongside a single selected id. */
export interface ChatPlacement {
	subjectId: string;
	/** Legacy single-topic read (kept in sync on single-topic writes). */
	topicId?: string;
	/** All topics this chat draws on. Empty/absent means the whole subject. */
	topicIds?: string[];
	/** "scratch" = lesson-first from the material/topic; "check" = probe what the learner knows first. */
	startMode: "scratch" | "check";
	/** T185: which of the learner's material this chat may use; absent = default (core first, reference when useful). */
	focus?: StudyFocus;
}

type PlacementTopics = Pick<ChatPlacement, "topicId" | "topicIds">;

/** The selected topic ids, newest shape first with the legacy single id as a fallback. Deduped, order preserved. */
export function placementTopicIds(p: PlacementTopics): string[] {
	const raw = Array.isArray(p.topicIds) ? p.topicIds : p.topicId ? [p.topicId] : [];
	return [...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/** Only ids that exist under this subject. Reads from old records tolerate a deleted topic; writes do not. */
export function selectedTopicIds(lib: Library, p: { subjectId: string } & PlacementTopics): string[] {
	return placementTopicIds(p).filter((id) => topicOf(lib, id)?.subjectId === p.subjectId);
}

/** The tag shape shared by chat records and the pure map/grouping inputs. */
export interface ChatTopicTags {
	topicIds?: string[];
	topics?: string[];
}

/**
 * Resolve a chat's tag topics against the library: valid ids first, then
 * case-insensitive `topics` name matches (old records had names only). Deduped by
 * id and returned in library topic order; unknown ids and free-text names with
 * no Study topic are ignored, never created.
 */
export function taggedTopicIds(library: Library, tags: ChatTopicTags | undefined): Array<{ id: string; name: string }> {
	if (!tags) return [];
	const ids = new Set((Array.isArray(tags.topicIds) ? tags.topicIds : []).filter((id): id is string => typeof id === "string" && id.length > 0));
	const names = new Set((Array.isArray(tags.topics) ? tags.topics : []).filter((name): name is string => typeof name === "string" && name.trim().length > 0).map((name) => name.trim().toLowerCase()));
	return library.topics
		.filter((topic) => ids.has(topic.id) || names.has(topic.name.toLowerCase()))
		.map(({ id, name }) => ({ id, name }));
}

/** The single physical scope a chat writes into. Several topics read as a union but write subject-wide. */
export function placementWriteScope(p: { subjectId: string } & PlacementTopics): StudyScope {
	const ids = placementTopicIds(p);
	return ids.length === 1 ? { subjectId: p.subjectId, topicId: ids[0] } : { subjectId: p.subjectId };
}

/** Whether a chat's selected topics include `topicId` (old `topicId` chats included). */
export function placementIncludesTopic(p: PlacementTopics, topicId: string): boolean {
	return placementTopicIds(p).includes(topicId);
}

/** The label of a placement: `Subject`, `Subject › Topic`, or `Subject › 3 topics`. */
export function placementScopeLabel(lib: Library, p: { subjectId: string } & PlacementTopics): string {
	const subject = subjectOf(lib, p.subjectId)?.name ?? "";
	const names = selectedTopicIds(lib, p).map((id) => topicOf(lib, id)!.name);
	const scope = names.length === 0 ? subject : names.length === 1 ? `${subject} › ${names[0]}` : `${subject} › ${names.length} topics`;
	return scope.trim();
}

/** Validate a placement against the library (stale ids refuse, never guess). */
export function checkPlacement(lib: Library, raw: unknown): ChatPlacement {
	const r = (raw ?? {}) as Partial<ChatPlacement>;
	if (typeof r.subjectId !== "string") return fail("Choose a subject for this chat.");
	if (!subjectOf(lib, r.subjectId)) fail("That subject no longer exists.");
	if (r.topicIds !== undefined && !Array.isArray(r.topicIds)) return fail("Topics must be a list.");
	// Validate every id in both shapes: a stale or wrong-subject id in an old or new field refuses the write.
	const given: unknown[] = [...(Array.isArray(r.topicIds) ? r.topicIds : []), ...(r.topicId ? [r.topicId] : [])];
	for (const rawId of given) {
		const topicId: string = typeof rawId === "string" && rawId ? rawId : fail("A topic id must be text.");
		checkScope(lib, { subjectId: r.subjectId, topicId });
	}
	const ids = placementTopicIds(r);
	// No upfront choice any more: a chat that does not say how to start simply starts teaching.
	return {
		subjectId: r.subjectId,
		...(ids.length ? { topicIds: ids, ...(ids.length === 1 ? { topicId: ids[0] } : {}) } : {}),
		startMode: r.startMode === "check" ? "check" : "scratch",
		...(r.focus ? { focus: readFocus(r.focus) } : {}),
	};
}

/**
 * The other topics of the subject whose context may inform this chat (owner: a topic can draw on the subject
 * and on neighbouring topics; a subject holds what all its topics know). Topics with nothing recorded are
 * skipped; each context is shortened to `each` characters so neighbours never crowd out the chat's own layer.
 */
export function relatedContexts(lib: Library, placement: Pick<ChatPlacement, "subjectId" | "topicId" | "topicIds">, each = 700): Array<{ name: string; context: string; id: string }> {
	const chosen = new Set(selectedTopicIds(lib, placement));
	return topicsOf(lib, placement.subjectId)
		.filter((t) => !chosen.has(t.id) && t.context.trim())
		.map((t) => ({ id: t.id, name: t.name, context: t.context.trim().length > each ? t.context.trim().slice(0, each).trimEnd() + "…" : t.context.trim() }));
}

/** The scopes whose context applies to a chat placed at `placement`: every selected topic, then the subject once. */
export function contextScopes(lib: Library, placement: Pick<ChatPlacement, "subjectId" | "topicId" | "topicIds">): Array<{ level: "topic" | "subject"; name: string; context: string; id: string }> {
	const out: Array<{ level: "topic" | "subject"; name: string; context: string; id: string }> = [];
	const chosen = new Set(selectedTopicIds(lib, placement));
	for (const topic of topicsOf(lib, placement.subjectId)) {
		if (chosen.has(topic.id)) out.push({ level: "topic", name: topic.name, context: topic.context, id: topic.id });
	}
	const subject = subjectOf(lib, placement.subjectId);
	if (subject) out.push({ level: "subject", name: subject.name, context: subject.context, id: subject.id });
	return out;
}

/** Record a subject's broad field (fields.ts). */
export function setField(lib: Library, subjectId: string, field: string): Library {
	if (!subjectOf(lib, subjectId)) fail("That subject no longer exists.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id === subjectId ? { ...s, field } : s)) };
}

/** A subject is hidden from the 3D map only when the stored flag is exactly `true` (never a truthy string). */
export const isHiddenInMap = (subject: Pick<Subject, "hiddenInMap">): boolean => subject.hiddenInMap === true;

/** Set (or clear, with null/"") the optional instructor name on a subject. */
export function setInstructor(lib: Library, subjectId: string, instructor: unknown): Library {
	if (!subjectOf(lib, subjectId)) fail("That subject no longer exists.");
	const clean = typeof instructor === "string" ? instructor.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
	return { ...lib, subjects: lib.subjects.map((s) => {
		if (s.id !== subjectId) return s;
		return clean ? { ...s, instructor: clean } : (({ instructor: _drop, ...rest }) => rest)(s);
	}) };
}

/** Hide/show a subject on the 3D map. The flag is always a real boolean once written. */
export function setHiddenInMap(lib: Library, subjectId: string, hidden: boolean): Library {
	if (!subjectOf(lib, subjectId)) fail("That subject no longer exists.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id === subjectId ? { ...s, hiddenInMap: hidden === true } : s)) };
}

/** Set (or clear, with null) a subject's colour as a hue in degrees. */
export function setColor(lib: Library, subjectId: string, color: number | null): Library {
	if (!subjectOf(lib, subjectId)) fail("That subject no longer exists.");
	if (color !== null && !Number.isFinite(color)) fail("A colour must be a hue in degrees.");
	return { ...lib, subjects: lib.subjects.map((s) => (s.id !== subjectId ? s : color === null ? (({ color: _drop, ...rest }) => rest)(s) : { ...s, color: ((Math.round(color) % 360) + 360) % 360 })) };
}
