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

/** The 8 original types, the 5 live-preview types added in T145, and the
 *  standard-Markdown blocks the small dialect used to lose (FIX A): h3..h6,
 *  ordered lists, and fenced-code info strings. */
export type BlockType =
	| "paragraph" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
	| "list" | "ordered" | "todo" | "quote" | "code" | "divider"
	| "toggle" | "callout" | "table" | "image" | "math";

/** The five GitHub alert kinds the renderer already accepts in chat; the note
 *  dialect must round-trip all of them, not just three. */
export type CalloutTone = "note" | "tip" | "important" | "warning" | "caution";
export type TableAlignment = "left" | "center" | "right" | null;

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
	/** Fenced-code info string (language plus any metastring), without the ```. */
	lang?: string;
	/** Per-column GFM alignment, parallel to `rows`; null means no alignment. */
	align?: TableAlignment[];
	/** Ordered-list first number when it is not the canonical 1. */
	start?: number;
}

export const BLOCK_TYPES: readonly BlockType[] = [
	"paragraph", "h1", "h2", "h3", "h4", "h5", "h6",
	"list", "ordered", "todo", "quote", "code", "divider",
	"toggle", "callout", "table", "image", "math",
];

const CALLOUT_TONES: readonly CalloutTone[] = ["note", "tip", "important", "warning", "caution"];
const ALIGNMENTS: readonly Exclude<TableAlignment, null>[] = ["left", "center", "right"];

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
		if (typeof raw.lang === "string") block.lang = raw.lang;
		if (typeof raw.start === "number" && Number.isFinite(raw.start)) block.start = raw.start;
		if (Array.isArray(raw.align)) {
			block.align = raw.align.map((value) => ALIGNMENTS.includes(value as Exclude<TableAlignment, null>)
				? value as Exclude<TableAlignment, null> : null);
		}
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

/** Strip incidental trailing whitespace, but KEEP two-or-more trailing spaces:
 *  in CommonMark they are a hard line break, and `tidy()` used to destroy them
 *  (FIX A). Tabs/stray single spaces are still removed. */
const tidy = (line: string): string =>
	line.replace(/[ \t]+$/, (trailing) => (/ {2,}$/.test(trailing) ? trailing : ""));

const itemLine = (item: BlockItem, todo: boolean, number?: number): string => {
	const indent = /^[ \t]*/.exec(item.text)?.[0] ?? "";
	const text = item.text.slice(indent.length);
	const marker = number === undefined ? "-" : `${number}.`;
	return tidy(`${indent}${marker} ${todo ? `[${item.done ? "x" : " "}] ` : ""}${text}`);
};

const alignmentCell = (alignment: TableAlignment): string =>
	alignment === "left" ? ":---" : alignment === "center" ? ":---:" : alignment === "right" ? "---:" : "---";

const tableLine = (block: MarkdownBlock): string => {
	const rows = block.rows ?? [];
	const align = block.align ?? [];
	const width = Math.max(rows.reduce((max, row) => Math.max(max, row.length), 0), align.length);
	const cells = (row: readonly string[]): string =>
		Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ");
	const lines = [
		`| ${cells(rows[0] ?? [])} |`,
		`| ${Array.from({ length: width }, (_, index) => alignmentCell(align[index] ?? null)).join(" | ")} |`,
	];
	for (let index = 1; index < rows.length; index++) lines.push(`| ${cells(rows[index]!)} |`);
	return lines.join("\n");
};

const heading = (level: number, text: string): string => `${"#".repeat(level)} ${tidy(text)}`;

