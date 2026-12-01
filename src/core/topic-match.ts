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
/**
 * A tiny, explicit acronym table. Each KEY expands to a whitespace-separated
 * PHRASE. Expansion happens on tokens BEFORE singularisation, so every expanded
 * token goes through exactly the same normalisation as a literal name. That is
 * why `nn` → "neural networks" and a typed "Neural networks" both end up as the
 * identical key "neural network" (fix for the four broken acronym entries).
 */
export const ACRONYMS: Readonly<Record<string, string>> = {
	ml: "machine learning",
	ai: "artificial intelligence",
	nn: "neural networks",
	os: "operating systems",
	stats: "statistics",
};
/**
 * Conservative stem map for words the simple plural rule cannot align
 * ("statistics" → "statistic" but "statistical" ends in a consonant). This is
 * what lets "Basics of statistics" relate to "Statistical Methods in AI"
 * without stemming unrelated words.
 */
const STEMS: Readonly<Record<string, string>> = { statistical: "statistic" };

/** Lowercase, strip non-alphanumerics and collapse whitespace to single spaces. */
const clean = (value: string): string => String(value ?? "").toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * One token's comparison form. Simple plural (words ending in `s` but not
 * `ss`/`us`/`is`, with a stem longer than one letter), then a conservative stem.
 */
const normaliseWord = (word: string): string => {
	const lower = clean(word);
	if (!lower) return "";
	const stemmed = lower.length > 3 && lower.endsWith("s") && !/(ss|us|is)$/.test(lower) ? lower.slice(0, -1) : lower;
	return STEMS[stemmed] ?? stemmed;
};

/**
 * Stable comparison key: lowercase, filler removed, acronyms expanded,
 * plurals singularised, a few conservative stems, whitespace collapsed.
 */
export function normaliseTopicName(name: string): string {
	let text = clean(name);
	for (const word of FILLER) {
		if (word.includes(" ")) text = text.split(word).join(" ");
		else text = text.split(new RegExp(`\\b${word}\\b`, "g")).join(" ");
	}
	const tokens: string[] = [];
	for (const token of text.split(/\s+/).filter(Boolean)) {
		const expansion = ACRONYMS[token];
		if (expansion) tokens.push(...expansion.split(/\s+/).filter(Boolean));
		else tokens.push(token);
	}
	return tokens.map(normaliseWord).filter(Boolean).join(" ");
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
