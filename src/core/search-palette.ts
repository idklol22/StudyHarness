/**
 * Search-and-ask palette (01-T83) — pure types, corpus ranking, grouping,
 * row flattening/cursor movement and action builders. The shell renders the
 * results of ONE debounced GET; everything here is deterministic and
 * browser-safe (no I/O, no model calls, no PDF reads).
 *
 * Ranking reuses fuzzyScore: every whitespace token must match one of the
 * candidate's fields, exact field equality beats prefixes beats buried
 * substrings, ties keep corpus order. The server builds the corpus from the
 * Study library + chat summaries; this module never sees a node builtin.
 */

import { fuzzyScore } from "./fuzzy.ts";
import { parseRange } from "./study/material-memory.ts";
import { foldWords } from "./study/subject-search.ts";
import type { Idea, Library, Subject } from "./study/model.ts";

export type PaletteHitKind = "file" | "idea" | "chat" | "subject";

export interface PaletteHit {
	kind: PaletteHitKind;
	id: string;
	title: string;
	subtitle: string;
	/** Reader/session URL, including the query-dependent landing page for files. */
	href: string;
	page: number;
	/** Extra ranked text — only files carry one (file name + linked ideas + meta title). */
	haystack?: string;
}

export type PaletteActionId = "ask" | "test" | "map";

export interface PaletteAction {
	kind: "action";
	id: PaletteActionId;
	title: string;
	/** Ask/Test: the text sent to POST /api/chats and carried into ?prompt=. */
	prompt?: string;
	/** Map: /subjects?node=<ideaId> when an idea hit exists, else /subjects?q=<q>. */
	href?: string;
}

/** The server-built corpus, before ranking. Arrays are never mutated. */
export interface PaletteCorpus {
	files: PaletteHit[];
	ideas: PaletteHit[];
	chats: PaletteHit[];
	/** 01-T184: subject hits (name, instructor, topic names). */
	subjects: PaletteHit[];
}

/** The wire shape of GET /api/search?q=...'s `sections`, in display order. */
export interface PaletteSections {
	files: PaletteHit[];
	ideas: PaletteHit[];
	chats: PaletteHit[];
	/** 01-T184: subjects live between Chats and Do. */
	subjects: PaletteHit[];
	do: PaletteAction[];
}

export type PaletteRow = PaletteHit | PaletteAction;

export const PALETTE_MAX_PER_SECTION = 6;
/** Queries longer than this are truncated before the request is made. */
export const PALETTE_QUERY_MAX = 200;

export const EMPTY_PALETTE_SECTIONS: PaletteSections = { files: [], ideas: [], chats: [], subjects: [], do: [] };

/** First page of an idea's `pages` spec; unknown ranges and empty specs read as page 1. */
function firstPage(spec: string | undefined, pageCount: number): number {
	try {
		return parseRange(spec, pageCount)[0] ?? 1;
	} catch {
		return 1;
	}
}

/**
 * Build the searchable corpus from a Study library and chat summaries. Pure:
 * callers pass the server-read `study.library()` / `listChats()` values in.
 * Unknown material/idea refs and chats without a title are skipped.
 */
