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
const LEAD_WORD = /[A-Za-z0-9_.-]/;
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

/** Outer edge of the emphasis run touching `at`, walking in `dir` (`-1` back, `1` forward). */
function emphasisEdge(text: string, at: number, dir: -1 | 1): number {
	let p = at;
	if (dir < 0) while (p > 0 && EMPHASIS.test(text[p - 1] ?? "")) p--;
	else while (p < text.length && EMPHASIS.test(text[p] ?? "")) p++;
	return p;
}

/** Is there a bracket/quote — not an emphasis marker — in the wrapper run on this side? */
function hasBracket(text: string, at: number, dir: -1 | 1, wrap: RegExp): boolean {
	let p = at;
	while (p >= 0 && p < text.length && wrap.test(text[p] ?? "")) {
		if (!EMPHASIS.test(text[p] ?? "")) return true;
		p += dir;
	}
	return false;
}

interface SideRun { chars: string; outside: string }

/**
 * Wrapper layers immediately around a name: inner emphasis, at most one
 * bracket/quote that has a partner on the other side, then any emphasis
 * outside that bracket. `outside` is the character past the whole run; a run
 * glued to a word char there is consumed only one char deep by the caller so
 * it cannot swallow the neighbouring word or a second citation's markers.
 */
function leadWrapperRun(text: string, nameStart: number, hasPartnerBracket: boolean): SideRun {
	let p = nameStart;
	let chars = "";
	while (p > 0 && EMPHASIS.test(text[p - 1] ?? "")) chars += text[--p]!;
	if (hasPartnerBracket && p > 0 && OPEN_WRAP.test(text[p - 1] ?? "") && !EMPHASIS.test(text[p - 1] ?? "")) chars += text[--p]!;
	while (p > 0 && EMPHASIS.test(text[p - 1] ?? "")) chars += text[--p]!;
	return { chars, outside: p > 0 ? text[p - 1]! : "" };
}

function trailWrapperRun(text: string, spanEnd: number, hasPartnerBracket: boolean): SideRun {
	let p = spanEnd;
	let chars = "";
	while (p < text.length && EMPHASIS.test(text[p] ?? "")) chars += text[p++];
	if (hasPartnerBracket && p < text.length && CLOSE_WRAP.test(text[p] ?? "") && !EMPHASIS.test(text[p] ?? "")) chars += text[p++];
	while (p < text.length && EMPHASIS.test(text[p] ?? "")) chars += text[p++];
	return { chars, outside: p < text.length ? text[p]! : "" };
}

interface Candidate { start: number; end: number; material: CitationMaterial; page?: number; label: string }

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
				// emphasis markers touching the name is a wrapper, not a word char —
				// but only when it is paired and not attached to a word. `*` is never a
				// word char, so the original adjacent check already accepts it; `_`
				// needs the run test or `__name__` would be rejected by NAME_TAIL.
				const emLead = emphasisEdge(text, i, -1);
				const emTrailName = emphasisEdge(text, nameEnd, 1);
				const pairedEm = emLead < i && emTrailName > nameEnd;
				if (i > 0 && LEAD_WORD.test(text[i - 1] ?? "")) {
					const ch = text[i - 1]!;
					const outside = emLead > 0 ? text[emLead - 1]! : "";
					if (!(ch === "_" && pairedEm && !LEAD_WORD.test(outside))) continue;
				}
				if (nameEnd < text.length && NAME_TAIL.test(text[nameEnd] ?? "")) {
					const ch = text[nameEnd]!;
					const outside = emTrailName < text.length ? text[emTrailName]! : "";
					if (!(ch === "_" && pairedEm && !NAME_TAIL.test(outside))) continue;
				}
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

				// Paired wrapper consumption: emphasis runs are swallowed by the
				// match so no marker renders, a bracket/quote survives in the chip
				// label only when it has a partner on the other side, and a run
				// glued to a neighbouring word or match is consumed one char deep.
				const openBracket = hasBracket(text, i - 1, -1, OPEN_WRAP);
				const closeBracket = hasBracket(text, end, 1, CLOSE_WRAP);
				const lead = leadWrapperRun(text, i, closeBracket);
				const trail = trailWrapperRun(text, end, openBracket);
				const takeLead = lead.outside && LEAD_WORD.test(lead.outside) ? 1 : lead.chars.length;
				const takeTrail = trail.outside && NAME_TAIL.test(trail.outside) ? 1 : trail.chars.length;
				const start = i - takeLead;
				end += takeTrail;

				// The label keeps brackets/quotes but drops only emphasis markers;
				// underscores inside the file name itself are never removed.
				let label = "";
				for (let p = start; p < end; p++) {
					if ((p < i || p >= nameEnd) && EMPHASIS.test(text[p] ?? "")) continue;
					label += text[p];
				}
				if (overlaps(start, end, ranges)) continue;
				const key = `${start}:${end}:${material.id}:${page ?? ""}`;
				if (seen.has(key)) continue;
				seen.add(key);
				candidates.push({ start, end, material, page, label });
			}
		}
	}

	// Leftmost-longest: prefer the earliest start, then the widest span; drop overlaps.
	candidates.sort((a, b) => a.start - b.start || b.end - a.end);
	const out: CitationMatch[] = [];
	let cursor = 0;
	for (const c of candidates) {
		if (c.start < cursor) continue;
		out.push({ start: c.start, end: c.end, materialId: c.material.id, ...(c.page !== undefined ? { page: c.page } : {}), text: c.label });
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
