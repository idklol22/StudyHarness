/**
 * 02-T129 — the pure block model behind the Markdown note tile. No React, no
 * DOM, no IO: the tile serializer and the node tests share these rules.
 *
 * A note is a flat list of MarkdownBlocks. Block ids are their array indices,
 * so every edit is expressed as an index and no id allocation is needed. The
 * Markdown dialect is deliberately small — the eight block types below
 * round-trip exactly through `blocksToMarkdown`/`markdownToBlocks`.
 */
export type BlockType = "paragraph" | "h1" | "h2" | "list" | "todo" | "quote" | "code" | "divider";

export interface BlockItem {
	text: string;
	done: boolean;
}

export interface MarkdownBlock {
	type: BlockType;
	text?: string;
	items?: BlockItem[];
}

export const BLOCK_TYPES: readonly BlockType[] = ["paragraph", "h1", "h2", "list", "todo", "quote", "code", "divider"];

export const emptyBlock = (): MarkdownBlock => ({ type: "paragraph", text: "" });

/**
 * Defensive read of persisted tile state: a string is Markdown, an array of
 * well-formed blocks is a block list, anything else (null, a number, a map)
 * resets to one empty paragraph. The input is never mutated.
 */
export function blocksFromState(value: unknown): MarkdownBlock[] {
	if (typeof value === "string") return markdownToBlocks(value);
	if (!Array.isArray(value)) return [emptyBlock()];
	const blocks: MarkdownBlock[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const raw = item as Record<string, unknown>;
		if (!BLOCK_TYPES.includes(raw.type as BlockType)) continue;
		const block: MarkdownBlock = { type: raw.type as BlockType };
		if (typeof raw.text === "string") block.text = raw.text;
		if (Array.isArray(raw.items)) {
			block.items = raw.items.flatMap((entry): BlockItem[] => {
				if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
				const row = entry as Record<string, unknown>;
				if (typeof row.text !== "string") return [];
				return [{ text: row.text, done: row.done === true }];
			});
		}
		blocks.push(block);
	}
	return blocks.length ? blocks : [emptyBlock()];
}

/** UTF-16 length is enough for the pure seam; the server injects the real byte count. */
export const blockBytes = (text: string): number => text.length;

// ── Serialization ────────────────────────────────────────────────────────────

const itemLine = (item: BlockItem, todo: boolean): string => {
	const indent = /^[ \t]*/.exec(item.text)?.[0] ?? "";
	const text = item.text.slice(indent.length);
	return `${indent}- ${todo ? `[${item.done ? "x" : " "}] ` : ""}${text}`.replace(/\s+$/, "");
};

const blockLines = (block: MarkdownBlock): string[] => {
	if (!BLOCK_TYPES.includes(block.type)) return [];
	switch (block.type) {
		case "h1": return [`# ${block.text ?? ""}`.replace(/\s+$/, "")];
		case "h2": return [`## ${block.text ?? ""}`.replace(/\s+$/, "")];
		case "quote": return (block.text ?? "").split("\n").map((line) => `> ${line}`.replace(/\s+$/, ""));
		case "code": return ["```", ...(block.text ?? "").split("\n"), "```"];
		case "divider": return ["---"];
		case "list": return (block.items ?? []).map((item) => itemLine(item, false));
		case "todo": return (block.items ?? []).map((item) => itemLine(item, true));
		default: return (block.text ?? "").split("\n");
	}
};

/** Standard Markdown for the supported blocks. Unknown block types are ignored. */
export function blocksToMarkdown(blocks: readonly MarkdownBlock[]): string {
	const chunks: string[] = [];
	for (const block of blocks) {
		const lines = blockLines(block);
		if (lines.length) chunks.push(lines.join("\n"));
	}
	return chunks.join("\n\n").replace(/\n+$/, "");
}

/**
 * Parse Markdown back into blocks. Consecutive list/todo rows form one block;
 * a blank line always starts a new block, so two adjacent lists separated by a
 * blank line stay two blocks (an exact round-trip).
 */