const blockLines = (block: MarkdownBlock): string[] => {
	if (!BLOCK_TYPES.includes(block.type)) return [];
	switch (block.type) {
		case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
			return [heading(Number(block.type[1]), block.text ?? "")];
		case "quote": return (block.text ?? "").split("\n").map((line) => tidy(`> ${line}`));
		case "callout": {
			const tone = (block.tone ?? "note").toUpperCase();
			const lines = (block.text ?? "").split("\n");
			return [tidy(`> [!${tone}]${lines[0] ? ` ${lines[0]}` : ""}`), ...lines.slice(1).map((line) => tidy(`> ${line}`))];
		}
		case "code": return ["```" + (block.lang ?? ""), ...(block.text ?? "").split("\n"), "```"];
		case "math": return ["$$", ...(block.text ?? "").split("\n"), "$$"];
		// A non-canonical divider marker is stored in `text` so `***`/`___`
		// round-trip byte-for-byte; `---` stays the canonical bare divider.
		case "divider": return [block.text && block.text !== "---" ? block.text : "---"];
		case "toggle": return [tidy(`+ ${block.text ?? ""}`)];
		case "image": return [`![${block.alt ?? ""}](${block.src ?? ""})`];
		case "table": return block.rows && block.rows.length ? [tableLine(block)] : [];
		case "list": return (block.items ?? []).map((item) => itemLine(item, false));
		case "ordered": return (block.items ?? []).map((item, index) => itemLine(item, false, (block.start ?? 1) + index));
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

const alignmentOf = (cell: string): TableAlignment => {
	const trimmed = cell.trim();
	const left = trimmed.startsWith(":");
	const right = trimmed.endsWith(":");
	return left && right ? "center" : left ? "left" : right ? "right" : null;
};

const FENCE_OPEN = /^```(.*)$/;
const FENCE_CLOSE = /^```\s*$/;
const MATH_DELIM = /^\$\$\s*$/;
const DIVIDER = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const IMAGE = /^!\[([^\]]*)\]\(([^)]*)\)\s*$/;
const CALLOUT = /^>\s*\[!([A-Za-z]+)\](?:\s+(.*))?$/;
const ORDERED = /^([ \t]*)(\d+)\.\s+(.*)$/;
const BARE_TODO = /^([ \t]*)\[([ xX])\]\s+(.*)$/;
const BULLET = /^([ \t]*)-\s+(.*)$/;
const TODO_MARKER = /^\[([ xX])\]\s+(.*)$/;

type ItemKind = "list" | "ordered" | "todo";
interface ParsedItem { kind: ItemKind; indent: string; text: string; done: boolean }

/** One item from a bullet, ordered, or to-do line. Both `- [ ] task` and the
 *  bare `[ ] task` typing-shortcut prefix are accepted (FIX A); the canonical
 *  serialization is always `- [ ] task`. */
function readItem(line: string): ParsedItem | null {
	const ordered = ORDERED.exec(line);
	if (ordered) return { kind: "ordered", indent: ordered[1]!, text: ordered[3]!, done: false };
	const bare = BARE_TODO.exec(line);
	if (bare) return { kind: "todo", indent: bare[1]!, text: bare[3]!, done: bare[2]!.toLowerCase() === "x" };
	const bullet = BULLET.exec(line);
	if (!bullet) return null;
	const todo = TODO_MARKER.exec(bullet[2]!);
	if (todo) return { kind: "todo", indent: bullet[1]!, text: todo[2]!, done: todo[1]!.toLowerCase() === "x" };
	return { kind: "list", indent: bullet[1]!, text: bullet[2]!, done: false };
}

