/**
 * FIX B2 — the small YAML frontmatter dialect notes use for their subject and
 * tag. It is deliberately a flat `key: value` map (with optional `[a, b]`
 * lists): enough to read and edit the fields the note tile writes, while
 * leaving every other key and the whole Markdown body byte-for-byte intact.
 * Pure: no IO, no DOM.
 */
export type FrontmatterValue = string | string[];
export interface NoteFrontmatter {
	subject?: string;
	tag?: string;
	tags?: string[];
	[key: string]: FrontmatterValue | undefined;
}

export interface ParsedFrontmatter {
	/** The parsed flat map; empty when the note has no frontmatter. */
	frontmatter: NoteFrontmatter;
	/** Exact delimiter block including its trailing newline, or "" when absent. */
	raw: string;
	/** Everything after the closing delimiter (leading blank lines trimmed). */
	body: string;
}

const valueOf = (raw: string): FrontmatterValue => {
	const trimmed = raw.trim();
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		return trimmed.slice(1, -1).split(",").map((item) => item.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
	}
	return trimmed.replace(/^["']|["']$/g, "");
};

/** Read the leading `---` block of a note. Malformed blocks are left in the body. */
export function parseFrontmatter(markdown: string): ParsedFrontmatter {
	const source = typeof markdown === "string" ? markdown.replace(/\r\n?/g, "\n") : "";
	if (!/^---[ \t]*\n/.test(source)) return { frontmatter: {}, raw: "", body: source };
	const lines = source.split("\n");
	let end = -1;
	for (let index = 1; index < lines.length; index++) {
		if (/^(---|\.\.\.)[ \t]*$/.test(lines[index]!)) { end = index; break; }
	}
	if (end < 0) return { frontmatter: {}, raw: "", body: source };
	const frontmatter: NoteFrontmatter = {};
	for (const line of lines.slice(1, end)) {
		const match = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
		if (match) frontmatter[match[1]!] = valueOf(match[2] ?? "");
	}
	const raw = lines.slice(0, end + 1).join("\n") + "\n";
	const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "");
	return { frontmatter, raw, body };
}

/** Serialise a flat map; unknown keys keep their position and value type. */
export function serializeFrontmatter(frontmatter: NoteFrontmatter): string {
	const lines = ["---"];
	for (const [key, value] of Object.entries(frontmatter)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) lines.push(`${key}: [${value.join(", ")}]`);
		else lines.push(`${key}: ${value}`);
	}
	lines.push("---");
	return lines.join("\n") + "\n";
}

/** Replace the note's frontmatter while keeping its body unchanged. */
export function withFrontmatter(markdown: string, patch: Partial<NoteFrontmatter>): string {
	const parsed = parseFrontmatter(markdown);
	const next: NoteFrontmatter = { ...parsed.frontmatter };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) delete next[key];
		else next[key] = value;
	}
	const body = parsed.body;
	return body ? `${serializeFrontmatter(next)}\n${body}` : serializeFrontmatter(next);
}

/** Reattach an exact delimiter block (from an earlier read) to a Markdown body. */
export function setRawFrontmatter(markdown: string, raw: string): string {
	const body = parseFrontmatter(markdown).body;
	if (!raw) return body;
	return body ? `${raw.replace(/\n+$/, "")}\n\n${body}` : raw.replace(/\n+$/, "") + "\n";
}

/** The body only, for tree/search display that should not show YAML keys. */
export const stripFrontmatter = (markdown: string): string => parseFrontmatter(markdown).body;