export function buildPaletteCorpus(
	library: Pick<Library, "subjects" | "topics" | "materials">,
	chats: ReadonlyArray<{ id?: unknown; title?: unknown }>,
	q: string,
): PaletteCorpus {
	const query = q.trim();
	const materials = library.materials ?? [];
	const materialById = new Map(materials.map((m) => [m.id, m]));
	const topicById = new Map((library.topics ?? []).map((t) => [t.id, t]));
	const subjectById = new Map((library.subjects ?? []).map((s) => [s.id, s]));

	// Subject ideas then topic ideas, in library order (a stable tie-break).
	const ideasWithScope: Array<{ idea: Idea; subjectId: string }> = [];
	for (const subject of library.subjects ?? []) {
		for (const idea of subject.ideas ?? []) ideasWithScope.push({ idea, subjectId: subject.id });
	}
	for (const topic of library.topics ?? []) {
		for (const idea of topic.ideas ?? []) ideasWithScope.push({ idea, subjectId: topic.subjectId });
	}

	// One entry per (idea, file) link whose material still exists.
	const ideasByMaterial = new Map<string, Array<{ idea: Idea; page: number }>>();
	for (const { idea } of ideasWithScope) {
		for (const link of idea.files ?? []) {
			const material = materialById.get(link.materialId);
			if (!material) continue;
			const list = ideasByMaterial.get(link.materialId) ?? [];
			list.push({ idea, page: firstPage(link.pages, material.pageCount) });
			ideasByMaterial.set(link.materialId, list);
		}
	}

	const files: PaletteHit[] = [];
	const seenFiles = new Set<string>();
	for (const material of materials) {
		if (!material?.id || !material.fileName || seenFiles.has(material.id)) continue;
		seenFiles.add(material.id);
		const topic = material.scope?.topicId ? topicById.get(material.scope.topicId) : undefined;
		const subject = subjectById.get(material.scope?.subjectId ?? "");
		const subtitle = topic?.name || subject?.name || "";
		const linked = ideasByMaterial.get(material.id) ?? [];
		const haystack = [
			material.fileName,
			material.meta?.title ?? "",
			...linked.flatMap(({ idea }) => [idea.name, idea.summary]),
		].filter(Boolean).join(" ");
		// A linked idea that fuzzy-matches the query lands the reader on that
		// idea's first page; otherwise the file opens at page 1.
		const matched = query
			? linked.find(({ idea }) => fuzzyScore(query, idea.name, idea.summary) !== null)
			: undefined;
		const page = matched?.page ?? 1;
		const sid = material.scope?.subjectId ?? "";
		files.push({
			kind: "file",
			id: material.id,
			title: material.fileName,
			subtitle,
			href: `/subjects/${sid}/read/${material.id}?page=${page}`,
			page,
			haystack,
		});
	}

	const ideas: PaletteHit[] = [];
	for (const { idea, subjectId } of ideasWithScope) {
		if (!idea?.id || !idea.name) continue;
		for (const link of idea.files ?? []) {
			const material = materialById.get(link.materialId);
			if (!material?.fileName) continue;
			const page = firstPage(link.pages, material.pageCount);
			ideas.push({
				kind: "idea",
				id: idea.id,
				title: idea.name,
				subtitle: `${material.fileName} · p.${page}`,
				href: `/subjects/${subjectId}/read/${material.id}?page=${page}`,
				page,
			});
		}
	}

	const chatHits: PaletteHit[] = [];
	for (const chat of chats) {
		const id = typeof chat.id === "string" ? chat.id : "";
		const title = typeof chat.title === "string" ? chat.title.trim() : "";
		if (!id || !title) continue;
		chatHits.push({ kind: "chat", id, title, subtitle: "Chat", href: `/chat/${id}`, page: 1 });
	}

	// T184 — subjects are a first-class palette section. Instructor folds into
	// the haystack so accent-insensitive word prefixes match it; the subtitle
	// shows the instructor when the subject has one.
	const subjects: PaletteHit[] = [];
	for (const subject of library.subjects ?? []) {
		if (!subject?.id || !subject.name) continue;
		const subtitle = subject.instructor?.trim() ? `Instructor: ${subject.instructor.trim()}` : "Subject";
		subjects.push({
			kind: "subject",
			id: subject.id,
			title: subject.name,
			subtitle,
			href: `/subjects/${subject.id}${query ? `?q=${encodeURIComponent(query)}` : ""}`,
			page: 1,
			haystack: [subject.name, subject.instructor ?? "", ...(library.topics ?? []).filter((t) => t.subjectId === subject.id).map((t) => t.name)].join(" "),
		});
	}

	return { files, ideas, chats: chatHits, subjects };
}

