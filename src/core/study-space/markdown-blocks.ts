/**
 * 02-T129 / 01-T145 — the pure block model behind the Markdown note editor.
 * No React, no DOM, no IO: the editor, the tile serializer and the node tests
 * share these rules.
 *
 * A note is a flat list of MarkdownBlocks. Block ids are their array indices,
 * so every edit is expressed as an index and no id allocation is needed. The
 * Markdown dialect is deliberately small — every block type below round-trips
 * exactly through `blocksToMarkdown`/`markdownToBlocks`.
 */

/** The 8 original types plus the 5 live-preview types added in T145. */
export type BlockType =
	| "paragraph" | "h1" | "h2" | "list" | "todo" | "quote" | "code" | "divider"
	| "toggle" | "callout" | "table" | "image" | "math";

export type CalloutTone = "note" | "tip" | "warning";

export interface BlockItem {
	text: string;
	done: boolean;
}

export interface MarkdownBlock {
	type: BlockType;
	text?: string;
	items?: BlockItem[];
	rows?: string[][];
	src?: string;
	alt?: string;
	tone?: CalloutTone;
}

export const BLOCK_TYPES: readonly BlockType[] = [
	"paragraph", "h1", "h2", "list", "todo", "quote", "code", "divider",
	"toggle", "callout", "table", "image", "math",
];

const CALLOUT_TONES: readonly CalloutTone[] = ["note", "tip", "warning"];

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
		if (typeof raw.src === "string") block.src = raw.src;
		if (typeof raw.alt === "string") block.alt = raw.alt;
		if (typeof raw.tone === "string" && CALLOUT_TONES.includes(raw.tone as CalloutTone)) block.tone = raw.tone as CalloutTone;
		if (Array.isArray(raw.items)) {
			block.items = raw.items.flatMap((entry): BlockItem[] => {
				if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
				const row = entry as Record<string, unknown>;
				if (typeof row.text !== "string") return [];
				return [{ text: row.text, done: row.done === true }];
			});
		}
		if (Array.isArray(raw.rows)) {
			block.rows = raw.rows.flatMap((entry): string[][] => {
				if (!Array.isArray(entry)) return [];
				return [entry.filter((cell): cell is string => typeof cell === "string")];
			});
		}
		blocks.push(block);
	}
	return blocks.length ? blocks : [emptyBlock()];
}

/** UTF-16 length is enough for the pure seam; the server injects the real byte count. */
export const blockBytes = (text: string): number => text.length;

// ── Serialization ────────────────────────────────────────────────────────────

const tidy = (line: string): string => line.replace(/\s+$/, "");

const itemLine = (item: BlockItem, todo: boolean): string => {
	const indent = /^[ \t]*/.exec(item.text)?.[0] ?? "";
	const text = item.text.slice(indent.length);
	return tidy(`${indent}- ${todo ? `[${item.done ? "x" : " "}] ` : ""}${text}`);
};

const tableLine = (rows: readonly string[][]): string => {
	const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
	const cells = (row: readonly string[]): string =>
		Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ");
	const lines = [`| ${cells(rows[0] ?? [])} |`, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`];
	for (let index = 1; index < rows.length; index++) lines.push(`| ${cells(rows[index]!)} |`);
	return lines.join("\n");
};

const blockLines = (block: MarkdownBlock): string[] => {
	if (!BLOCK_TYPES.includes(block.type)) return [];
	switch (block.type) {
		case "h1": return [tidy(`# ${block.text ?? ""}`)];
		case "h2": return [tidy(`## ${block.text ?? ""}`)];
		case "quote": return (block.text ?? "").split("\n").map((line) => tidy(`> ${line}`));
		case "callout": {
			const tone = (block.tone ?? "note").toUpperCase();
			const lines = (block.text ?? "").split("\n");
			return [tidy(`> [!${tone}]${lines[0] ? ` ${lines[0]}` : ""}`), ...lines.slice(1).map((line) => tidy(`> ${line}`))];
		}
		case "code": return ["```", ...(block.text ?? "").split("\n"), "```"];
		case "math": return ["$$", ...(block.text ?? "").split("\n"), "$$"];
		case "divider": return ["---"];
		case "toggle": return [tidy(`+ ${block.text ?? ""}`)];
		case "image": return [`![${block.alt ?? ""}](${block.src ?? ""})`];
		case "table": return block.rows && block.rows.length ? [tableLine(block.rows)] : [];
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

const isSeparatorRow = (cells: readonly string[]): boolean =>
	cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));

