/**
 * T135 — the Study library index (pure core). The index is a cheap, global catalogue of every file
 * in the library: one bounded summary and a section outline per content hash, kept in `index.json`
 * (machine, with a hash-keyed cache) and rendered to `index.md` (human). This module owns the rules;
 * `src/server/library-index.ts` owns the files and the model, `src/store/study.ts` owns the bytes.
 *
 * Pure: no IO, no model, no clock of its own. Every impure seam is injected — the heading extractor,
 * the summariser, the head-text reader and `now`. Nothing here mutates its inputs.
 */
import type { Library } from "./model.ts";
import { resolveEndpoint, type LinksInput } from "./links.ts";

export interface IndexSection { heading: string; from: number; to: number }
export interface IndexFile {
	id: string;
	title: string;
	pages: number;
	sha256: string;
	/** 1–2 sentences. Empty means "no summary" (a failed summarisation keeps the placeholder). */
	summary: string;
	outline: IndexSection[];
}
export interface IndexSubject { id: string; name: string; files: IndexFile[] }
/** A human-readable link row: both sides are `Subject › Node` labels, as in `alsoInLines`. */
export interface IndexLink { a: string; b: string; relation: "same" | "related" }
export interface LibraryIndex {
	version: 1;
	generatedAt: string;
	subjects: IndexSubject[];
	/** 02-T163: a human section only — links still live in their own store, never here. */
	links?: IndexLink[];
}
/** Cached once per content hash — never per material, so a shared file is summarised once. */
export interface IndexCacheEntry { summary: string; outline: IndexSection[]; sha256: string }
export interface IndexUpdateResult {
	index: LibraryIndex;
	cache: Record<string, IndexCacheEntry>;
	/** Material id → content hash of the indexed library; stored machine-only so the next refresh can count changes. */
	materialHashes: Record<string, string>;
	added: number;
	changed: number;
	removed: number;
	summarised: number;
}
export interface IndexSummariseInput {
	title: string;
	pages: number;
	headings: IndexSection[];
	/** First ~1200 chars of stored text — never the whole file. */
	headText: string;
}
export type IndexSummariser = (input: IndexSummariseInput) => Promise<{ summary: string; outline: IndexSection[] }>;
/** Backwards-compatible alias for the injected-signature name used by callers. */
export type IndexSummarise = IndexSummariser;

const HEAD_CHARS = 1200;
const CHUNK_PAGES = 10;
const MAX_SECTIONS = 80;
const MAX_HEADING = 120;
const MAX_SUMMARY = 600;
const NAME_MAX_TITLE = 160;

/** An empty v1 index. Exported so IO/tests can build the "corrupt file" fallback. */
export const emptyLibraryIndex = (generatedAt: string): LibraryIndex => ({ version: 1, generatedAt, subjects: [] });

/**
 * The library's material id → content hash map, stored machine-only in `index.json` so the next
 * refresh can tell a hash change (same id, new hash) from an add plus a removal.
 */
export function materialHashesOf(library: Readonly<Library>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const material of library.materials ?? []) out[material.id] = material.sha256;
	return out;
}

const bounded = (value: unknown, fallback: string, max: number): string => {
	const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
	return text ? text.slice(0, max) : fallback;
};

/** A page count is always a finite, positive integer — never NaN/Infinity in JSON. */
const pageCount = (value: unknown, fallback = 1): number =>
	typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.max(1, Math.floor(value)) : fallback;

const section = (value: unknown, pages: number): IndexSection | null => {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	const heading = bounded(raw.heading, "", MAX_HEADING);
	if (!heading || typeof raw.from !== "number" || !Number.isFinite(raw.from) || typeof raw.to !== "number" || !Number.isFinite(raw.to)) return null;
	const from = Math.min(pages, pageCount(raw.from));
	const to = Math.min(pages, Math.max(from, pageCount(raw.to, from)));
	return { heading, from, to };
};

const sections = (value: unknown, pages: number): IndexSection[] =>
	(Array.isArray(value) ? value : []).map((s) => section(s, pages)).filter((s): s is IndexSection => s !== null).slice(0, MAX_SECTIONS);

/** Defensive read of the human link rows: bad entries are dropped, never fatal. */
function indexLinks(value: unknown): IndexLink[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: IndexLink[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const l = item as Record<string, unknown>;
		if (typeof l.a !== "string" || !l.a.trim() || typeof l.b !== "string" || !l.b.trim()) continue;
		if (l.relation !== "same" && l.relation !== "related") continue;
		out.push({ a: l.a, b: l.b, relation: l.relation });
	}
	return out;
}

/** Resolve the store's endpoint links into the labels printed in index.md. Dangling endpoints
 *  are skipped here too: an unresolved link never becomes a human line. */