/**
 * Parse Markdown back into blocks. Consecutive list/todo rows form one block;
 * a blank line always starts a new block, so two adjacent lists separated by a
 * blank line stay two blocks (an exact round-trip). GFM table alignment is
 * preserved; ragged rows are padded to the widest row. Fenced-code info
 * strings, h3–h6, ordered lists, `***`/`___` dividers and all five callout
 * kinds are understood (FIX A).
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
		if (FENCE_OPEN.test(line)) {
			const lang = FENCE_OPEN.exec(line)![1]!.trim();
			const body: string[] = [];
			i++;
			while (i < lines.length && !FENCE_CLOSE.test(lines[i]!)) body.push(lines[i++]!);
			if (i < lines.length) i++; // the closing fence
			const block: MarkdownBlock = { type: "code", text: body.join("\n") };
			if (lang) block.lang = lang;
			blocks.push(block);
			continue;
		}
		if (MATH_DELIM.test(line)) {
			const body: string[] = [];
			i++;
			while (i < lines.length && !MATH_DELIM.test(lines[i]!)) body.push(lines[i++]!);
			if (i < lines.length) i++; // an unclosed $$ keeps its body as math text
			blocks.push({ type: "math", text: body.join("\n") });
			continue;
		}
		if (/^\|/.test(line)) {
			const raw: string[][] = [];
			while (i < lines.length && /^\s*\|/.test(lines[i]!)) raw.push(tableCells(lines[i++]!));
			const separator = raw.find(isSeparatorRow) ?? [];
			const align = separator.map(alignmentOf);
			const rows = raw.filter((cells) => !isSeparatorRow(cells));
			const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
			const block: MarkdownBlock = {
				type: "table",
				rows: rows.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? "")),
			};
			if (align.some((value) => value !== null)) block.align = Array.from({ length: width }, (_, c) => align[c] ?? null);
			blocks.push(block);
			continue;
		}
		const image = IMAGE.exec(line);
		if (image) {
			blocks.push({ type: "image", alt: image[1]!, src: image[2]! });
			i++;
			continue;
		}
		if (DIVIDER.test(line)) {
			const marker = line.trim();
			blocks.push(marker === "---" ? { type: "divider" } : { type: "divider", text: marker });
			i++;
			continue;
		}
		const headingMatch = HEADING.exec(line);
		if (headingMatch) {
			blocks.push({ type: `h${headingMatch[1]!.length}` as BlockType, text: headingMatch[2]! });
			i++;
			continue;
		}
		const callout = CALLOUT.exec(line);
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
		const first = readItem(line);
		if (first) {
			const kind = first.kind;
			const items: BlockItem[] = [];
			let start: number | undefined;
			while (i < lines.length) {
				const parsed = readItem(lines[i]!);
				if (!parsed || parsed.kind !== kind) break;
				if (kind === "ordered" && start === undefined) start = Number(ORDERED.exec(lines[i]!)![2]!);
				items.push({ text: `${parsed.indent}${parsed.text}`, done: kind === "todo" ? parsed.done : false });
				i++;
			}
			const block: MarkdownBlock = { type: kind, items };
			if (kind === "ordered" && start !== undefined && start !== 1) block.start = start;
			blocks.push(block);
			continue;
		}
		const paragraph: string[] = [];
		while (i < lines.length) {
			const current = lines[i]!;
			if (current.trim() === "" || FENCE_OPEN.test(current) || MATH_DELIM.test(current) || /^\s*\|/.test(current)
				|| IMAGE.test(current) || /^\+\s+/.test(current)
				|| DIVIDER.test(current) || HEADING.test(current) || /^>\s?/.test(current) || readItem(current) !== null) break;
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
	{ command: "/callout", label: "Callout", icon: "Lightbulb", description: "Note, tip, important, warning or caution", block: { type: "callout", tone: "note", text: "" } },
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
 * Markdown typing shortcuts, matched at the start of a line. `# ` … `###### `
 * → headings, `- ` → list, `1. ` → ordered list, `[ ] `/`- [ ] ` → todo,
 * `> ` → quote, `` ``` `` → code, `+ ` → toggle, `> [!…]` → any of the five
 * callouts and `$$` → math. A plain line returns null.
 */
export function markdownShortcut(line: string): MarkdownBlock | null {
	if (typeof line !== "string") return null;
	if (line.startsWith("```")) return { type: "code", text: "" };
	if (line === "$$") return { type: "math", text: "" };
	const headingMatch = HEADING.exec(line);
	if (headingMatch) return { type: `h${headingMatch[1]!.length}` as BlockType, text: headingMatch[2]! };
	const item = readItem(line);
	if (item) {
		if (item.kind === "ordered") return { type: "ordered", items: [{ text: item.text, done: false }] };
		if (item.kind === "todo") return { type: "todo", items: [{ text: item.text, done: item.done }] };
		return { type: "list", items: [{ text: item.text, done: false }] };
	}
	if (line.startsWith("+ ")) return { type: "toggle", text: line.slice(2) };
	const callout = /^>\s*\[!(note|tip|important|warning|caution)\](?:\s+(.*))?$/i.exec(line);
	if (callout) return { type: "callout", tone: callout[1]!.toLowerCase() as CalloutTone, text: callout[2] ?? "" };
	if (line.startsWith("> ")) return { type: "quote", text: line.slice(2) };
	return null;
}