const tableCells = (line: string): string[] =>
	line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((cell) => cell.trim());

/**
 * Parse Markdown back into blocks. Consecutive list/todo rows form one block;
 * a blank line always starts a new block, so two adjacent lists separated by a
 * blank line stay two blocks (an exact round-trip). Tables are canonicalised
 * on the way in: alignment decorations are dropped and ragged rows are padded
 * to the widest row.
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
		if (/^\$\$\s*$/.test(line)) {
			const body: string[] = [];
			i++;
			while (i < lines.length && !/^\$\$\s*$/.test(lines[i]!)) body.push(lines[i++]!);
			if (i < lines.length) i++; // an unclosed $$ keeps its body as math text
			blocks.push({ type: "math", text: body.join("\n") });
			continue;
		}
		if (/^\|/.test(line)) {
			const raw: string[][] = [];
			while (i < lines.length && /^\s*\|/.test(lines[i]!)) raw.push(tableCells(lines[i++]!));
			const rows = raw.filter((cells) => !isSeparatorRow(cells));
			const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
			blocks.push({ type: "table", rows: rows.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? "")) });
			continue;
		}
		const image = /^!\[([^\]]*)\]\(([^)]*)\)\s*$/.exec(line);
		if (image) {
			blocks.push({ type: "image", alt: image[1]!, src: image[2]! });
			i++;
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
		const callout = /^>\s*\[!([A-Za-z]+)\](?:\s+(.*))?$/.exec(line);
		if (callout && CALLOUT_TONES.includes(callout[1]!.toLowerCase() as CalloutTone)) {
			const body = [tidy(callout[2] ?? "")];
			i++;
			while (i < lines.length && /^>\s?/.test(lines[i]!)) body.push(tidy(lines[i++]!.replace(/^>\s?/, "")));
			blocks.push({ type: "callout", tone: callout[1]!.toLowerCase() as CalloutTone, text: body.join("\n") });
			continue;
		}
		if (/^>\s?/.test(line)) {
			const quote: string[] = [];
			while (i < lines.length && /^>\s?/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^>\s?/, ""));
			blocks.push({ type: "quote", text: quote.join("\n") });
			continue;
		}
		const toggle = /^\+\s+(.*)$/.exec(line);
		if (toggle) {
			blocks.push({ type: "toggle", text: toggle[1]! });
			i++;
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
			if (current.trim() === "" || /^```/.test(current) || /^\$\$\s*$/.test(current) || /^\s*\|/.test(current)
				|| /^!\[[^\]]*\]\([^)]*\)\s*$/.test(current) || /^\+\s+/.test(current)
				|| /^---\s*$/.test(current) || /^#{1,2}\s/.test(current) || /^>\s?/.test(current) || /^[ \t]*-\s+/.test(current)) break;
			paragraph.push(current);
			i++;
		}
		blocks.push({ type: "paragraph", text: paragraph.join("\n") });
	}
	return blocks.length ? blocks : [emptyBlock()];
}

/** Move one block from `from` to `to` without mutating the input. */
export function reorderBlocks(blocks: readonly MarkdownBlock[], from: number, to: number): MarkdownBlock[] {
	if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0
		|| from >= blocks.length || to >= blocks.length || from === to) return blocks.slice();
	const next = blocks.slice();
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved!);
	return next;
}

// ── Slash command table ──────────────────────────────────────────────────────

