/**
 * Cross-subject / cross-topic concept links (01-T162 + 01-T164).
 *
 * Two representations coexist, and both are owned here:
 *  - the persisted `study/links.json` file (01-T162): links live in their OWN file,
 *    never embedded in a Topic, Idea, Library or index. A link is either `same`
 *    (the two endpoints teach the same thing, so progress/cards/notes resolve
 *    across the group) or `related` (a soft cross-reference that merges nothing).
 *    Detection of likely `same` pairs is a SUGGESTION only — nothing here writes
 *    a suggestion to disk.
 *  - links stored on the Library (`lib.links`, 01-T164): accepting an inline ghost
 *    topic suggestion stores its `same` concept link directly on the library.
 *
 * Pure: no IO, no clock and no random source except the injected `make` seam and
 * the legacy library-based `addLink`, which keeps its previous id derivation.
 */
import { subjectOf, topicOf, type Fresh, type Idea, type Library } from "./model.ts";
import { matchTopics } from "../topic-match.ts";

export type LinkKind = "topic" | "idea";
export type LinkEndpoint = { kind: LinkKind; id: string };
/** Alias used by the inline ghost-row rules (01-T164); structurally identical to LinkEndpoint. */
export type LinkTarget = LinkEndpoint;
export type LinkRelation = "same" | "related";
export interface StudyLink { id: string; a: LinkEndpoint; b: LinkEndpoint; relation: LinkRelation; /** True for links created by the automatic topic matcher (01-T183). */ auto?: true }
export interface LinksFile { version: 1; links: StudyLink[]; /** Pair keys (see `pairKey`) whose auto suggestion was dismissed; never re-suggested. */ dismissed?: string[] }
export interface SameSuggestion { a: LinkEndpoint; b: LinkEndpoint; score: number; reason: string; /** 01-T183: the proposed relation. Absent means "same" for older callers. */ relation?: LinkRelation }
export interface ProgressStat { total: number; mastered: number; due: number; lastStudied: string | null }

/** `mergedProgress` adds the derived percentage to the persisted stat shape. */
export interface MergedProgress extends ProgressStat { mastery: number | null }
export interface AlsoInLine { subjectName: string; nodeName: string; relation: LinkRelation; href: string }
export interface GraphLinkEdge { from: string; to: string; relation: LinkRelation }
export interface LinkMutation { link: StudyLink; links: LinksFile }
/** T183: links created by the auto-matcher are tagged so a rename can retire a stale auto link. */
export interface AutoLinkOptions {
	/** Pair keys the learner dismissed (from `LinksFile.dismissed`), never proposed again. */
	dismissed?: ReadonlySet<string>;
	/** Cap on new proposals per scan (both relations combined). */
	limit?: number;
}
export interface LinkProposal { a: LinkEndpoint; b: LinkEndpoint; relation: LinkRelation; score: number; reason: string }

/** Accept either the file or a bare list, so every rule works with a service response or a store file. */
export type LinksInput = ReadonlyArray<StudyLink> | LinksFile;
const listOf = (links: LinksInput): ReadonlyArray<StudyLink> => ("links" in links ? links.links : links);

export const emptyLinks = (): LinksFile => ({ version: 1, links: [] });

const endpointOf = (raw: unknown, label: string): LinkEndpoint => {
	if (!raw || typeof raw !== "object") throw new Error(`${label} must be a topic or idea.`);
	const e = raw as Record<string, unknown>;
	if ((e.kind !== "topic" && e.kind !== "idea") || typeof e.id !== "string" || !e.id.trim()) throw new Error(`${label} must be a topic or idea with an id.`);
	return { kind: e.kind, id: e.id };
};