// ── Inline tokens (focused-block overlay) ────────────────────────────────────

export type InlineTokenType =
	| "text" | "bold" | "italic" | "code" | "strike" | "wiki"
	| "link" | "image" | "autolink" | "escape";

export interface InlineToken {
	type: InlineTokenType;
	/** The raw source, including its markers. */
	raw: string;
	/** The marker-free content. */
	text: string;
}

/** Ordered by precedence: code/link-like spans first, then escapes (so
 *  `\*` is literal, not emphasis), then nested/triple/underscore emphasis.
 *  Underscore emphasis is word-bounded to avoid splitting `foo_bar_baz`. */
const INLINE_SOURCES = [
	"`[^`\\n]*`",
	"!\\[[^\\]\\n]*\\]\\([^)\\n]*\\)",
	"\\[\\[[^\\[\\]\\n]+\\]\\]",
	"\\[[^\\]\\n]*\\]\\([^)\\n]*\\)",
	"<https?:\\/\\/[^>\\s]+>|<[^\\s@]+@[^\\s@]+\\.[^\\s@]+>|https?:\\/\\/[^\\s<>()]+",
	"\\\\[\\\\`*_{}\\[\\]()#+\\-.!>~|]",
	"(?<!\\w)\\*{3}[^\\n]+?\\*{3}(?!\\w)|(?<!\\w)_{3}[^\\n]+?_{3}(?!\\w)",
	"\\*\\*[^*\\n]*(?:\\*(?!\\*)[^*\\n]*)*\\*\\*|(?<!\\w)__[^_\\n]*(?:_(?!_)[^_\\n]*)*__(?!\\w)",
	"~~[^~\\n]+~~",
	"\\*[^*\\n]+\\*|(?<!\\w)_[^_\\n]+_(?!\\w)",
];
const INLINE_PATTERN = new RegExp(INLINE_SOURCES.join("|"), "g");

/** Read the marker-free text of a matched inline token. */
function inlineText(raw: string): { type: InlineTokenType; text: string } {
	if (raw.startsWith("`")) return { type: "code", text: raw.slice(1, -1) };
	if (raw.startsWith("![")) return { type: "image", text: raw.slice(2, raw.indexOf("]")) };
	if (raw.startsWith("[[")) return { type: "wiki", text: raw.slice(2, -2) };
	if (raw.startsWith("[")) return { type: "link", text: raw.slice(1, raw.indexOf("]")) };
	if (raw.startsWith("<")) return { type: "autolink", text: raw.slice(1, -1) };
	if (/^https?:/.test(raw)) return { type: "autolink", text: raw };
	if (raw.startsWith("\\")) return { type: "escape", text: raw.slice(1) };
	if (raw.startsWith("***") || raw.startsWith("___") || raw.startsWith("**") || raw.startsWith("__")) {
		const width = raw.startsWith("***") || raw.startsWith("___") ? 3 : 2;
		return { type: "bold", text: raw.slice(width, -width) };
	}
	if (raw.startsWith("~~")) return { type: "strike", text: raw.slice(2, -2) };
	return { type: "italic", text: raw.slice(1, -1) };
}

/** Split Markdown inline syntax into tokens without losing any source bytes.
 *  Handles links/images/autolinks, escapes, nested and underscore emphasis in
 *  addition to the original code/bold/italic/strike/wiki set (FIX A). */
export function parseInline(text: string): InlineToken[] {
	const source = typeof text === "string" ? text : "";
	const tokens: InlineToken[] = [];
	INLINE_PATTERN.lastIndex = 0;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = INLINE_PATTERN.exec(source)) !== null) {
		if (match.index > last) tokens.push({ type: "text", raw: source.slice(last, match.index), text: source.slice(last, match.index) });
		const raw = match[0];
		const token = inlineText(raw);
		tokens.push({ type: token.type, raw, text: token.text });
		last = match.index + raw.length;
	}
	if (last < source.length) tokens.push({ type: "text", raw: source.slice(last), text: source.slice(last) });
	return tokens;
}