export interface SlashCommand {
	/** Includes the leading slash, e.g. "/h1". */
	command: string;
	label: string;
	/** Lucide icon name, rendered by the shared editor. */
	icon: string;
	description: string;
	block: MarkdownBlock;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
	{ command: "/h1", label: "Heading 1", icon: "Heading1", description: "Large section heading", block: { type: "h1", text: "" } },
	{ command: "/h2", label: "Heading 2", icon: "Heading2", description: "Medium section heading", block: { type: "h2", text: "" } },
	{ command: "/list", label: "Bulleted list", icon: "List", description: "A simple bullet list", block: { type: "list", items: [{ text: "", done: false }] } },
	{ command: "/todo", label: "To-do list", icon: "ListTodo", description: "Track completed items", block: { type: "todo", items: [{ text: "", done: false }] } },
	{ command: "/quote", label: "Quote", icon: "Quote", description: "Set a passage apart", block: { type: "quote", text: "" } },
	{ command: "/code", label: "Code block", icon: "Code", description: "Fenced, highlighted code", block: { type: "code", text: "" } },
	{ command: "/divider", label: "Divider", icon: "Minus", description: "A horizontal rule", block: { type: "divider" } },
	{ command: "/toggle", label: "Toggle list", icon: "ChevronRight", description: "Collapsible detail", block: { type: "toggle", text: "" } },
	{ command: "/callout", label: "Callout", icon: "Lightbulb", description: "Note, tip or warning", block: { type: "callout", tone: "note", text: "" } },
	{ command: "/table", label: "Table", icon: "Table", description: "A small GFM table", block: { type: "table", rows: [["", ""], ["", ""]] } },
	{ command: "/image", label: "Image", icon: "Image", description: "Embed an image by URL", block: { type: "image", src: "", alt: "" } },
	{ command: "/math", label: "Math", icon: "Sigma", description: "Display equation block", block: { type: "math", text: "" } },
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
	const fresh: MarkdownBlock = { ...entry.block };
	if (entry.block.items) fresh.items = entry.block.items.map((item) => ({ ...item }));
	if (entry.block.rows) fresh.rows = entry.block.rows.map((row) => row.slice());
	next[index] = fresh;
	return next;
}

// ── Typing shortcuts ─────────────────────────────────────────────────────────

/**
 * Markdown typing shortcuts, matched at the start of a line. `# ` / `## ` →
 * headings, `- ` → list, `[ ] ` → todo, `> ` → quote, `` ``` `` → code, `+ ` →
 * toggle, `> [!note]` → callout and `$$` → math. A plain line returns null.
 */
export function markdownShortcut(line: string): MarkdownBlock | null {
	if (typeof line !== "string") return null;
	if (line.startsWith("```")) return { type: "code", text: "" };
	if (line === "$$") return { type: "math", text: "" };
	if (line.startsWith("## ")) return { type: "h2", text: line.slice(3) };
	if (line.startsWith("# ")) return { type: "h1", text: line.slice(2) };
	if (line.startsWith("- ")) return { type: "list", items: [{ text: line.slice(2), done: false }] };
	if (line.startsWith("[ ] ")) return { type: "todo", items: [{ text: line.slice(4), done: false }] };
	if (line.startsWith("+ ")) return { type: "toggle", text: line.slice(2) };
	const callout = /^>\s*\[!(note|tip|warning)\](?:\s+(.*))?$/i.exec(line);
	if (callout) return { type: "callout", tone: callout[1]!.toLowerCase() as CalloutTone, text: callout[2] ?? "" };
	if (line.startsWith("> ")) return { type: "quote", text: line.slice(2) };
	return null;
}

// ── Inline tokens (focused-block overlay) ────────────────────────────────────

export type InlineTokenType = "text" | "bold" | "italic" | "code" | "strike" | "wiki";

export interface InlineToken {
	type: InlineTokenType;
	/** The raw source, including its markers. */
	raw: string;
	/** The marker-free content. */
	text: string;
}

/** Split Markdown inline syntax into tokens without losing any source bytes. */
export function parseInline(text: string): InlineToken[] {
	const source = typeof text === "string" ? text : "";
	const tokens: InlineToken[] = [];
	const pattern = /(`[^`]*`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\*[^*\n]+\*)|(\[\[[^[\]\n]+\]\])/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(source)) !== null) {
		if (match.index > last) tokens.push({ type: "text", raw: source.slice(last, match.index), text: source.slice(last, match.index) });
		const raw = match[0];
		const type: InlineTokenType = match[1] ? "code"
			: match[2] ? "bold"
			: match[3] ? "strike"
			: match[4] ? "italic"
			: "wiki";
		const inner = raw.startsWith("`") ? raw.slice(1, -1)
			: raw.startsWith("[[") ? raw.slice(2, -2)
			: raw.startsWith("**") ? raw.slice(2, -2)
			: raw.startsWith("~~") ? raw.slice(2, -2)
			: raw.slice(1, -1);
		tokens.push({ type, raw, text: inner });
		last = match.index + raw.length;
	}
	if (last < source.length) tokens.push({ type: "text", raw: source.slice(last), text: source.slice(last) });
	return tokens;
}
