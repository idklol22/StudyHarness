/**
 * T136 — token-lean library retrieval (pure core, browser-safe).
 *
 * Three small, deterministic rules keep a study chat's per-turn context cheap:
 *   - buildIndexHeader: a bounded (~1200-token) catalogue of the library,
 *     with the learner's open files always surviving truncation;
 *   - rankSections: BM25 over file titles, section headings and summaries;
 *   - selectSection / neighbourhood: resolve one section and its immediate
 *     neighbours, so `read_section` never has to return a whole file.
 *
 * Nothing here reads files, calls a model, uses a clock or mutates its input.
 * The server seam (`src/server/library-index.ts`) supplies the persisted index
 * and the stored page text; `src/store/study.ts` supplies the bytes.
 */
import type { VisibleContextEntry } from "./study-space/kinds.ts";
import type { LibraryIndex as T135Index } from "./study/library-index.ts";
import { roleLabel, type MaterialTags } from "./study/material-role.ts";

/** ~1200 tokens = 4800 chars (4 chars/token, repo convention). */
export const INDEX_HEADER_MAX_CHARS = 4800;
/** The label of the one-turn, non-persisted index instruction block. */
export const INDEX_HEADER_LABEL = "Library index (files and what they cover; use find_in_library to locate a detail, then read_section to read it):";
/** The full instruction block for a given header. */
export const indexInstruction = (indexHeader: string): string => `${INDEX_HEADER_LABEL}\n${indexHeader}`;

export interface IndexSection { heading: string; pages: { from: number; to: number } }
export interface IndexFile {
	id: string;
	subjectId: string;
	title: string;
	pages: number;
	summary: string;
	outline: IndexSection[];
	/** Planner-generated / agent-generated material: indexed for the header's open files but never ranked. */
	generated?: boolean;
	/** T185 tags (absent = core): role, source label, year, kind and the learner's note. */
	role?: MaterialTags["role"];
	sourceLabel?: string;
	year?: number;
	kind?: MaterialTags["kind"];
	note?: string;
}
export interface LibraryIndexView { subjects: Array<{ id: string; name: string; files: IndexFile[] }> }
export interface RankedSection {
	subject: string;
	subjectId: string;
	file: string;
	fileId: string;
	section: string;
	pages: { from: number; to: number };
	score: number;
}
export interface SectionRead {
	fileId: string;
	title: string;
	section: string;
	pages: { from: number; to: number };
	text: string;
	before?: { heading: string; summary: string };
	after?: { heading: string; summary: string };
}

const STOPWORDS = new Set("the of a an and or to in for on with is what how why".split(" "));
/** Letter/number runs in ANY script, lower-cased; a word shorter than 3 cannot carry a query. */
const tokenize = (text: string): string[] =>
	String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => !STOPWORDS.has(w)) ?? [];
const meaningful = (words: readonly string[]): boolean => words.some((w) => w.length > 2);

const range = (from: number, to: number) => ({ from: Math.max(1, Math.floor(from)), to: Math.max(1, Math.floor(to)) });

/**
 * Adapt the persisted T135 index (whose sections carry `from`/`to` directly
 * and whose files have no subject id) to this module's view shape. Pure: fresh
 * objects only, with material ids deduped first-occurrence-wins.
 *
 * `generatedIds` is the set of material ids the library marks as generated
 * (Planner hand-offs / generated notes). Retrieval excludes them from ranking
 * but the header may still show an open one — the server seam supplies the set
 * from `Material.meta.source === "planner"` via `fileKindOf`.
 */
export function viewFromT135Index(index: T135Index, generatedIds?: ReadonlySet<string>, tagsById?: ReadonlyMap<string, MaterialTags>): LibraryIndexView {
	const seen = new Set<string>();
	return {
		subjects: index.subjects.map((subject) => ({
			id: subject.id,
			name: subject.name,
			files: subject.files.filter((file) => {
				if (seen.has(file.id)) return false;
				seen.add(file.id);
				return true;
			}).map((file) => ({
				id: file.id,
				subjectId: subject.id,
				title: file.title,
				pages: file.pages,
				summary: file.summary,
				...(generatedIds?.has(file.id) ? { generated: true } : {}),
				...(tagsById?.get(file.id) ? (({ role, sourceLabel, year, kind, note }) => ({ role, ...(sourceLabel ? { sourceLabel } : {}), ...(year !== undefined ? { year } : {}), ...(kind ? { kind } : {}), ...(note ? { note } : {}) }))(tagsById.get(file.id)!) : {}),
				outline: file.outline.map((section) => ({ heading: section.heading, pages: range(section.from, section.to) })),
			})),
		})),
	};
}