/** Defensive read of `links.json`: corrupt JSON, a wrong version or bad entries never throw. */
export function parseLinks(raw: unknown): LinksFile {
	let data: unknown = raw;
	if (typeof raw === "string") {
		try { data = JSON.parse(raw); } catch { return emptyLinks(); }
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) return emptyLinks();
	const root = data as Record<string, unknown>;
	if (root.version !== 1 || !Array.isArray(root.links)) return emptyLinks();
	const links: StudyLink[] = [];
	for (const item of root.links) {
		if (!item || typeof item !== "object") continue;
		const l = item as Record<string, unknown>;
		if (typeof l.id !== "string" || !l.id) continue;
		if (l.relation !== "same" && l.relation !== "related") continue;
		try {
			links.push({ id: l.id, a: endpointOf(l.a, "a"), b: endpointOf(l.b, "b"), relation: l.relation, ...(l.auto === true ? { auto: true as const } : {}) });
		} catch { continue; }
	}
	const dismissed = Array.isArray(root.dismissed) ? root.dismissed.filter((key): key is string => typeof key === "string" && key.length > 0) : [];
	return { version: 1, links, ...(dismissed.length ? { dismissed } : {}) };
}

export const endpointKey = (e: LinkEndpoint): string => `${e.kind}:${e.id}`;

/** Order-independent identity of a pair: the two endpoint keys, sorted. */
export function pairKey(a: LinkEndpoint, b: LinkEndpoint): string {
	return [endpointKey(a), endpointKey(b)].sort().join("|");
}

/** Resolve an endpoint through the library. Null means the node (or its subject) no longer exists. */
export interface ResolvedEndpoint {
	endpoint: LinkEndpoint;
	subjectId: string;
	subjectName: string;
	name: string;
	summary: string;
	href: string;
}
export function resolveEndpoint(lib: Library, e: LinkEndpoint): ResolvedEndpoint | null {
	if (e.kind === "topic") {
		const t = topicOf(lib, e.id);
		const subject = t && subjectOf(lib, t.subjectId);
		if (!t || !subject) return null;
		return { endpoint: e, subjectId: subject.id, subjectName: subject.name, name: t.name, summary: t.context, href: `/subjects/${subject.id}/${t.id}` };
	}
	for (const subject of lib.subjects) {
		const idea = (subject.ideas ?? []).find((i) => i.id === e.id)
			?? lib.topics.filter((t) => t.subjectId === subject.id).flatMap((t) => t.ideas ?? []).find((i) => i.id === e.id);
		if (idea) return { endpoint: e, subjectId: subject.id, subjectName: subject.name, name: idea.name, summary: idea.summary, href: `/subjects/${subject.id}` };
	}
	return null;
}

/**
 * Validate raw POST input into a link. Unknown ids, self-links and bad relations
 * are refused (the service turns these errors into `StudyInputError` → 400).
 * Links WITHIN one subject are allowed. `make` injects the id; without it the
 * id is a stable function of the pair, so no clock or random source is needed.
 */
export function validateLink(lib: Library, raw: unknown, make?: () => Fresh): StudyLink {
	const input = (raw ?? {}) as Record<string, unknown>;
	const a = endpointOf(input.a, "a");
	const b = endpointOf(input.b, "b");
	if (endpointKey(a) === endpointKey(b)) throw new Error("A node cannot be linked to itself.");
	if (input.relation !== "same" && input.relation !== "related") throw new Error("Relation must be \"same\" or \"related\".");
	if (!resolveEndpoint(lib, a) || !resolveEndpoint(lib, b)) throw new Error("One of these topics or ideas no longer exists.");
	const id = typeof make === "function" ? make().id : `link_${pairKey(a, b)}`;
	if (typeof id !== "string" || !id) throw new Error("A link needs an id.");
	return { id, a, b, relation: input.relation };
}

/**
 * Two call shapes are intentionally supported:
 *  - `addLink(file, link)` — the persisted links.json rule; a duplicate pair is a
 *    no-op that returns the EXISTING link (its id stays stable).
 *  - `addLink(lib, a, b, relation)` — stores a `same` concept link on the Library
 *    when an inline ghost topic suggestion is accepted (01-T164); dedupe lives here.
 */
