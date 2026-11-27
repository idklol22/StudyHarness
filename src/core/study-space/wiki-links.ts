/**
 * T145 — pure wiki-link helpers shared by the live-preview note editor.
 *
 * A wiki link is `[[Name]]` or `[[Name#Heading]]`. Parsing never touches the
 * file system: it only recognises the syntax. Resolution is a case-insensitive
 * lookup against the library candidates supplied by the caller, with an
 * optional `.md` suffix on either side.
 */
export interface ParsedWikiLink {
	/** The exact source text, e.g. `[[Notes#Intro]]`. */
	raw: string;
	/** The target name without a heading, e.g. `Notes`. */
	name: string;
	/** The optional heading after `#`, trimmed. */
	heading?: string;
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
		const split = inner.indexOf("#");
		const name = (split === -1 ? inner : inner.slice(0, split)).trim();
		if (!name) continue;
		const heading = split === -1 ? undefined : inner.slice(split + 1).trim();
		out.push({ raw, name, ...(heading ? { heading } : {}) });
	}
	return out;
}

/** `.md` is optional on both sides; names are compared case-insensitively. */
function comparable(value: string): string {
	return value.trim().replace(/\.md$/i, "").toLowerCase();
}

/** Kind inferred from the file name; notes are `.md`, slides are presentation files. */
function kindOf(fileName: string): ResolvedWikiLink["kind"] {
	const lower = fileName.toLowerCase();
	if (lower.endsWith(".pdf")) return "pdf";
	if (/\.(ppt|pptx|odp)$/.test(lower)) return "slides";
	if (lower.endsWith(".md")) return "note";
	return "generated";
}

/**
 * Resolve a wiki-link name to a library material. `fileName` (with or without
 * `.md`) and `title` are both accepted; the first match wins. Unknown names
 * return null so the editor can leave them as plain text.
 */
export function resolveWikiLink(
	name: string,
	candidates: readonly WikiCandidate[],
): ResolvedWikiLink | null {
	if (typeof name !== "string" || !Array.isArray(candidates)) return null;
	const target = comparable(name.split("#")[0] ?? "");
	if (!target) return null;
	for (const candidate of candidates) {
		if (!candidate || typeof candidate !== "object") continue;
		const file = typeof candidate.fileName === "string" ? comparable(candidate.fileName.replace(/^.*[\\/]/, "")) : "";
		const title = typeof candidate.title === "string" ? comparable(candidate.title) : "";
		if (file !== target && title !== target) continue;
		return {
			materialId: candidate.id,
			subjectId: candidate.subjectId,
			kind: kindOf(candidate.fileName),
		};
	}
	return null;
}
