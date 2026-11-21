/**
 * Pure matcher for subject-file citations in assistant text. A match must name a
 * material of the chat's subject (by file name or meta title); unknown names,
 * out-of-range pages, fenced code and existing citation tokens stay plain text.
 */
export interface CitationMaterial { id: string; fileName: string; pageCount: number; title?: string }
export interface CitationMatch { start: number; end: number; materialId: string; page?: number; text: string }

const EXT = /\.(pdf|md|txt|markdown)$/i;
const EXT_AFTER = /^\.(pdf|md|txt|markdown)\b/i;
const norm = (s: string) => s.toLowerCase().replace(EXT, "").replace(/[\s_]+/g, " ").trim();

/** Page markers (case-insensitive, first page of a range wins). */
const PAGE_MARKER = /^[ \t,;]*(?:pages?|pp?\.?)\s*(\d{1,5})(?:\s*[-–]\s*\d{1,5})?/i;
const OPEN_WRAP = /[([{"'“‘*_`]/;
const CLOSE_WRAP = /[)\]}"'”’*_`]/;
/** Wrapper chars that stay in the chip label (brackets/quotes); emphasis runs do not. */
const LABEL_WRAP = /[([{"'“‘`)\]}"'”’]/;
/** Emphasis markers are wrappers, not word chars, but never part of the label. */
const EMPHASIS = /[*_]/;
const NAME_TAIL = /[A-Za-z0-9_-]/;
const FENCE = /```[\s\S]*?(?:```|$)/g;
const LH_CITE = /`lh-cite\|[^`]*`/g;
const WRAP = /^[([{"'“‘*_`]+|[)\]}"'”’*_`]+$/g;

export function findMaterial(name: string, materials: readonly CitationMaterial[]): CitationMaterial | undefined {
	const n = norm(name.replace(WRAP, ""));
	if (!n) return undefined;
	return materials.find((m) => norm(m.fileName) === n || (m.title && norm(m.title) === n))
		?? materials.find((m) => n.length >= 4 && (norm(m.fileName).includes(n) || (m.title ? norm(m.title).includes(n) : false)));
}

type Range = readonly [number, number];
/** Fenced code blocks and already-linked lh-cite spans are never re-linked. */
function ignoredRanges(text: string): Range[] {
	const out: Range[] = [];
	for (const re of [FENCE, LH_CITE]) {
		re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(text))) out.push([m.index, m.index + m[0].length]);
	}
	return out;
}
const overlaps = (start: number, end: number, ranges: readonly Range[]) => ranges.some(([a, b]) => start < b && end > a);

interface Candidate { start: number; end: number; material: CitationMaterial; page?: number; labelStart: number; labelEnd: number }

