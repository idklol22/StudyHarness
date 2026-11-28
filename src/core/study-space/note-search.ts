/**
 * FIX B2 — pure note search over documents the client already has in hand.
 * Titles outrank body hits; each result carries a short snippet from the first
 * matching line. No IO, no DOM, no mutation of the input.
 */
export interface NoteDocument {
	id: string;
	title: string;
	subjectId: string;
	text: string;
}

export interface NoteSearchResult {
	id: string;
	title: string;
	subjectId: string;
	/** Up to ~140 characters around the first hit, whitespace collapsed. */
	snippet: string;
}

const SNIPPET = 70;

function snippetOf(text: string, query: string): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return "";
	const at = clean.toLowerCase().indexOf(query);
	if (at < 0) return clean.slice(0, SNIPPET * 2);
	return `${at > SNIPPET ? "…" : ""}${clean.slice(Math.max(0, at - SNIPPET), at + query.length + SNIPPET)}${at + query.length + SNIPPET < clean.length ? "…" : ""}`;
}

/** Search note titles and contents, case-insensitively. Blank query = no results. */
export function searchNotes(
	documents: readonly NoteDocument[],
	query: string,
	limit = 20,
): NoteSearchResult[] {
	const q = typeof query === "string" ? query.trim().toLowerCase() : "";
	if (!q || !Array.isArray(documents) || limit <= 0) return [];
	const titleHits: NoteSearchResult[] = [];
	const bodyHits: NoteSearchResult[] = [];
	for (const doc of documents) {
		if (!doc || typeof doc.text !== "string") continue;
		const title = typeof doc.title === "string" ? doc.title : "";
		const result: NoteSearchResult = {
			id: doc.id, title, subjectId: doc.subjectId,
			snippet: snippetOf(doc.text, q),
		};
		if (title.toLowerCase().includes(q)) titleHits.push(result);
		else if (doc.text.toLowerCase().includes(q)) bodyHits.push(result);
	}
	return [...titleHits, ...bodyHits].slice(0, limit);
}
