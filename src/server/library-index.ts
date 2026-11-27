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
import {
	emptyLibraryIndex, parseIndexCache, parseIndexJson, renderIndexMarkdown, updateLibraryIndex,
	type IndexCacheEntry, type IndexSection, type IndexSummarise, type IndexUpdateResult, type LibraryIndex,
} from "../core/study/library-index.ts";
import { studyStore, type StudyStore } from "../store/study.ts";

/** The store surface this adapter needs; injected so tests can use a temp store. */
export interface IndexStore {
	readIndex(): string;
	writeIndex(json: string, markdown: string): void;
	readText(hash: string): string;
	readMemory(hash: string): { toc: TocEntry[]; pages: Record<number, string> };
	indexFile(kind?: "json" | "md"): string;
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
}

/** Load `index.json` defensively. Cache lives under `cache` in the same (machine-only) file. */
export function loadIndex(store: IndexStore): { index: LibraryIndex; cache: Record<string, IndexCacheEntry> } {
	let raw = "";
	try { raw = store.readIndex(); } catch (error) { console.warn("[study] could not read library index:", error); }
	if (!raw.trim()) return { index: emptyLibraryIndex(""), cache: {} };
	const index = parseIndexJson(raw);
	if (!index) {
		console.warn("[study] index.json is corrupt or from a newer version; treating it as empty (rebuild on next refresh)");
		return { index: emptyLibraryIndex(""), cache: {} };
	}
	return { index, cache: parseIndexCache(raw) };
}

/** Persist both forms atomically: the machine file carries the cache, the markdown never does. */
export function writeIndex(store: IndexStore, result: IndexUpdateResult): void {
	store.writeIndex(JSON.stringify({ ...result.index, cache: result.cache }, null, "\t") + "\n", renderIndexMarkdown(result.index));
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

/**
 * Recompute the index from a library snapshot and the cached hashes. Never rejects: a failed
 * summariser leaves that file's summary empty and the other files intact.
 */
export async function refreshIndex(library: Library, deps: RefreshDeps, now: () => string): Promise<IndexUpdateResult> {
	const { cache } = loadIndex(deps.store);
	const materialOf = (sha256: string) => library.materials.find((m) => m.sha256 === sha256);
	const headings = deps.headings ?? ((sha256: string) => extractHeadings(deps.store, materialOf(sha256), sha256));
	const readHeadText = deps.readHeadText ?? ((sha256: string) => extractHeadText(deps.store, materialOf(sha256), sha256));
	let summarise = deps.summarise;
	if (!summarise) {
		const engine = deps.engineFor ? deps.engineFor("extractor") : await defaultEngine();
		summarise = (input) => runIndexed(input, engine);
	}
	return updateLibraryIndex(library, cache, headings, summarise, now, readHeadText);
}

/** Fire-and-forget refresh after a library material change; the snapshot is read at call time. */
export function refreshIndexFromLibrary(): void {
	void (async () => {
		const library = studyStore.readLibrary();
		const result = await refreshIndex(library, { store: studyStore }, () => new Date().toISOString());
		writeIndex(studyStore, result);
	})().catch((error) => console.error("[study] could not refresh the library index:", error));
}

/** Manual rebuild surface (server only — no settings row or UI in this task). */
export function rebuildLibraryIndex(): void { refreshIndexFromLibrary(); }
