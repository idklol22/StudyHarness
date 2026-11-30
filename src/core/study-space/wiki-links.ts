/**
 * T145 / FIX B2 — pure wiki-link helpers shared by the live-preview note editor.
 *
 * A wiki link is `[[Name]]`, `[[Name#Heading]]` or `[[Name#Heading|Alias]]`.
 * Parsing never touches the file system: it only recognises the syntax.
 * Resolution is a case-insensitive lookup against the library candidates
 * supplied by the caller, with an optional `.md` suffix on either side. The
 * caller owns cross-subject scope: every candidate handed in is eligible, so
 * disambiguation can offer matches from more than one subject.
 */
export interface ParsedWikiLink {
	/** The exact source text, e.g. `[[Notes#Intro]]`. */
	raw: string;
	/** The target name without a heading or alias, e.g. `Notes`. */
	name: string;
	/** The optional heading after `#`, trimmed. */
	heading?: string;
	/** The optional display alias after `|`, trimmed. */
	alias?: string;
}

export interface WikiCandidate {
	id: string;
	fileName: string;
	title?: string;
	subjectId: string;
}

export interface ResolvedWikiLink {
	materialId: string;
	subjectId: string;
	kind: "pdf" | "slides" | "note" | "generated";
}

/** A note whose text is available to the editor (search + backlinks). */
export interface NoteDocument {
	id: string;
	title: string;
	subjectId: string;
	text: string;
}

/** A note that links to another note, with the surrounding sentence. */
export interface BacklinkEntry {
	id: string;
	title: string;
	subjectId: string;
	/** The sentence containing the link, or the first line when none fits. */
	context: string;
}

const LINK_RE = /\[\[([^\[\]]+)\]\]/g;

/** Every well-formed wiki link in `text`, in source order. Malformed `[[` is ignored. */
export function parseWikiLinks(text: string): ParsedWikiLink[] {
	if (typeof text !== "string") return [];
	const out: ParsedWikiLink[] = [];
	LINK_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LINK_RE.exec(text)) !== null) {
		const raw = match[0];
		const inner = match[1]!.trim();
		if (!inner) continue;
		const aliasAt = inner.indexOf("|");
		const target = (aliasAt === -1 ? inner : inner.slice(0, aliasAt)).trim();
		const alias = aliasAt === -1 ? undefined : inner.slice(aliasAt + 1).trim();
		const split = target.indexOf("#");
		const name = (split === -1 ? target : target.slice(0, split)).trim();
		if (!name) continue;
		const heading = split === -1 ? undefined : target.slice(split + 1).trim();
		out.push({
			raw,
			name,
			...(heading ? { heading } : {}),
			...(alias ? { alias } : {}),
		});
	}
	return out;
}

/** `.md` is optional on both sides; names are compared case-insensitively. */
function comparable(value: string): string {
	return value.trim().replace(/\.md$/i, "").toLowerCase();
}

/** Kind inferred from the file name; notes are `.md`, slides are presentation files. */
function kindOf(fileName: unknown): ResolvedWikiLink["kind"] {
	const lower = typeof fileName === "string" ? fileName.toLowerCase() : "";
	if (lower.endsWith(".pdf")) return "pdf";
	if (/\.(ppt|pptx|odp)$/.test(lower)) return "slides";
	if (lower.endsWith(".md")) return "note";
	return "generated";
}

/** All candidates whose file name or title matches `name`. No subject is excluded. */
export function resolveWikiLinks(
	name: string,
	candidates: readonly WikiCandidate[],
): ResolvedWikiLink[] {
	if (typeof name !== "string" || !Array.isArray(candidates)) return [];
	const target = comparable(name.split("#")[0] ?? "");
	if (!target) return [];
	const out: ResolvedWikiLink[] = [];
	for (const candidate of candidates) {
		if (!candidate || typeof candidate !== "object") continue;
		const file = typeof candidate.fileName === "string" ? comparable(candidate.fileName.replace(/^.*[\\/]/, "")) : "";
		const title = typeof candidate.title === "string" ? comparable(candidate.title) : "";
		if (file !== target && title !== target) continue;
		out.push({
			materialId: candidate.id,
			subjectId: candidate.subjectId,
			kind: kindOf(candidate.fileName),
		});
	}
	return out;
}