function labelledLinks(library: Library, links: LinksInput): IndexLink[] {
	const list = "links" in links ? links.links : links;
	const out: IndexLink[] = [];
	for (const l of list) {
		const a = resolveEndpoint(library, l.a), b = resolveEndpoint(library, l.b);
		if (!a || !b) continue;
		out.push({ a: `${a.subjectName} › ${a.name}`, b: `${b.subjectName} › ${b.name}`, relation: l.relation });
	}
	return out;
}

/** No headings at all: honest page-chunk titles ("Pages 1–10", "Pages 11–20", …). */
export function pageChunkSections(pages: number): IndexSection[] {
	const total = pageCount(pages);
	const out: IndexSection[] = [];
	for (let from = 1; from <= total; from += CHUNK_PAGES) {
		const to = Math.min(total, from + CHUNK_PAGES - 1);
		out.push({ heading: `Pages ${from}–${to}`, from, to });
	}
	return out;
}

/** An index file's display title; empty/missing titles get a placeholder. Lecture titles win over file names. */
const indexFileTitle = (material: { fileName: string; meta?: { title?: string } }): string => {
	return bounded(material.meta?.title, "", NAME_MAX_TITLE) || bounded(material.fileName, "Untitled file", NAME_MAX_TITLE);
}
/**
 * Incremental refresh. Re-summarises a hash ONLY when it is absent from `cache` (or the cached entry's
 * own hash disagrees with its key). Existing entries are copied, never shared by reference; dead hashes
 * are pruned. A summariser failure is isolated: the old cache entry survives (if any) and the file gets
 * an empty `summary` with a heading/page-chunk outline instead of taking down the whole refresh.
 *
 * `added`/`removed` count hashes entering/leaving the cache; `changed` counts material ids whose content
 * hash changed against the previous library snapshot (the cache has no old-hash key to compare, since a
 * changed hash simply appears as a new entry and prunes the old one). `summarised` counts summariser calls
 * (including ones that failed).
 *
 * @param headText optional stored-text seam; the server adapter injects `readText`/page text here.
 * @param previous optional pre-change library, used to count hash changes; without it `changed` is 0.
 */
export async function updateLibraryIndex(
	library: Library,
	cache: Readonly<Record<string, IndexCacheEntry>>,
	headings: (sha256: string) => IndexSection[],
	summarise: IndexSummariser,
	now: () => string,
	headText?: (sha256: string) => string,
	previous?: Readonly<{ materials: ReadonlyArray<{ id: string; sha256: string }> }> | null,
	links?: LinksInput,
): Promise<IndexUpdateResult> {
	const index = emptyLibraryIndex(typeof now === "function" ? String(now() ?? "") : "");
	const bySubject = new Map<string, IndexSubject>();
	for (const subject of library.subjects ?? []) {
		const entry: IndexSubject = { id: subject.id, name: subject.name, files: [] };
		index.subjects.push(entry);
		bySubject.set(entry.id, entry);
	}

	// One live-hash set for the whole library: dedupes materials shared across topics/subjects.
	const live = new Set<string>();
	for (const material of library.materials ?? []) if (bySubject.has(material.scope.subjectId)) live.add(material.sha256);

	const nextCache: Record<string, IndexCacheEntry> = {};
	const planned = new Map<string, { summary: string; outline: IndexSection[] }>();
	for (const hash of live) {
		const old = cache[hash];
		if (old && old.sha256 === hash) {
			const representative = (library.materials ?? []).find((m) => m.sha256 === hash);
			const outline = sections(old.outline, pageCount(representative?.pageCount));
			const summary = bounded(old.summary, "", MAX_SUMMARY);
			nextCache[hash] = { summary, outline: outline.map((s) => ({ ...s })), sha256: hash };
			planned.set(hash, { summary, outline: outline.map((s) => ({ ...s })) });
		}
	}

	const before = previous?.materials;
	const changed = Array.isArray(before)
		? (library.materials ?? []).filter((m) => {
			const old = before.find((p) => p.id === m.id);
			return old !== undefined && old.sha256 !== m.sha256;
		}).length
		: 0;
	const added = [...live].filter((hash) => !cache[hash]).length;
	const removed = Object.keys(cache).filter((hash) => !live.has(hash)).length;

	const extracted = new Map<string, IndexSection[]>();
	let summarised = 0;
	for (const hash of live) {
		if (nextCache[hash]) continue; // cached: no heading extraction and no model call
		const material = (library.materials ?? []).find((m) => m.sha256 === hash && bySubject.has(m.scope.subjectId))!;
		const pages = pageCount(material.pageCount);
		let found: IndexSection[] = [];
		if (extracted.has(hash)) found = extracted.get(hash)!;
		else {
			try { found = sections(headings(hash), pages); } catch { found = []; }
			extracted.set(hash, found);
		}
		const head = typeof headText === "function" ? bounded(headText(hash), "", HEAD_CHARS) : "";
		summarised += 1;
		let summary = "";
		let outline: IndexSection[] = [];
		try {
			const result = await summarise({ title: indexFileTitle(material), pages, headings: found.map((s) => ({ ...s })), headText: head });
			summary = bounded(result?.summary, "", MAX_SUMMARY);
			outline = sections(result?.outline, pages);
		} catch {
			// Isolated failure: keep any old cache entry, leave an honest empty summary in the index.
		}
		const finalOutline = outline.length ? outline : found.length ? found : pageChunkSections(pages);
		planned.set(hash, { summary, outline: finalOutline });
		if (summary) nextCache[hash] = { summary, outline: finalOutline.map((s) => ({ ...s })), sha256: hash };
	}

	if (links) {
		const rows = labelledLinks(library, links);
		if (rows.length) index.links = rows;
	}

	for (const material of library.materials ?? []) {
		const subject = bySubject.get(material.scope.subjectId);
		if (!subject) continue; // files of deleted/unknown subjects are dropped
		const pages = pageCount(material.pageCount);
		const entry = planned.get(material.sha256) ?? { summary: "", outline: pageChunkSections(pages) };
		subject.files.push({
			id: material.id,
			title: indexFileTitle(material),
			pages,
			sha256: material.sha256,
			summary: entry.summary,
			outline: entry.outline.map((s) => ({ ...s })),
		});
	}
	return { index, cache: nextCache, materialHashes: materialHashesOf(library), added, changed, removed, summarised };
}

