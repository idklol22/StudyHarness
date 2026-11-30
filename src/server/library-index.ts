/**
 * T135 — library index IO adapter. The pure rules live in core/study/library-index.ts;
 * this module owns the files, the heading extraction from stored text/page memory and the
 * one cheap model call per new content hash. Nothing here is imported by the browser shell.
 */
import { Type } from "typebox";
import type { ModelRole } from "../../config.ts";
import { capOutput, type PiEngine } from "../agent/models.ts";
import { runSubmitAgent } from "../agent/subagents/submit-agent.ts";
import { textOutline, textPages } from "../core/study/text-material.ts";
import type { TocEntry } from "../core/study/material-memory.ts";
import type { Library, Material } from "../core/study/model.ts";
import { emptyLinks, type LinksFile } from "../core/study/links.ts";
import {
	emptyLibraryIndex, parseIndexCache, parseIndexJson, renderIndexMarkdown, updateLibraryIndex,
	type IndexCacheEntry, type IndexSection, type IndexSummarise, type IndexUpdateResult, type LibraryIndex,
} from "../core/study/library-index.ts";
import { studyStore, type StudyStore } from "../store/study.ts";
import { tagsOf, type MaterialTags } from "../core/study/material-role.ts";
import { viewFromT135Index, type LibraryIndexView } from "../core/library-index.ts";
import { fileKindOf } from "../core/study-space/files.ts";

/** The store surface this adapter needs; injected so tests can use a temp store. */
export interface IndexStore {
	readIndex(): string;
	writeIndex(json: string, markdown: string): void;
	readText(hash: string): string;
	readMemory(hash: string): { toc: TocEntry[]; pages: Record<number, string> };
	indexFile(kind?: "json" | "md"): string;
	/** Optional 01-T162 seam: links live in their own file; 02-T163 renders them, 01 only exposes them. */
	readLinks?(): LinksFile;
}

export interface RefreshDeps {
	store: IndexStore;
	/** The repo's existing small-tasks path (titles/tags/extraction) — `engineFor("extractor")`. */
	engineFor?: (role: ModelRole) => PiEngine | undefined;
	/** Test seam: replace the whole model-backed summariser. */
	summarise?: IndexSummarise;
	/** Test seam: replace heading extraction from stored content. */
	headings?: (sha256: string) => IndexSection[];
	/** Test seam: replace the bounded head-text read from stored content. */
	readHeadText?: (sha256: string) => string;
	/** Pre-loaded cache (used by the serialized queue so the cache is read at execution time). */
	cache?: Record<string, IndexCacheEntry>;
	/** Test seam: the pre-change material id→hash snapshot (defaults to the persisted one). */
	previous?: Record<string, string>;
}

/** The machine-only parts of `index.json`: the hash cache and the last library snapshot (for `changed`). */
export interface LoadedIndex {
	index: LibraryIndex;
	cache: Record<string, IndexCacheEntry>;
	previous: Record<string, string>;
	/** Optional links seam (own store file; never written into index.json). */
	links: LinksFile;
}

/** Load `index.json` defensively. Cache and previous snapshot live under `cache`/`materials` in the same (machine-only) file. */
export function loadIndex(store: IndexStore): LoadedIndex {
	let links: LinksFile = emptyLinks();
	if (typeof store.readLinks === "function") {
		try { links = store.readLinks(); } catch { links = emptyLinks(); }
	}
	const empty: LoadedIndex = { index: emptyLibraryIndex(""), cache: {}, previous: {}, links };
	let raw = "";
	try { raw = store.readIndex(); } catch (error) { console.warn("[study] could not read library index:", error); }
	if (!raw.trim()) return empty;
	const index = parseIndexJson(raw);
	if (!index) {
		console.warn("[study] index.json is corrupt or from a newer version; treating it as empty (rebuild on next refresh)");
		return empty;
	}
	return { index, cache: parseIndexCache(raw), previous: parseMaterialHashes(raw), links };
}

/** Persist both forms atomically: the machine file carries the cache + snapshot, the markdown never does. */
export function writeIndex(store: IndexStore, result: IndexUpdateResult): void {
	store.writeIndex(JSON.stringify({ ...result.index, cache: result.cache, materials: result.materialHashes }, null, "\t") + "\n", renderIndexMarkdown(result.index));
}

/** Defensive read of the persisted id→hash snapshot (absent/corrupt → empty). */
function parseMaterialHashes(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	let data: unknown;
	try { data = JSON.parse(raw); } catch { return out; }
	if (!data || typeof data !== "object") return out;
	const value = (data as Record<string, unknown>).materials;
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [id, hash] of Object.entries(value)) if (typeof hash === "string") out[id] = hash;
	return out;
}