export function markdownToBlocks(markdown: string): MarkdownBlock[] {
	const src = typeof markdown === "string" ? markdown.replace(/\r\n?/g, "\n") : "";
	const lines = src.replace(/\n+$/, "").split("\n");
	const blocks: MarkdownBlock[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.trim() === "") {
			// A blank line is an explicit block boundary. Emit an empty paragraph
			// only when it is the sole content (an empty note).
			if (blocks.length === 0 && i === lines.length - 1) blocks.push({ type: "paragraph", text: "" });
			i++;
			continue;
		}
		if (/^```/.test(line)) {
			const body: string[] = [];
			i++;
			while (i < lines.length && !/^```/.test(lines[i]!)) body.push(lines[i++]!);
			if (i < lines.length) i++; // the closing fence
			blocks.push({ type: "code", text: body.join("\n") });
			continue;
		}
		if (/^---\s*$/.test(line)) {
			blocks.push({ type: "divider" });
			i++;
			continue;
		}
		const heading = /^(#{1,2})\s+(.*)$/.exec(line);
		if (heading) {
			blocks.push({ type: heading[1]!.length === 1 ? "h1" : "h2", text: heading[2]! });
			i++;
			continue;
		}
		if (/^>\s?/.test(line)) {
			const quote: string[] = [];
			while (i < lines.length && /^>\s?/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^>\s?/, ""));
			blocks.push({ type: "quote", text: quote.join("\n") });
			continue;
		}
		const row = /^([ \t]*)-\s+(.*)$/.exec(line);
		if (row) {
			const kind: "list" | "todo" = /^\[[ xX]\]\s/.test(row[2]!) ? "todo" : "list";
			const items: BlockItem[] = [];
			while (i < lines.length) {
				const next = /^([ \t]*)-\s+(.*)$/.exec(lines[i]!);
				if (!next) break;
				const todoMatch = /^\[([ xX])\]\s(.*)$/.exec(next[2]!);
				if (todoMatch) {
					items.push({ text: `${next[1]}${todoMatch[2]!}`, done: todoMatch[1]!.toLowerCase() === "x" });
				} else {
					items.push({ text: `${next[1]}${next[2]!}`, done: false });
				}
				i++;
			}
			blocks.push(kind === "todo"
				? { type: "todo", items: items.map((item) => ({ text: item.text, done: item.done })) }
				: { type: "list", items: items.map((item) => ({ text: item.text, done: false })) });
			continue;
		}
		const paragraph: string[] = [];
		while (i < lines.length) {
			const current = lines[i]!;
			if (current.trim() === "" || /^```/.test(current) || /^---\s*$/.test(current)
				|| /^#{1,2}\s/.test(current) || /^>\s?/.test(current) || /^[ \t]*-\s+/.test(current)) break;
			paragraph.push(current);
			i++;
		}
		blocks.push({ type: "paragraph", text: paragraph.join("\n") });
	}
	return blocks.length ? blocks : [emptyBlock()];
}

// ── Slash command table ──────────────────────────────────────────────────────

export interface SlashCommand {
	/** Includes the leading slash, e.g. "/h1". */
	command: string;
	label: string;
	block: MarkdownBlock;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
	{ command: "/h1", label: "Heading 1", block: { type: "h1", text: "" } },
	{ command: "/h2", label: "Heading 2", block: { type: "h2", text: "" } },
	{ command: "/list", label: "Bulleted list", block: { type: "list", items: [{ text: "", done: false }] } },
	{ command: "/todo", label: "To-do list", block: { type: "todo", items: [{ text: "", done: false }] } },
	{ command: "/quote", label: "Quote", block: { type: "quote", text: "" } },
	{ command: "/code", label: "Code block", block: { type: "code", text: "" } },
	{ command: "/divider", label: "Divider", block: { type: "divider" } },
];

/** Normalize a typed command: trim, lower-case, keep the leading slash. */
export function normalizeSlash(command: string): string {
	const trimmed = typeof command === "string" ? command.trim().toLowerCase() : "";
	return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The full command a line consists of, e.g. "/H1" → "/h1"; null otherwise. */
export function slashCommandAt(line: string): string | null {
	const trimmed = typeof line === "string" ? line.trim() : "";
	if (!trimmed.startsWith("/")) return null;
	if (!/^\/\S+$/.test(trimmed)) return null; // entire content is the command
	const normalized = normalizeSlash(trimmed);
	return SLASH_COMMANDS.some((entry) => entry.command === normalized) ? normalized : null;
}

/** Replace the block at `index`; an unknown command returns the input unchanged. */
export function applySlashCommand(blocks: readonly MarkdownBlock[], index: number, command: string): MarkdownBlock[] {
	const normalized = normalizeSlash(command);
	const entry = SLASH_COMMANDS.find((item) => item.command === normalized);
	if (!entry || !Number.isInteger(index) || index < 0 || index >= blocks.length) return blocks as MarkdownBlock[];
	const next = blocks.slice();
	next[index] = { ...entry.block, ...(entry.block.items ? { items: entry.block.items.map((item) => ({ ...item })) } : {}) };
	return next;
}

// ── Typing shortcuts ─────────────────────────────────────────────────────────

/**
 * Markdown typing shortcuts, matched at the start of a line. `# ` / `## ` →
 * headings, `- ` → list, `[ ] ` → todo, `> ` → quote, `` ``` `` → code.
 * A plain line returns null.
 */
export function markdownShortcut(line: string): MarkdownBlock | null {
	if (typeof line !== "string") return null;
	if (line.startsWith("```")) return { type: "code", text: "" };
	if (line.startsWith("## ")) return { type: "h2", text: line.slice(3) };
	if (line.startsWith("# ")) return { type: "h1", text: line.slice(2) };
	if (line.startsWith("- ")) return { type: "list", items: [{ text: line.slice(2), done: false }] };
	if (line.startsWith("[ ] ")) return { type: "todo", items: [{ text: line.slice(4), done: false }] };
	if (line.startsWith("> ")) return { type: "quote", text: line.slice(2) };
	return null;
}