export function addLink(file: LinksFile, link: StudyLink): LinkMutation;
export function addLink(lib: Library, a: LinkTarget, b: LinkTarget, relation: LinkRelation): Library;
export function addLink(
	first: LinksFile | Library,
	second: StudyLink | LinkTarget,
	third?: LinkTarget,
	fourth?: LinkRelation,
): LinkMutation | Library {
	if (third && fourth) {
		const lib = first as Library;
		const a = second as LinkTarget;
		const b = third;
		if (endpointKey(a) === endpointKey(b)) return lib; // a concept is not linked to itself
		if ((lib.links ?? []).some((l) => pairKey(l.a, l.b) === pairKey(a, b))) return lib;
		const id = `link_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
		return { ...lib, links: [...(lib.links ?? []), { id, a, b, relation: fourth }] };
	}
	const file = first as LinksFile;
	const link = second as StudyLink;
	const key = pairKey(link.a, link.b);
	const existing = file.links.find((l) => pairKey(l.a, l.b) === key);
	if (existing) return { link: existing, links: file };
	return { link, links: { version: 1, links: [...file.links, link] } };
}

export function removeLink(file: LinksFile, id: string): LinksFile {
	return { version: 1, links: file.links.filter((l) => l.id !== id) };
}

export function setRelation(file: LinksFile, id: string, relation: LinkRelation): LinkMutation {
	if (relation !== "same" && relation !== "related") throw new Error("Relation must be \"same\" or \"related\".");
	const found = file.links.find((l) => l.id === id);
	if (!found) throw new Error("That link no longer exists.");
	const link: StudyLink = { ...found, relation };
	return { link, links: { version: 1, links: file.links.map((l) => (l.id === id ? link : l)) } };
}

/** Every link that touches an endpoint (either side). */
export function linksFor(links: LinksInput, endpoint: LinkEndpoint): StudyLink[] {
	const key = endpointKey(endpoint);
	return listOf(links).filter((l) => endpointKey(l.a) === key || endpointKey(l.b) === key);
}

/** All links touching a target in a Library (01-T164), for the chip and for cleanup. */
export function linksOf(lib: Library, target: LinkTarget): StudyLink[] {
	return (lib.links ?? []).filter((l) => endpointKey(l.a) === endpointKey(target) || endpointKey(l.b) === endpointKey(target));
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

/** Union-find over `same` links only; `related` never merges. Self is always included. */
export function sameGroup(links: LinksInput, endpointId: string): string[] {
	const parent = new Map<string, string>();
	const find = (x: string): string => {
		if (!parent.has(x)) parent.set(x, x);
		let root = x;
		while (parent.get(root) !== root) root = parent.get(root)!;
		for (let at = x; parent.get(at) !== root;) {
			const next = parent.get(at)!;
			parent.set(at, root);
			at = next;
		}
		return root;
	};
	const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
	find(endpointId); // self first, then first-appearance order
	for (const l of listOf(links)) if (l.relation === "same") union(l.a.id, l.b.id);
	const root = find(endpointId);
	return [...parent.keys()].filter((id) => find(id) === root);
}

const count = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Sum counts across the `same` group, take the newest `lastStudied`, and derive mastery. */
export function mergedProgress(links: LinksInput, endpointId: string, byId: Record<string, ProgressStat>): MergedProgress {
	let total = 0, mastered = 0, due = 0, lastStudied: string | null = null;
	for (const id of sameGroup(links, endpointId)) {
		const stat = byId[id];
		if (!stat) continue;
		total += count(stat.total);
		mastered += Math.min(count(stat.mastered), count(stat.total));
		due += count(stat.due);
		if (typeof stat.lastStudied === "string" && stat.lastStudied && (!lastStudied || stat.lastStudied > lastStudied)) lastStudied = stat.lastStudied;
	}
	return { total, mastered, due, lastStudied, mastery: total ? Math.round((100 * mastered) / total) : null };
}

/** Union of the group's card ids, deduped in stable group order. */
export function sharedCardIds(links: LinksInput, endpointId: string, byId: Record<string, string[]>): string[] {
	const out: string[] = [], seen = new Set<string>();
	for (const id of sameGroup(links, endpointId)) {
		for (const value of Array.isArray(byId[id]) ? byId[id]! : []) {
			if (!seen.has(value)) { seen.add(value); out.push(value); }
		}
	}
	return out;
}

/** Union of the group's note ids, deduped in stable group order. */
export function sharedNoteIds(links: LinksInput, endpointId: string, byId: Record<string, string[]>): string[] {
	return sharedCardIds(links, endpointId, byId);
}

/** The same name normalisation as knowledge-graph.ts (lower + NFKD + strip non-alphanumerics). */
const key = (name: string): string => String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (text: string): Set<string> => new Set(key(text).split(" ").filter(Boolean));
const jaccard = (a: Set<string>, b: Set<string>): number => {
	if (!a.size || !b.size) return 0;
	let shared = 0;
	for (const token of a) if (b.has(token)) shared++;
	return shared / (a.size + b.size - shared);
};
const rounded = (n: number): number => Math.round(n * 1000) / 1000;

interface Candidate { endpoint: LinkEndpoint; name: string; summary: string }

/**
 * Likely `same` pairs — suggestions ONLY, never written to disk. Exact normalised
 * names match outright; otherwise both the name Jaccard (≥ 0.8) and the summary
 * Jaccard (≥ 0.5) must hold. Already-linked pairs, empty names and endpoints
 * without a subject are skipped; capped at 8, scored desc then pairKey asc.
 */
export function suggestSameLinks(lib: Library, links: LinksInput, options: AutoLinkOptions = {}): SameSuggestion[] {
	const candidates: Candidate[] = [];
	for (const subject of lib.subjects) {
		for (const topic of lib.topics.filter((t) => t.subjectId === subject.id)) {
			if (topic.name.trim()) candidates.push({ endpoint: { kind: "topic", id: topic.id }, name: topic.name, summary: topic.context });
			for (const idea of topic.ideas ?? []) {
				if (idea.name.trim()) candidates.push({ endpoint: { kind: "idea", id: idea.id }, name: idea.name, summary: idea.summary });
			}
		}
		for (const idea of subject.ideas ?? []) {
			if (idea.name.trim()) candidates.push({ endpoint: { kind: "idea", id: idea.id }, name: idea.name, summary: idea.summary });
		}
	}
	const linked = new Set(listOf(links).map((l) => pairKey(l.a, l.b)));
	const dismissed = options.dismissed ?? new Set("links" in links ? links.dismissed ?? [] : []);
	const found: SameSuggestion[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const a = candidates[i]!, ka = key(a.name);
		for (let j = i + 1; j < candidates.length; j++) {
			const b = candidates[j]!, kb = key(b.name);
			const k = pairKey(a.endpoint, b.endpoint);
			if (!ka || !kb || linked.has(k) || dismissed.has(k)) continue;
			const nameJ = jaccard(tokens(ka), tokens(kb));
			const summaryJ = jaccard(tokens(a.summary), tokens(b.summary));
			const sameName = ka === kb;
			if (!sameName && !(nameJ >= 0.8 && summaryJ >= 0.5)) continue;
			found.push({ a: a.endpoint, b: b.endpoint, score: sameName ? 1 : rounded((nameJ + summaryJ) / 2), reason: sameName ? "same name" : "similar name and summary" });
		}
	}
	found.sort((x, y) => y.score - x.score || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b)));
	return found.slice(0, 8);
}

/** Drop links whose endpoints no longer resolve in the library (read and delete actions). */
export function pruneLinks(file: LinksFile, lib: Library): LinksFile {
	return { version: 1, links: file.links.filter((l) => resolveEndpoint(lib, l.a) !== null && resolveEndpoint(lib, l.b) !== null) };
}

/** Short "Also taught in Subject › Node?" lines for the other ends of an endpoint's links (max 3). */
export function alsoInLines(lib: Library, links: LinksInput, endpoint: LinkEndpoint): AlsoInLine[] {
	const key = endpointKey(endpoint);
	const out: AlsoInLine[] = [];
	for (const l of listOf(links)) {
		const other = endpointKey(l.a) === key ? l.b : endpointKey(l.b) === key ? l.a : null;
		if (!other) continue;
		const resolved = resolveEndpoint(lib, other);
		if (!resolved) continue;
		out.push({ subjectName: resolved.subjectName, nodeName: resolved.name, relation: l.relation, href: resolved.href });
		if (out.length === 3) break;
	}
	return out;
}

function label(lib: Library, e: LinkEndpoint): string {
	const r = resolveEndpoint(lib, e);
	return r ? `${r.subjectName} › ${r.name}` : endpointKey(e);
}

/** Human-readable section: one line per link, both labelled endpoints and the relation. */
export function renderLinkSection(lib: Library, links: LinksInput): string {
	const rows = listOf(links).map((l) => `- ${label(lib, l.a)} ↔ ${label(lib, l.b)} (${l.relation})`);
	return ["## Links", ...(rows.length ? rows : ["None yet."]), ""].join("\n");
}

/** Edges for the graph renderer, with ids verified through the library; unresolved links are skipped. */
export function graphLinkEdges(links: LinksInput, lib: Library): GraphLinkEdge[] {
	const out: GraphLinkEdge[] = [];
	for (const l of listOf(links)) {
		if (!resolveEndpoint(lib, l.a) || !resolveEndpoint(lib, l.b)) continue;
		out.push({ from: l.a.id, to: l.b.id, relation: l.relation });
	}
	return out;
}

// ── T183: automatic cross-subject topic links ──────────────────────────────

/** Every candidate topic in the library, with its subject id for the different-subject rule. */
interface TopicCandidate { endpoint: LinkEndpoint; name: string; subjectId: string }

function topicCandidates(lib: Library): TopicCandidate[] {
	const out: TopicCandidate[] = [];
	for (const topic of lib.topics) {
		if (!topic.name.trim()) continue;
		if (!lib.subjects.some((s) => s.id === topic.subjectId)) continue;
		out.push({ endpoint: { kind: "topic", id: topic.id }, name: topic.name, subjectId: topic.subjectId });
	}
	return out;
}

/**
 * Pure proposals from the deterministic topic-name matcher. `same` pairs are the ones the server
 * auto-creates; `related` pairs are the calm link chips. Never proposes an already-linked or
 * dismissed pair, and never matches two topics of the SAME subject.
 */
export function autoLinkMatches(lib: Library, file: LinksInput = emptyLinks(), options: AutoLinkOptions = {}): { same: LinkProposal[]; related: LinkProposal[]; all: LinkProposal[]; proposals: LinkProposal[] } {
	const linked = new Set(listOf(file).map((l) => pairKey(l.a, l.b)));
	const dismissed = options.dismissed ?? new Set("links" in file ? file.dismissed ?? [] : []);
	const candidates = topicCandidates(lib);
	const found: LinkProposal[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const a = candidates[i]!;
		for (let j = i + 1; j < candidates.length; j++) {
			const b = candidates[j]!;
			if (a.subjectId === b.subjectId) continue;
			const proposal = matchTopics(a.name, b.name);
			if (!proposal) continue;
			const key = pairKey(a.endpoint, b.endpoint);
			if (linked.has(key) || dismissed.has(key)) continue;
			found.push({ a: a.endpoint, b: b.endpoint, relation: proposal.relation, score: proposal.score, reason: proposal.reason });
		}
	}
	found.sort((x, y) => (x.relation === y.relation ? 0 : x.relation === "same" ? -1 : 1) || y.score - x.score || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b)));
	const capped = typeof options.limit === "number" && options.limit >= 0 ? found.slice(0, options.limit) : found;
	const same = capped.filter((p) => p.relation === "same");
	const related = capped.filter((p) => p.relation === "related");
	return { same, related, all: capped, proposals: capped };
}

/** Alias with the service-facing name: the matches that become links or chips. */
export function matchTopicsToLinks(lib: Library, file: LinksInput = emptyLinks(), options: AutoLinkOptions = {}): ReturnType<typeof autoLinkMatches> {
	return autoLinkMatches(lib, file, options);
}

/** Stable id of an auto-created link: distinct from manual `link_<pair>` ids. */
export const autoLinkId = (a: LinkEndpoint, b: LinkEndpoint): string => `auto_${pairKey(a, b)}`;

/** Persist a dismissed pair key so it is never suggested again. Identity-preserving no-op on repeat. */
export function dismissLinkPair(file: LinksFile, a: LinkEndpoint, b: LinkEndpoint): LinksFile {
	const key = pairKey(a, b);
	const current = file.dismissed ?? [];
	if (current.includes(key)) return file;
	return { ...file, dismissed: [...current, key] };
}

/**
 * Bring persisted links in sync with the current library: create `same` links proposed by the matcher,
 * retire stale auto links (a rename that removes the name match). Manual links are never touched.
 */
export function reconcileAutoLinks(lib: Library, file: LinksFile, options: AutoLinkOptions = {}): { links: LinksFile; created: number; removed: number } {
	let next: LinksFile = file;
	let removed = 0;
	// Retire an auto link when its endpoints no longer resolve or no longer have equal normalised names.
	const names = new Map(lib.topics.map((t) => [t.id, t.name] as const));
	const keep = next.links.filter((l) => {
		if (l.auto !== true) return true;
		if (l.relation !== "same") { removed++; return false; }
		const ra = resolveEndpoint(lib, l.a), rb = resolveEndpoint(lib, l.b);
		if (!ra || !rb || ra.subjectId === rb.subjectId) { removed++; return false; }
		const na = names.get(l.a.id), nb = names.get(l.b.id);
		const match = na && nb ? matchTopics(na, nb) : null;
		if (!match || match.relation !== "same") { removed++; return false; }
		return true;
	});
	if (removed) next = { ...next, links: keep };
	// Only topics are auto-linked (ideas have no subject-scoped name rule here).
	const { same } = autoLinkMatches(lib, next, options);
	let created = 0;
	for (const proposal of same) {
		const key = pairKey(proposal.a, proposal.b);
		if (next.links.some((l) => pairKey(l.a, l.b) === key)) continue;
		const link: StudyLink = { id: autoLinkId(proposal.a, proposal.b), a: proposal.a, b: proposal.b, relation: "same", auto: true };
		next = addLink(next, link).links;
		created++;
	}
	return { links: next, created, removed };
}

/** Service-facing suggestion shape: the legacy same-name shape plus an optional relation. */
export type LinkSuggestion = SameSuggestion;

/** Related proposals as calm chips, in the shape the links GET already returns. */
export function linkSuggestions(lib: Library, file: LinksInput = emptyLinks(), options: AutoLinkOptions = {}): LinkSuggestion[] {
	return autoLinkMatches(lib, file, options).related.map((p) => ({ a: p.a, b: p.b, score: p.score, reason: p.reason, relation: p.relation }));
}

/** A `linkTo` hint for a pending topic suggestion: an existing same-named topic in another subject. */
export function linkToForTopic(lib: Library, name: string, subjectId: string, _file: LinksInput = emptyLinks()): LinkTarget | undefined {
	// A pending topic with the same name as an existing topic in ANOTHER subject gets a linkTo hint:
	// accepting the suggestion creates the topic and its  link (ideas.ts acceptSuggestion).
	return topicCandidates(lib).find((c) => c.subjectId !== subjectId && matchTopics(c.name, name)?.relation === "same")?.endpoint;
}