// ── heading / head-text extraction from stored content ─────────────────────────────────────────────────────────

const clamped = (value: unknown, min: number, max: number, fallback: number): number =>
	Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value as number))) : fallback;

/** Turn a contents list into non-empty, ordered, in-bounds page sections. */
export function sectionsFromToc(toc: readonly TocEntry[], pageCount: number): IndexSection[] {
	const pages = clamped(pageCount, 1, 100000, 1);
	const ordered = [...toc]
		.filter((e) => e && typeof e.title === "string" && e.title.trim() && Number.isFinite(e.page))
		.sort((a, b) => a.page - b.page)
		.slice(0, 80);
	return ordered.map((e, i) => {
		const from = clamped(e.page, 1, pages, 1);
		const next = i + 1 < ordered.length ? clamped(ordered[i + 1]!.page, 1, pages, pages) : pages;
		return { heading: e.title.replace(/\s+/g, " ").trim().slice(0, 120), from, to: Math.max(from, next - 1 >= from ? next - 1 : from) };
	});
}

/** The default heading extractor: markdown headings in text files, stored contents in PDFs. */
function extractHeadings(store: IndexStore, material: Material | undefined, sha256: string): IndexSection[] {
	if (!material) return [];
	if (material.kind === "text") {
		let text = "";
		try { text = store.readText(sha256); } catch { /* text not stored */ }
		if (text) {
			const toc = textOutline(textPages(text)).toc;
			if (toc.length) return sectionsFromToc(toc, material.pageCount);
		}
	}
	try {
		return sectionsFromToc(store.readMemory(sha256).toc, material.pageCount);
	} catch { return []; }
}

/** First ~1200 chars of stored text — never the whole file. Text files use the text itself, PDFs their page memory. */
function extractHeadText(store: IndexStore, material: Material | undefined, sha256: string): string {
	if (material?.kind === "text") {
		try { return store.readText(sha256).slice(0, 1200); } catch { /* fall through to page memory */ }
	}
	try {
		const pages = store.readMemory(sha256).pages;
		return Object.keys(pages).map(Number).sort((a, b) => a - b).map((n) => pages[n] ?? "").join("\n").slice(0, 1200);
	} catch { return ""; }
}

// ── the one model call per new hash ────────────────────────────────────────────────────────────────────────────

const indexSchema = Type.Object({
	summary: Type.String(),
	outline: Type.Array(Type.Object({
		heading: Type.String(),
		from: Type.Integer({ minimum: 1 }),
		to: Type.Integer({ minimum: 1 }),
	})),
});

const INDEX_PROMPT = `You catalogue one study file for a library index. Submit:
- summary: 1–2 sentences saying what the file teaches, from the title, headings and opening text only;
- outline: 2–12 section headings with 1-based page ranges (from, to) covering this many pages, using the given headings when present. Never invent details; leave the summary empty if there is too little to say.`;

/** Resolve the extractor engine on demand: a static import would cycle through study-runtime. */
async function defaultEngine(): Promise<PiEngine | undefined> {
	try {
		const { resolveEngine } = await import("./chat-handler.ts");
		return resolveEngine("extractor");
	} catch { return undefined; }
}

/** Run the strict-schema submit with the resolved engine capped at ~200 output tokens. */
function runIndexed(input: Parameters<IndexSummarise>[0], engine: PiEngine | undefined): ReturnType<IndexSummarise> {
	return runSubmitAgent<{ summary: string; outline: IndexSection[] }>({
		role: "extractor",
		toolName: "submit_file_index",
		toolDescription: "Submit the file's one-line summary and section outline.",
		parameters: indexSchema,
		fill: (i) => ({ summary: String(i.summary ?? ""), outline: (i.outline ?? []).slice(0, 12) }),
		systemPrompt: INDEX_PROMPT,
		prompt: `Title: ${input.title}\nPages: ${input.pages}\nHeadings: ${input.headings.length ? input.headings.map((s) => `${s.heading} (${s.from}–${s.to})`).join("; ") : "(none)"}\nOpening text:\n${input.headText || "(none)"}`,
		engine: engine ? capOutput(engine, 200) : undefined,
		signal: undefined,
		chatId: undefined,
		onStep: () => {},
		neverSubmitted: "The file indexer did not submit.",
		background: true,
	}).then((out) => ({ summary: out.summary, outline: out.outline }));
}

/** Convert a persisted id→hash map into the shape `updateLibraryIndex` reads for `changed`. */
const snapshotOf = (previous: Record<string, string>) => ({
	materials: Object.entries(previous).map(([id, sha256]) => ({ id, sha256 })),
});

/**
 * Recompute the index from a library snapshot and the cached hashes. Never rejects: a failed
 * summariser leaves that file's summary empty and the other files intact.
 */
