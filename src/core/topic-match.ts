/**
 * T183 — matching topic names across subjects (pure, no IO, no clock, no model).
 *
 * The owner's library has the same idea named slightly differently in different
 * subjects ("Machine learning basics" ↔ "Introduction to machine learning"), and
 * near-misses that should be related but not merged ("Introduction to Machines").
 * Every rule here is deterministic so the server can run it at startup, on every
 * topic create/rename, and in tests without a configured model.
 */
import type { LinkRelation } from "./study/links.ts";

/** Leading/loose words that carry no meaning about the topic itself. Longest first. */
const FILLER = [
	"introduction to", "intro to", "fundamentals of", "overview of", "basics of",
	"introduction", "fundamentals", "overview", "basics", "an", "the", "of",
] as const;
/** A tiny, explicit acronym table; expansion is applied to whole names and single tokens. */
export const ACRONYMS: Readonly<Record<string, string>> = {
	ml: "machine learning",
	ai: "artificial intelligence",
	nn: "neural networks",
	os: "operating systems",
	stats: "statistics",
};

const normaliseWord = (word: string): string => {
	const lower = word.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	// Simple plural: only words ending in s, not ss/us/is, and not a one-letter stem.
	if (lower.length > 3 && lower.endsWith("s") && !/(ss|us|is)$/.test(lower)) return lower.slice(0, -1);
	return lower;
};

/** Stable comparison key: lowercase, filler removed, plurals singularised, whitespace collapsed. */
export function normaliseTopicName(name: string): string {
	let text = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	for (const word of FILLER) {
		if (word.includes(" ")) text = text.split(word).join(" ");
		else text = text.split(new RegExp(`\\b${word}\\b`, "g")).join(" ");
	}
	text = text.split(/\s+/).filter(Boolean).map(normaliseWord).join(" ");
	// Expand multi-word names first ("ml" → "machine learning"), then leftover single tokens.
	for (const [short, long] of Object.entries(ACRONYMS)) {
		if (text === short) text = long;
		else text = text.replace(new RegExp(`\\b${short}\\b`, "g"), long);
	}
	return text.replace(/\s+/g, " ").trim();
}

/** Tokens of a normalised name, acronym-expanded. */
export function topicTokens(name: string): string[] {
	return normaliseTopicName(name).split(" ").filter(Boolean);
}

export interface TopicMatch {
	relation: LinkRelation;
	score: number;
	reason: string;
}

/**
 * Compare two topic names. `sameSubject` pairs are NEVER matched. Returns null
 * when the names have nothing in common. Equal normalised names ⇒ `same`;
 * high token overlap (Jaccard ≥ 0.6, or one name's tokens contained in the
 * other's) ⇒ `related`.
 */
export function matchTopics(a: string, b: string, sameSubject = false): TopicMatch | null {
	if (sameSubject) return null;
	const ka = normaliseTopicName(a), kb = normaliseTopicName(b);
	if (!ka || !kb) return null;
	if (ka === kb) return { relation: "same", score: 1, reason: "same name" };
	const ta = new Set(ka.split(" ")), tb = new Set(kb.split(" "));
	let shared = 0;
	for (const token of ta) if (tb.has(token)) shared++;
	if (!shared) return null;
	const jaccard = shared / (ta.size + tb.size - shared);
	const contained = (ta.size <= tb.size && shared === ta.size) || (tb.size <= ta.size && shared === tb.size);
	if (jaccard >= 0.6 || contained) return { relation: "related", score: Math.round(jaccard * 1000) / 1000, reason: "shared topic name" };
	return null;
}