export function findCitations(text: string, materials: readonly CitationMaterial[]): CitationMatch[] {
	if (!materials.length) return [];
	const ranges = ignoredRanges(text);
	const lower = text.toLowerCase();
	const candidates: Candidate[] = [];
	const seen = new Set<string>();

	for (const m of materials) {
		const names = new Set<string>();
		const fileName = (m.fileName ?? "").trim();
		if (fileName) {
			names.add(fileName);
			const bare = fileName.replace(EXT, "");
			if (bare) names.add(bare);
		}
		if (m.title?.trim()) names.add(m.title.trim());

		for (const name of names) {
			const target = name.toLowerCase();
			if (!target) continue;
			const hasExt = EXT.test(name);
			let from = 0;
			while (from <= text.length - target.length) {
				const i = lower.indexOf(target, from);
				if (i < 0) break;
				from = i + 1;
				const nameEnd = i + target.length;
				// Word boundaries: a name must not be a slice of a longer word. A run of
				// emphasis markers (`*`/`_`) touching the name is a wrapper, not a word
				// char — but a single `_` attached to a word (e.g. `A_name.pdf`) still is.
				let lead = i - 1;
				while (lead >= 0 && EMPHASIS.test(text[lead] ?? "")) lead--;
				if (lead >= 0 && /[A-Za-z0-9_.-]/.test(text[lead] ?? "")) continue;
				let trail = nameEnd;
				while (trail < text.length && EMPHASIS.test(text[trail] ?? "")) trail++;
				if (trail < text.length && NAME_TAIL.test(text[trail] ?? "")) continue;
				// An extension-less alias followed by a real extension is handled by
				// the with-extension alias (and must not dodge page validation).
				if (!hasExt && EXT_AFTER.test(text.slice(nameEnd))) continue;
				const material = findMaterial(name, materials);
				if (!material) continue;

				let end = nameEnd;
				let page: number | undefined;
				const pm = PAGE_MARKER.exec(text.slice(nameEnd));
				if (pm) {
					const n = Number(pm[1]);
					if (n < 1 || (material.pageCount > 0 && n > material.pageCount)) continue;
					page = n;
					end = nameEnd + pm[0].length;
				}
				// `[label](url)` is a markdown link, not a bare bracketed name.
				if (text[end] === "]" && text[end + 1] === "(") continue;
				// Greedy, paired wrapper consumption: expand over the FULL run on each
				// side so markdown emphasis is swallowed by the match, never rendered.
				let closeEnd = end;
				while (closeEnd < text.length && CLOSE_WRAP.test(text[closeEnd] ?? "")) closeEnd++;
				let openStart = i;
				while (openStart > 0 && OPEN_WRAP.test(text[openStart - 1] ?? "")) openStart--;

				let start = i;
				let labelStart = i;
				let labelEnd = end;
				if (closeEnd > end && openStart < i) {
					start = openStart;
					end = closeEnd;
					// The chip label keeps brackets/quotes but drops emphasis markers.
					while (labelStart > openStart && LABEL_WRAP.test(text[labelStart - 1] ?? "")) labelStart--;
					while (labelEnd < closeEnd && LABEL_WRAP.test(text[labelEnd] ?? "")) labelEnd++;
				}
				if (overlaps(start, end, ranges)) continue;
				const key = `${start}:${end}:${material.id}:${page ?? ""}`;
				if (seen.has(key)) continue;
				seen.add(key);
				candidates.push({ start, end, material, page, labelStart, labelEnd });
			}
		}
	}

	// Leftmost-longest: prefer the earliest start, then the widest span; drop overlaps.
	candidates.sort((a, b) => a.start - b.start || b.end - a.end);
	const out: CitationMatch[] = [];
	let cursor = 0;
	for (const c of candidates) {
		if (c.start < cursor) continue;
		out.push({ start: c.start, end: c.end, materialId: c.material.id, ...(c.page !== undefined ? { page: c.page } : {}), text: text.slice(c.labelStart, c.labelEnd) });
		cursor = c.end;
	}
	return out;
}

/** Markdown carrier for a citation: an inline-code span the renderer swaps for a clickable chip. */
const TOKEN = /^lh-cite\|([^|]+)\|(\d+)\|([\s\S]*)$/;
export const citationToken = (materialId: string, page: number, label: string) =>
	`\`lh-cite|${encodeURIComponent(materialId)}|${page}|${label.replace(/[`|]/g, "")}\``;
export function parseCitationToken(code: string): { materialId: string; page: number; label: string } | null {
	const m = TOKEN.exec(code);
	return m ? { materialId: decodeURIComponent(m[1]!), page: Number(m[2]), label: m[3]! } : null;
}

/** Rewrites matches as citation tokens (skipping fenced code) so the renderer shows them as chips. */
export function linkCitations(text: string, materials: readonly CitationMaterial[]): string {
	if (!materials.length) return text;
	return text.split(/(```[\s\S]*?(?:```|$))/g).map((chunk, i) => {
		if (i % 2 === 1) return chunk;
		const hits = findCitations(chunk, materials);
		let result = "", at = 0;
		for (const h of hits) {
			result += chunk.slice(at, h.start) + citationToken(h.materialId, h.page ?? 1, h.text);
			at = h.end;
		}
		return result + chunk.slice(at);
	}).join("");
}