export async function refreshIndex(library: Library, deps: RefreshDeps, now: () => string): Promise<IndexUpdateResult> {
	const { cache: loadedCache, previous: loadedPrevious, links: loadedLinks } = loadIndex(deps.store);
	const cache = deps.cache ?? loadedCache;
	const previous = deps.previous ?? loadedPrevious;
	const materialOf = (sha256: string) => library.materials.find((m) => m.sha256 === sha256);
	const headings = deps.headings ?? ((sha256: string) => extractHeadings(deps.store, materialOf(sha256), sha256));
	const readHeadText = deps.readHeadText ?? ((sha256: string) => extractHeadText(deps.store, materialOf(sha256), sha256));
	let summarise = deps.summarise;
	if (!summarise) {
		const engine = deps.engineFor ? deps.engineFor("extractor") : await defaultEngine();
		summarise = (input) => runIndexed(input, engine);
	}
	return updateLibraryIndex(library, cache, headings, summarise, now, readHeadText, snapshotOf(previous), loadedLinks);
}

/**
 * Serialized, fire-and-forget refresh. Each mutation enqueues one pass; only the newest generation
 * is allowed to write. Passes read the library and cache at execution time, so rapid add/delete
 * bursts summarise each hash at most once and a stale pass can never overwrite a newer index.json.
 */
let queue: Promise<void> = Promise.resolve();
let generation = 0;

export function refreshIndexFromLibrary(): void {
	const mine = ++generation;
	queue = queue.then(async () => {
		if (mine !== generation) return; // superseded before we even started
		const library = studyStore.readLibrary();
		const result = await refreshIndex(library, { store: studyStore }, () => new Date().toISOString());
		if (mine !== generation) return; // superseded while the summariser was running
		writeIndex(studyStore, result);
	}).catch((error) => console.error("[study] could not refresh the library index:", error));
}

/** Manual rebuild surface (server only — no settings row or UI in this task). */
export function rebuildLibraryIndex(): void { refreshIndexFromLibrary(); }

/** Test seam: await all queued refreshes so assertions observe the written index. */
export function settledIndex(): Promise<void> { return queue; }

// ── T136 token-lean retrieval seams ────────────────────────────────────────────────────────────────

let cachedView: { key: string; view: LibraryIndexView } | undefined;

/**
 * The one cached, synchronous library-index READER for retrieval (T136). T135 writes the file; this
 * reads it defensively and converts it into the public view shape (`subjectId` on each file,
 * `pages: {from,to}` on each section). The cache is keyed by the raw `index.json` bytes plus the
 * generated-id set, so a rebuild or a library change is picked up on the next call without any
 * clock or random timing — identical calls are identical.
 */
export function readLibraryIndex(store: StudyStore = studyStore): LibraryIndexView {
	let raw = "";
	try { raw = store.readIndex(); } catch { raw = ""; }
	// Generated material (Planner hand-offs, agent-authored notes/diagrams) is
	// indexed but must never be ranked as a study source. `fileKindOf` is the
	// one library-owned rule for that flag; carrying it through the view keeps
	// the ranker pure while still letting open generated files show in the header.
	const generatedIds = new Set<string>();
	try {
		for (const material of store.readLibrary().materials ?? []) {
			if (fileKindOf(material) === "generated") generatedIds.add(material.id);
		}
	} catch { /* no library yet: nothing is marked generated */ }
	const tagsById = new Map<string, MaterialTags>();
	try { for (const m of store.readLibrary().materials ?? []) tagsById.set(m.id, tagsOf(m)); } catch { /* no library yet */ }
	const key = `${raw}\u0000${[...generatedIds].sort().join(",")}\u0000${JSON.stringify([...tagsById])}`;
	if (cachedView && cachedView.key === key) return cachedView.view;
	const parsed = raw.trim() ? parseIndexJson(raw) : null;
	const view = viewFromT135Index(parsed ?? emptyLibraryIndex(""), generatedIds, tagsById);
	cachedView = { key, view };
	return view;
}

/** Test seam: drop the memoised view (e.g. after swapping store contents inside one process). */
export function clearLibraryIndexCache(): void { cachedView = undefined; }

/**
 * Stored text for one section's page range (T136's `sectionText` store seam). Never returns a whole
 * file: at most SECTION_TEXT_CHARS from the memory's stored page text, pages in ascending order.
 * "" means "no extracted text yet" — the tool turns that into the honest `(no extracted text yet)`
 * line, never an error.
 */
export function readSectionText(fileId: string, sectionOrPages: string, store: StudyStore = studyStore): string {
	return store.sectionText(fileId, sectionOrPages);
}