/** Human-readable Markdown: one `## Subject` per subject, one compact file line per material. */
export function renderIndexMarkdown(index: LibraryIndex): string {
	const lines = ["# Study library", "", index.generatedAt ? `Generated ${index.generatedAt}.` : "Generated (unknown).", ""];
	if (!index.subjects.length) lines.push("No files yet.", "");
	for (const subject of index.subjects) {
		lines.push(`## ${bounded(subject.name, "Untitled subject", NAME_MAX_TITLE)}`, "");
		if (!subject.files.length) { lines.push("_No files._", ""); continue; }
		for (const file of subject.files) {
			lines.push(`- ${file.id} — ${file.title} — ${file.pages} pp — ${file.summary || "No summary yet."}`);
			for (const section of file.outline) {
				const range = `${section.from}–${section.to}`;
				// Page-chunk fallback headings already carry the range ("Pages 1–10"); don't print it twice.
				const line = section.heading.includes(range)
					? `  - ${section.heading}`
					: `  - ${section.heading} — pages ${range}`;
				lines.push(line);
			}
		}
		lines.push("");
	}
	if (index.links?.length) {
		lines.push("## Links", "");
		for (const link of index.links) lines.push(`- ${link.a} → ${link.b} (${link.relation})`);
		lines.push("");
	}
	return lines.join("\n");
}

/** Defensive read of `index.json`: null for bad JSON, a wrong version, or missing arrays. */
export function parseIndexJson(raw: string): LibraryIndex | null {
	let data: unknown;
	try { data = JSON.parse(raw); } catch { return null; }
	if (!data || typeof data !== "object") return null;
	const root = data as Record<string, unknown>;
	if (root.version !== 1 || !Array.isArray(root.subjects)) return null;
	const subjects: IndexSubject[] = [];
	for (const item of root.subjects) {
		if (!item || typeof item !== "object") return null;
		const s = item as Record<string, unknown>;
		if (typeof s.id !== "string" || typeof s.name !== "string" || !Array.isArray(s.files)) return null;
		const files: IndexFile[] = [];
		for (const entry of s.files) {
			if (!entry || typeof entry !== "object") return null;
			const f = entry as Record<string, unknown>;
			if (typeof f.id !== "string" || typeof f.sha256 !== "string" || !Array.isArray(f.outline)) return null;
			const pages = pageCount(f.pages);
			const outline = sections(f.outline, pages);
			if (outline.length !== (f.outline as unknown[]).length) return null;
			files.push({
				id: f.id,
				title: bounded(f.title, "Untitled file", NAME_MAX_TITLE),
				pages,
				sha256: f.sha256,
				summary: bounded(f.summary, "", MAX_SUMMARY),
				outline,
			});
		}
		subjects.push({ id: s.id, name: s.name, files });
	}
	const links = indexLinks(root.links);
	return { version: 1, generatedAt: typeof root.generatedAt === "string" ? root.generatedAt : "", subjects, ...(links ? { links } : {}) };
}

/** The machine-only cache stored under `cache` in `index.json`. Bad entries are dropped, never crash. */
export function parseIndexCache(raw: string): Record<string, IndexCacheEntry> {
	const out: Record<string, IndexCacheEntry> = {};
	let data: unknown;
	try { data = JSON.parse(raw); } catch { return out; }
	if (!data || typeof data !== "object") return out;
	const value = (data as Record<string, unknown>).cache;
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [hash, item] of Object.entries(value)) {
		if (!item || typeof item !== "object") continue;
		const entry = item as Record<string, unknown>;
		if (entry.sha256 !== hash || !Array.isArray(entry.outline)) continue;
		out[hash] = { summary: bounded(entry.summary, "", MAX_SUMMARY), outline: sections(entry.outline, 10000), sha256: hash };
	}
	return out;
}