/**
 * Resolve a wiki-link name to one library material. Exact (case-sensitive)
 * file-name matches win over title matches, which win over case-insensitive
 * matches; beyond that the first candidate in library order wins so existing
 * callers keep their documented first-match behaviour. Unknown names return
 * null so the editor can leave them as plain text.
 */
export function resolveWikiLink(
	name: string,
	candidates: readonly WikiCandidate[],
): ResolvedWikiLink | null {
	if (typeof name !== "string" || !Array.isArray(candidates)) return null;
	const raw = name.split("#")[0] ?? "";
	const matches = resolveWikiLinks(raw, candidates);
	if (!matches.length) return null;
	const clean = raw.trim().replace(/\.md$/i, "");
	const exactFile = candidates.find((candidate) =>
		candidate && typeof candidate.fileName === "string" && candidate.fileName.replace(/\.md$/i, "") === clean);
	if (exactFile) {
		const found = matches.find((match) => match.materialId === exactFile.id);
		if (found) return found;
	}
	const exactTitle = candidates.find((candidate) => candidate && candidate.title === clean);
	if (exactTitle) {
		const found = matches.find((match) => match.materialId === exactTitle.id);
		if (found) return found;
	}
	return matches[0]!;
}

/** Stable, DOM-safe anchor id for a heading inside a note. */
export function headingAnchor(materialId: string, heading: string): string {
	const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
	return `note-heading-${materialId}-${slug || "section"}`;
}

const normalizeHeading = (value: string): string => value.trim().replace(/^#+\s*/, "").toLowerCase().replace(/\s+/g, " ");

/**
 * Verify a `[[Note#Heading]]` anchor against the headings actually present in
 * the target note. An exact normalised match wins; otherwise a unique prefix
 * match is accepted. Ambiguous prefixes and missing headings return null, so
 * the caller never scrolls to a guessed location.
 */
export function findHeadingMatch(headings: readonly string[], heading: string): string | undefined {
	if (!Array.isArray(headings) || typeof heading !== "string") return undefined;
	const wanted = normalizeHeading(heading.replace(/^#+\s*/, ""));
	if (!wanted) return undefined;
	const unique = (values: readonly string[]): string | undefined =>
		values.length === 1 ? values[0] : undefined;
	return unique(headings.filter((candidate) => typeof candidate === "string" && normalizeHeading(candidate) === wanted))
		?? unique(headings.filter((candidate) => typeof candidate === "string" && normalizeHeading(candidate).startsWith(wanted)));
}

/**
 * Notes that link to `target`, in document order. Resolution is performed
 * against the same candidate set the links were written against, so a target
 * with an alias or a cross-subject match still gets its backlinks.
 */
export function findBacklinks(
	documents: readonly NoteDocument[],
	target: { id: string; name: string },
	candidates: readonly WikiCandidate[],
	limit = 50,
): BacklinkEntry[] {
	if (!Array.isArray(documents) || !target) return [];
	const out: BacklinkEntry[] = [];
	for (const doc of documents) {
		if (!doc || doc.id === target.id || typeof doc.text !== "string") continue;
		for (const link of parseWikiLinks(doc.text)) {
			const match = resolveWikiLink(link.name, candidates);
			if (!match || match.materialId !== target.id) continue;
			const at = doc.text.indexOf(link.raw);
			const around = at < 0 ? doc.text : doc.text.slice(Math.max(0, at - 70), at + link.raw.length + 70);
			const context = around.replace(/\s+/g, " ").trim();
			out.push({ id: doc.id, title: doc.title, subjectId: doc.subjectId, context });
			break; // one entry per source note
		}
		if (out.length >= limit) break;
	}
	return out;
}