/** The three Do rows, in exact label order. `ideaId` (the first ranked idea
 *  hit) switches the map row from a plain query to a graph node jump. */
export function paletteActions(q: string, ideaId?: string): PaletteAction[] {
	const query = q.trim();
	if (!query) return [];
	const encoded = encodeURIComponent(query);
	return [
		{ kind: "action", id: "ask", title: `Ask: ${query}`, prompt: query },
		{
			kind: "action",
			id: "test",
			title: `Test me on ${query}`,
			prompt: `Test me on ${query}. Subjective questions, one at a time.`,
		},
		{
			kind: "action",
			id: "map",
			title: `Show ${query} in the map`,
			href: ideaId ? `/subjects?node=${encodeURIComponent(ideaId)}` : `/subjects?q=${encoded}`,
		},
	];
}

/** Rank one section: drop non-matches, stable-sort by score desc, cap at six. */
function rankHits<T extends PaletteHit>(hits: readonly T[], query: string): T[] {
	return hits
		.map((hit, order) => ({ hit, order, score: fuzzyScore(query, hit.title, hit.subtitle, hit.haystack ?? "") }))
		.filter((row): row is { hit: T; order: number; score: number } => row.score !== null)
		.sort((a, b) => b.score - a.score || a.order - b.order)
		.slice(0, PALETTE_MAX_PER_SECTION)
		.map((row) => row.hit);
}

/** Rank the Subjects section with the T184 accent/prefix canon (fuzzyScore is
 *  case-insensitive only, so "elise" would miss "Élise"). Stable by corpus order. */
function rankSubjectHits(hits: readonly PaletteHit[], query: string): PaletteHit[] {
	const tokens = foldWords(query);
	if (!tokens.length) return hits.slice(0, PALETTE_MAX_PER_SECTION);
	const scored: Array<{ hit: PaletteHit; order: number; score: number }> = [];
	for (const [order, hit] of hits.entries()) {
		const words = foldWords([hit.title, hit.subtitle, hit.haystack ?? ""].join(" "));
		let score = 0;
		let matched = true;
		for (const token of tokens) {
			const exact = words.indexOf(token);
			const prefix = words.findIndex((w) => w.startsWith(token));
			if (prefix < 0) { matched = false; break; }
			score += exact >= 0 ? 100 : 60;
		}
		if (matched) scored.push({ hit, order, score });
	}
	return scored
		.sort((a, b) => b.score - a.score || a.order - b.order)
		.slice(0, PALETTE_MAX_PER_SECTION)
		.map((row) => row.hit);
}

/** Group + rank a corpus for the palette. Empty/whitespace q → no rows at all. */
export function groupPaletteResults(q: string, corpus: PaletteCorpus): PaletteSections {
	const query = q.trim();
	if (!query) return { files: [], ideas: [], chats: [], subjects: [], do: [] };
	const files = rankHits(corpus.files ?? [], query);
	const ideas = rankHits(corpus.ideas ?? [], query);
	const chats = rankHits(corpus.chats ?? [], query);
	const subjects = rankSubjectHits(corpus.subjects ?? [], query);
	return { files, ideas, chats, subjects, do: paletteActions(query, ideas[0]?.id) };
}

/** One linear cursor order: Files, Ideas, Chats, Subjects, then Do (last). */
export function flattenPalette(results: PaletteSections): PaletteRow[] {
	return [...(results.files ?? []), ...(results.ideas ?? []), ...(results.chats ?? []), ...(results.subjects ?? []), ...(results.do ?? [])];
}

/** Wrap in both directions. -1 means "no rows" (or no cursor yet). */
export function movePaletteCursor(rows: readonly unknown[], index: number, delta: number): number {
	if (rows.length === 0) return -1;
	if (index < 0) return delta >= 0 ? 0 : rows.length - 1;
	return (((index + delta) % rows.length) + rows.length) % rows.length;
}