/** Flatten a view into unique files (first occurrence wins) with their subject label. */
function allFiles(index: LibraryIndexView): Array<{ subject: string; subjectId: string; file: IndexFile }> {
	const seen = new Set<string>();
	const out: Array<{ subject: string; subjectId: string; file: IndexFile }> = [];
	for (const subject of index?.subjects ?? []) {
		for (const file of subject.files ?? []) {
			if (!file || seen.has(file.id)) continue;
			seen.add(file.id);
			out.push({ subject: subject.name, subjectId: subject.id, file });
		}
	}
	return out;
}

/**
 * Recover the visible-file ids from the sanitized `viewContext` string.
 * T130 sanitization folds newlines to spaces, so each tile line starts with
 * "- " and ends at the next " - " (a dash inside a title is left intact).
 * Titles are matched against index file titles case-insensitively; the
 * `VisibleContextEntry` shape is kept so callers can pass it to
 * `buildIndexHeader` unchanged.
 */
export function parseViewContextEntries(viewContext: string, index?: LibraryIndexView): VisibleContextEntry[] {
	const text = String(viewContext ?? "");
	if (!text.trim()) return [];
	const titles = new Map<string, string>();
	if (index) for (const { file } of allFiles(index)) titles.set(file.title.toLowerCase(), file.id);
	const cleanTitle = (raw: string): string => raw
		.replace(/\s+\(slides\)$/i, "").replace(/\s+p\.\s*\d+$/i, "").trim();
	const split = text.split(/\s-\s(?=[^-])/).map((part) => part.trim().replace(/^-\s+/, "")).filter(Boolean);
	// " - " also separates TILE lines, but a title may contain it (e.g.
	// "Econ - Game Theory"). Re-join adjacent fragments whenever the joined
	// title is a known index file — otherwise the entry loses its fileId.
	const parts: string[] = [];
	for (let i = 0; i < split.length; i++) {
		let part = split[i]!;
		while (i + 1 < split.length && titles.size) {
			const next = split[i + 1]!;
			if (next.startsWith("Chat:")) break;
			const joined = `${part} - ${next}`;
			if (!titles.has(cleanTitle(joined).toLowerCase())) break;
			part = joined;
			i++;
		}
		parts.push(part);
	}
	const out: VisibleContextEntry[] = [];
	const seen = new Set<string>();
	for (const part of parts) {
		const chat = part.startsWith("Chat:");
		let title = chat ? part.slice(5).trim() : part;
		title = cleanTitle(title);
		if (!title) continue;
		const fileId = titles.get(title.toLowerCase());
		const entry: VisibleContextEntry = { kind: chat ? "chat" : "note", title, ...(fileId ? { fileId } : {}) };
		const key = `${entry.kind}:${fileId ?? title.toLowerCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(entry);
	}
	return out;
}

/**
 * BM25 over three weighted fields. The corpus is the unique files of the
 * index (first occurrence wins); average section length is taken over all
 * sections in the candidate's subject, exactly as the contract requires.
 */
export function rankSections(index: LibraryIndexView, query: string, limit = 5): RankedSection[] {
	const terms = tokenize(query);
	if (!meaningful(terms)) return [];
	const files = allFiles(index).filter(({ file }) => !file.generated);
	if (!files.length) return [];

	type Candidate = { subject: string; subjectId: string; file: IndexFile; section: IndexSection; tokens: string[]; length: number };
	const candidates: Candidate[] = [];
	const subjectSizes = new Map<string, number>();
	const subjectLengths = new Map<string, number>();
	for (const { subject, subjectId, file } of files) {
		for (const section of file.outline ?? []) {
			const title = tokenize(file.title);
			const heading = tokenize(section.heading);
			const summary = tokenize(file.summary);
			// Field weights: title 3, heading 2, summary 1.
			const tokens = [...title, ...title, ...title, ...heading, ...heading, ...summary];
			candidates.push({ subject, subjectId, file, section, tokens, length: tokens.length || 1 });
			subjectSizes.set(subjectId, (subjectSizes.get(subjectId) ?? 0) + 1);
			subjectLengths.set(subjectId, (subjectLengths.get(subjectId) ?? 0) + (tokens.length || 1));
		}
	}
	if (!candidates.length) return [];
	const total = candidates.length;
	const df = new Map<string, number>();
	for (const term of new Set(terms)) {
		let count = 0;
		for (const c of candidates) if (c.tokens.includes(term)) count++;
		df.set(term, count);
	}
	const k1 = 1.2;
	const b = 0.75;
	const scored = candidates.map((c) => {
		const avg = (subjectLengths.get(c.subjectId) ?? 0) / Math.max(1, subjectSizes.get(c.subjectId) ?? 1);
		let score = 0;
		for (const term of new Set(terms)) {
			const freq = c.tokens.filter((t) => t === term).length;
			if (!freq) continue;
			const n = df.get(term) ?? 0;
			const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
			score += idf * (freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * c.length) / Math.max(avg, 1)));
		}
		return { c, score };
	}).filter(({ score }) => score > 0);
	// Stable tie-break: subject name, file title, outline order.
	scored.sort((a, b2) => {
		if (b2.score !== a.score) return b2.score - a.score;
		if (a.c.subject !== b2.c.subject) return a.c.subject.localeCompare(b2.c.subject);
		if (a.c.file.title !== b2.c.file.title) return a.c.file.title.localeCompare(b2.c.file.title);
		return a.c.file.outline.indexOf(a.c.section) - b2.c.file.outline.indexOf(b2.c.section);
	});
	return scored.slice(0, Math.max(0, limit)).map(({ c, score }) => ({
		subject: c.subject,
		subjectId: c.subjectId,
		file: c.file.title,
		fileId: c.file.id,
		section: c.section.heading,
		pages: { ...c.section.pages },
		score,
	}));
}

function fileLine(file: IndexFile): string {
	const summary = file.summary ? ` — ${file.summary.replace(/\s+/g, " ").trim().slice(0, 160)}` : "";
	const role = file.role === "reference" ? ` [${roleLabel({ role: "reference", sourceLabel: file.sourceLabel, year: file.year })}]` : "";
	const note = file.note ? ` (note: ${file.note.replace(/\s+/g, " ").trim().slice(0, 80)})` : "";
	return `  ${file.id} ${file.title}${role}${summary}${note}`;
}

/** Trim at the last whole word before the cap and add an ellipsis. */
function truncateLine(line: string, room: number): string {
	if (line.length <= room) return line;
	const cut = Math.max(0, room - 1);
	const head = line.slice(0, cut);
	const space = head.lastIndexOf(" ");
	return `${(space > 0 ? head.slice(0, space) : head)}…`;
}

/**
 * A capped, per-turn catalogue. Subjects stay in library order; open files
 * (by id or by title) are always kept. If the full header overflows, keep open
 * files plus the top floor(budget/120) ranked files, and replace the omitted
 * files with one `… n more files` line per subject. Never exceeds maxChars and
 * never mutates the input.
 */
export function buildIndexHeader(
	index: LibraryIndexView,
	open: readonly VisibleContextEntry[],
	query: string,
	opts?: { maxChars?: number; openFileIds?: readonly string[] },
): string {
	const budget = opts?.maxChars ?? INDEX_HEADER_MAX_CHARS;
	if (!budget || !index?.subjects?.length) return "";
	const files = allFiles(index);
	if (!files.length) return "";

	const openIds = new Set(opts?.openFileIds ?? []);
	const openTitles = new Set<string>();
	for (const entry of open ?? []) {
		if (!entry) continue;
		if (entry.fileId) openIds.add(entry.fileId);
		if (entry.title) openTitles.add(entry.title.toLowerCase());
	}
	for (const { file } of files) if (openTitles.has(file.title.toLowerCase())) openIds.add(file.id);

	const fullLines: string[] = [];
	const seen = new Set<string>();
	for (const subject of index.subjects) {
		const unique = subject.files.filter((file) => file && !seen.has(file.id) && !!seen.add(file.id));
		fullLines.push(`S ${subject.name} (${unique.length} files)`);
		for (const file of unique) fullLines.push(fileLine(file));
	}
	if (fullLines.join("\n").length <= budget) return fullLines.join("\n");

	// Overflow: keep open files and the highest-scoring (non-generated) files.
	// Duplicate ids are dropped first-occurrence-wins in BOTH branches, so a
	// file shared by two subjects is never printed twice here either. The
	// subject and count lines are PINNED to their library position: only file
	// lines move (open first, then by rank) inside their own subject.
	const keepTop = Math.floor(budget / 120);
	const ranked = rankSections(index, query, Math.max(keepTop, 0));
	const rankOrder = new Map(ranked.map((r, i) => [r.fileId, i]));
	const keep = new Set([...openIds, ...ranked.map((r) => r.fileId)]);
	type Line = { text: string; tier: number; order: number };
	const lines: Line[] = [];
	const seenOverflow = new Set<string>();
	let order = 0;
	const rankOf = (file: IndexFile): number => rankOrder.get(file.id) ?? Number.MAX_SAFE_INTEGER;
	for (const subject of index.subjects) {
		const unique = subject.files.filter((file) => file && !seenOverflow.has(file.id) && !!seenOverflow.add(file.id));
		const shown = unique.filter((file) => keep.has(file.id));
		const omitted = unique.length - shown.length;
		const hasOpen = shown.some((file) => openIds.has(file.id));
		const orderedShown = [...shown].sort((a, b) =>
			(Number(openIds.has(b.id)) - Number(openIds.has(a.id))) || (rankOf(a) - rankOf(b)) || (unique.indexOf(a) - unique.indexOf(b)));
		// The subject that owns an open file belongs to its protected core, so
		// neither a later subject header nor a ranked file can push it out.
		const subjectTier = hasOpen ? 0 : 1;
		lines.push({ text: `S ${subject.name} (${unique.length} files)`, tier: subjectTier, order: order++ });
		for (const file of orderedShown) lines.push({ text: fileLine(file), tier: openIds.has(file.id) ? 0 : 2, order: order++ });
		if (omitted > 0) lines.push({ text: `  … ${omitted} more files`, tier: hasOpen ? 0 : 3, order: order++ });
	}
	// Pick a subsequence by priority (an open file's own subject block first,
	// then other subject/count lines, then ranked files) but EMIT it in library
	// order — so `S …` and `… more files` stay where they belong and open files
	// still survive a zero score or a late position. Fill the last of the
	// budget with a word-safe truncation, never a mid-token cut.
	const chosen: Line[] = [];
	let used = 0;
	for (const line of [...lines].sort((a, b) => a.tier - b.tier || a.order - b.order)) {
		const sep = chosen.length ? 1 : 0;
		const room = budget - used - sep;
		if (room <= 0) break;
		if (line.text.length <= room) {
			chosen.push(line);
			used += sep + line.text.length;
		} else {
			const piece = truncateLine(line.text, room);
			if (piece) { chosen.push({ ...line, text: piece }); used += sep + piece.length; }
			break;
		}
	}
	chosen.sort((a, b) => a.order - b.order);
	return chosen.map((line) => line.text).join("\n").slice(0, budget);
}

/** Resolve a section by exact (case-insensitive) heading or an "a-b" page range. */
export function selectSection(file: IndexFile, sectionOrPages: string): IndexSection | undefined {
	const raw = String(sectionOrPages ?? "").trim();
	if (!raw || !file?.outline?.length) return undefined;
	const heading = file.outline.find((s) => s.heading.toLowerCase() === raw.toLowerCase());
	if (heading) return heading;
	const match = raw.match(/^(\d+)\s*(?:-|–|to)\s*(\d+)$/i);
	if (!match) return undefined;
	const from = Number(match[1]);
	const to = Number(match[2]);
	return file.outline.find((s) => s.pages.from === from && s.pages.to === to)
		?? file.outline.find((s) => from >= s.pages.from && to <= s.pages.to);
}

const NEIGHBOUR_SNIPPET_CHARS = 140;

/** One clean, bounded line from stored text (or the file summary), never a whole section. */
function snippet(text: unknown): string {
	const clean = String(text ?? "").replace(/\s+/g, " ").trim();
	if (!clean) return "";
	if (clean.length <= NEIGHBOUR_SNIPPET_CHARS) return clean;
	const head = clean.slice(0, NEIGHBOUR_SNIPPET_CHARS - 1);
	const space = head.lastIndexOf(" ");
	return `${(space > 40 ? head.slice(0, space) : head)}…`;
}

export interface NeighbourSummaryOpts {
	/** Bounded stored text for one neighbour section's page range; "" when none. */
	sectionText?: (section: IndexSection) => string;
}

/**
 * The immediately preceding/following outline sections, as one-line summaries.
 * Prefer stored page text, then the file's own summary, and stay honest with
 * just the page range when neither exists. Pure: the server seam supplies the
 * text reader; nothing here reads files or mutates the index.
 */
export function neighbourhood(file: IndexFile, section: IndexSection, opts?: NeighbourSummaryOpts): { before?: { heading: string; summary: string }; after?: { heading: string; summary: string } } {
	const i = (file?.outline ?? []).indexOf(section);
	if (i < 0) return {};
	const describe = (s: IndexSection) => {
		const range = `pp. ${s.pages.from}–${s.pages.to}`;
		let detail = "";
		try { detail = snippet(opts?.sectionText?.(s)); } catch { /* no stored text */ }
		if (!detail) detail = snippet(file?.summary);
		return { heading: s.heading, summary: detail ? `${range} — ${detail}` : range };
	};
	return {
		...(i > 0 ? { before: describe(file.outline[i - 1]!) } : {}),
		...(i + 1 < file.outline.length ? { after: describe(file.outline[i + 1]!) } : {}),
	};
}
