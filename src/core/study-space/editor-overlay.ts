/**
 * FIX B2 — the marker-overlay tokeniser used by the focused note textarea.
 *
 * `parseInline` (owned by the block-model agent) stays the source of truth for
 * simple code, bold, italic, strike and wiki tokens. This module fills the
 * gaps the overlay needs for standard Markdown: inline links and images,
 * autolinks, backslash escaping, nested/underscore emphasis, ordered-list
 * markers, `###`+ headings and code-fence languages. It is pure — no DOM, no
 * React — and the editor maps each token type to a CSS class by capitalising
 * its first letter (`link` → `inlineLink`).
 */
import { parseInline } from "./markdown-blocks.ts";

export type OverlayTokenType =
	| "text" | "bold" | "italic" | "boldItalic" | "code" | "strike" | "wiki"
	| "link" | "image" | "autolink" | "escape" | "ordered" | "heading" | "fence";

export interface OverlayToken {
	type: OverlayTokenType;
	/** Exact source, including markers, so tokens concatenate back to the input. */
	raw: string;
	/** Marker-free content where meaningful. */
	text: string;
}

const token = (type: OverlayTokenType, raw: string, text = raw): OverlayToken => ({ type, raw, text });

/** Syntax `parseInline` handles or that must not be re-tokenised inside. */
const PROTECTED_RE = /(```[\s\S]*?```)|(`[^`\n]*`)|(\[\[[^[\]\n]+\]\])|(\\[\\`*_{}[\]()#+\-.!|>~])/g;

/** Whole emphasis spans, including one that nests a single `*` inside `**`. */
const EMPHASIS_RE = /\*\*\*(?:(?!\*\*\*)[\s\S])+?\*\*\*|\*\*(?:(?!\*\*)[\s\S])+?\*\*|__(?:(?!__)[\s\S])+?__|_(?:(?!_)[\s\S])+?_/g;

/** Line and inline syntax left as text by `parseInline`. */
const EXTENDED_RE = new RegExp([
	"(^```[ \\t]*[A-Za-z0-9+#_-]*)", // 1: fence with optional language
	"(^[ \\t]*\\d+[.)][ \\t]+)", // 2: ordered-list marker
	"(^#{3,}[ \\t]+)", // 3: ###+ heading marker
	"(!\\[[^\\]\\n]*\\]\\([^)\\n]*\\))", // 4: image
	"(\\[[^\\]\\n]+\\]\\([^)\\n]+\\))", // 5: inline link
	"(<https?:\\/\\/[^>\\s]+>)", // 6: autolink
].join("|"), "gm");

function wrap(tokens: readonly OverlayToken[], type: OverlayTokenType): OverlayToken[] {
	return tokens.map((entry) => {
		if (entry.type === "text") return { ...entry, type };
		if (type === "bold" && entry.type === "italic") return { ...entry, type: "boldItalic" };
		if (type === "italic" && entry.type === "bold") return { ...entry, type: "boldItalic" };
		return entry;
	});
}

function extendedTokens(source: string): OverlayToken[] {
	const out: OverlayToken[] = [];
	let last = 0;
	EXTENDED_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = EXTENDED_RE.exec(source)) !== null) {
		if (match.index > last) out.push(token("text", source.slice(last, match.index)));
		const raw = match[0];
		if (match[1]) out.push(token("fence", raw, raw.replace(/^```[ \t]*/, "")));
		else if (match[2]) out.push(token("ordered", raw, raw.trim()));
		else if (match[3]) out.push(token("heading", raw, raw.trim()));
		else if (match[4]) out.push(token("image", raw));
		else if (match[5]) out.push(token("link", raw));
		else if (match[6]) out.push(token("autolink", raw));
		last = match.index + raw.length;
	}
	if (last < source.length) out.push(token("text", source.slice(last)));
	return out;
}

/** Parse a gap with A's parser, then extend its plain-text tokens. */
function parsedGap(gap: string): OverlayToken[] {
	if (!gap) return [];
	const out: OverlayToken[] = [];
	for (const entry of parseInline(gap)) {
		if (entry.type === "text") out.push(...extendedTokens(entry.raw));
		else out.push(token(entry.type, entry.raw, entry.text));
	}
	return out;
}

/** Split emphasis spans out so nested markers are styled, then parse the gaps. */
function emphasisTokens(source: string): OverlayToken[] {
	const out: OverlayToken[] = [];
	let last = 0;
	EMPHASIS_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = EMPHASIS_RE.exec(source)) !== null) {
		if (match.index > last) out.push(...parsedGap(source.slice(last, match.index)));
		const raw = match[0];
		if (raw.startsWith("***")) {
			out.push(token("boldItalic", raw, raw.slice(3, -3)));
		} else {
			const marker = raw.startsWith("**") ? "**" : raw.startsWith("__") ? "__" : "_";
			const type: OverlayTokenType = marker === "_" ? "italic" : "bold";
			const inner = raw.slice(marker.length, -marker.length);
			out.push(token(type, marker, ""), ...wrap(extendedTokens(inner), type), token(type, marker, ""));
		}
		last = match.index + raw.length;
	}
	if (last < source.length) out.push(...parsedGap(source.slice(last)));
	return out;
}

/** Full overlay tokens for a block's raw Markdown; the raw bytes are preserved. */
export function overlayTokens(text: string): OverlayToken[] {
	if (typeof text !== "string" || !text) return [];
	const out: OverlayToken[] = [];
	let last = 0;
	PROTECTED_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = PROTECTED_RE.exec(text)) !== null) {
		if (match.index > last) out.push(...emphasisTokens(text.slice(last, match.index)));
		const raw = match[0];
		if (match[1]) out.push(token("fence", raw, raw.slice(3).split("\n")[0]!.trim()));
		else if (match[2]) out.push(token("code", raw, raw.slice(1, -1)));
		else if (match[3]) out.push(token("wiki", raw, raw.slice(2, -2)));
		else out.push(token("escape", raw, raw.slice(1)));
		last = match.index + raw.length;
	}
	if (last < text.length) out.push(...emphasisTokens(text.slice(last)));
	return out;
}
