/** Pure text-quality gate: drops OCR noise before the topic finder sees it, and rejects junk topic names. */

const SHORT = new Set("a i of to in on is it be as at by or if an we no so do go he me my up us the and for are not can one two any all its set map out per via vs but has had was you our how why who may use new old end non pre sub".split(" "));
const VOWELS = /[aeiouy]/g;

/** "good" real-looking word, "bad" gibberish, "skip" neutral (digits, symbols, single letters, math). */
function tokenKind(raw: string): "good" | "bad" | "skip" {
	const t = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
	if (!t || /\d/.test(t) || t.length === 1) return "skip";
	if (/[^A-Za-z'’-]/.test(t)) return /\p{L}/u.test(t) ? "bad" : "skip";
	const w = t.toLowerCase().replace(/['’-]/g, "");
	if (/[a-z][A-Z]/.test(t.replace(/^[A-Z]+(?=[A-Z][a-z])/, ""))) return "bad";
	if (t.length <= 3 && /^[A-Z]+$/.test(t) && t.length > 1 && !/[aeiou]/i.test(t)) return "skip"; // acronym like QFT
	if (w.length <= 2) return SHORT.has(w) ? "good" : "bad";
	const v = (w.match(VOWELS) ?? []).length;
	if (!v) return "bad";
	if (w.length === 3) return SHORT.has(w) || /[aeiouy]/.test(w[0]! + w[1]!) ? "good" : "bad";
	const ratio = v / w.length;
	if (ratio < 0.25 || ratio > 0.75) return "bad";
	if (/[^aeiouy]{5,}/.test(w) || /(.)\1\1/.test(w)) return "bad";
	return "good";
}

/** Is this line mostly real words? Lines with no judgeable words (formulas, numbers) are kept. */
export function isReadableLine(line: string): boolean {
	let good = 0, bad = 0;
	for (const tok of line.split(/\s+/)) {
		const k = tokenKind(tok);
		if (k === "good") good++; else if (k === "bad") bad++;
	}
	if (!good && !bad) return true;
	return good >= 1 && good / (good + bad) >= 0.7;
}

/** Keep only the readable lines of a page's text. */
export function cleanPageText(text: string): string {
	return text.split(/\r?\n/).filter((l) => !l.trim() || isReadableLine(l)).join("\n").trim();
}

/** Drop pages that are mostly noise (under half of their non-empty lines readable); clean the rest. */
export function cleanPages(pages: Readonly<Record<number, string>>): Record<number, string> {
	const out: Record<number, string> = {};
	for (const [k, text] of Object.entries(pages)) {
		const lines = text.split(/\r?\n/).filter((l) => l.trim());
		if (!lines.length) continue;
		const ok = lines.filter(isReadableLine).length;
		if (ok / lines.length < 0.5) continue;
		const cleaned = cleanPageText(text);
		if (cleaned) out[Number(k)] = cleaned;
	}
	return out;
}

const HEADER = /^(lecture|lec|week|chapter|part|section|class|session|lesson|unit|module|slide|page|day)\b\.?\s*[\divxlc]+\b/i;

/** Why a topic name is not acceptable, or null when it is a real subject name. */
export function topicNameProblem(name: string): string | null {
	const n = name.trim();
	if (n.length < 3) return "too short";
	if (HEADER.test(n)) return "it is a lecture/section header, name the subject matter instead";
	if (/\b(to|of|and|the|for|in|on|a|an|with)$/i.test(n)) return "it ends mid-phrase";
	if (!isReadableLine(n)) return "it is not made of real words";
	if (!/\p{L}{3}/u.test(n)) return "no real words";
	return null;
}
