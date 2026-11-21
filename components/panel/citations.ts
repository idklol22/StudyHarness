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

interface Candidate { start: number; end: number; material: CitationMaterial; page?: number }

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
				// Word boundaries: a name must not be a slice of a longer word.
				if (i > 0 && /[A-Za-z0-9_.-]/.test(text[i - 1] ?? "")) continue;
				if (nameEnd < text.length && NAME_TAIL.test(text[nameEnd] ?? "")) continue;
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
				let start = i;
				const close = text[end] ?? "";
				if (CLOSE_WRAP.test(close)) {
					// `[label](url)` is a markdown link, not a bare bracketed name.
					if (close === "]" && text[end + 1] === "(") continue;
					end += 1;
					const open = text[start - 1] ?? "";
					if (start > 0 && OPEN_WRAP.test(open)) start -= 1;
				}
				if (overlaps(start, end, ranges)) continue;
				const key = `${start}:${end}:${material.id}:${page ?? ""}`;
				if (seen.has(key)) continue;
				seen.add(key);
				candidates.push({ start, end, material, page });
			}
		}
	}

	// Leftmost-longest: prefer the earliest start, then the widest span; drop overlaps.
	candidates.sort((a, b) => a.start - b.start || b.end - a.end);
	const out: CitationMatch[] = [];
	let cursor = 0;
	for (const c of candidates) {
		if (c.start < cursor) continue;
		out.push({ start: c.start, end: c.end, materialId: c.material.id, ...(c.page !== undefined ? { page: c.page } : {}), text: text.slice(c.start, c.end) });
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
