"use client";

/**
 * T145 — the single-pane live-preview Markdown editor shared by the Workspace
 * note tile and the reader's note Edit mode. The whole document is rendered
 * through the app's HostMarkdown pipeline; only the block being edited shows
 * its raw Markdown in a textarea (Notion-style). Notes stay plain `.md` files:
 * the pure block model owns the exact round-trip, this component only wires
 * interaction to it.
 */
import React, {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	createElement,
	type ChangeEvent,
	type ClipboardEvent,
	type DragEvent as ReactDragEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
	Bold,
	ChevronDown,
	Code,
	FileText,
	Heading1,
	Heading2,
	History,
	Image as ImageIcon,
	ImagePlus,
	Info,
	Italic,
	Lightbulb,
	Link2,
	List,
	ListTodo,
	Minus,
	NotebookPen,
	Quote,
	RotateCcw,
	Sigma,
	Strikethrough,
	Table2,
	Tag,
	TriangleAlert,
	type LucideIcon,
} from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import {
	applySlashCommand,
	blocksToMarkdown,
	markdownShortcut,
	markdownToBlocks,
	parseInline,
	parseWikiLinks,
	reorderBlocks,
	resolveWikiLink,
	resolveWikiLinks,
	findBacklinks,
	findHeadingMatch,
	headingAnchor,
	SLASH_COMMANDS,
	normalizeSlash,
	type BlockType,
	type MarkdownBlock,
	type BacklinkEntry,
	type NoteDocument,
	type ResolvedWikiLink,
	type WikiCandidate,
} from "@/src/core";
import { overlayTokens } from "@/src/core/study-space/editor-overlay.ts";
import { parseFrontmatter, setRawFrontmatter, withFrontmatter, type NoteFrontmatter } from "@/src/core/study-space/frontmatter.ts";
import { addVersion, historyKey, normalizeHistory, type NoteVersion } from "@/src/core/study-space/note-history.ts";
import styles from "./note-tile.module.css";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

/** Library file a `[[wiki link]]` may resolve to (re-exported for wrappers). */
export type { WikiCandidate } from "@/src/core";

/** An image the note can embed, from the session's uploads or a caller's folder. */
export interface NoteAttachment {
	name: string;
	url: string;
}

export interface MarkdownEditorProps {
	value: string;
	/** `meta.cleared` marks a deliberate select-all + delete or last-block removal. */
	onChange(markdown: string, meta?: { cleared?: boolean }): void;
	subjectId: string;
	onWikiLink(name: string, heading?: string): void;
	onImagePaste(file: File): Promise<string | null>;
	library: WikiCandidate[];
	status: SaveStatus;
	compact?: boolean;
	/** Ctrl/Cmd+S and the error Retry button call this when supplied. */
	onSave?: () => void;
	/** Optional quiet notice (e.g. a failed image upload) shown in the footer. */
	notice?: string;
	/** Recovery affordance after an intentional clear was saved. */
	undo?: { label?: string; onClick(): void };
	/** Stable id used for heading anchors, history storage and backlinks. */
	noteId?: string;
	/** Cross-subject candidates used for disambiguation; defaults to `library`. */
	wikiCandidates?: WikiCandidate[];
	/** Called with a concrete target when a link is disambiguated or heading-verified. */
	onWikiLinkResolved?: (target: ResolvedWikiLink, heading?: string) => void;
	/** Called when the learner clicks an unresolved `[[Name]]` and confirms creation. */
	onCreateNote?: (name: string) => void;
	/** Heading text by material id, used to verify `[[Note#Heading]]` before scrolling. */
	noteHeadings?: Record<string, string[]>;
	/** Precomputed backlinks; otherwise derived from `noteDocs`. */
	backlinks?: BacklinkEntry[];
	/** Loaded notes used to derive backlinks when `backlinks` is not supplied. */
	noteDocs?: NoteDocument[];
	/** Images to offer in the attachment picker (session uploads are added automatically). */
	attachments?: NoteAttachment[];
}

const PLACEHOLDER = "Start writing, or type / for blocks.";
const MENU_HEIGHT = 260;
const MENU_WIDTH = 260;
const WIKI_WIDTH = 220;
const WIKI_HEIGHT = 220;
const DRAG_THRESHOLD = 5;
const CALLOUT_TONES = new Set(["note", "tip", "warning"]);

const SLASH_ICONS: Record<string, LucideIcon> = {
	"/h1": Heading1,
	"/h2": Heading2,
	"/list": List,
	"/todo": ListTodo,
	"/quote": Quote,
	"/code": Code,
	"/divider": Minus,
	"/toggle": ListTodo,
	"/callout": Lightbulb,
	"/table": Table2,
	"/image": ImageIcon,
	"/math": Sigma,
};

interface MenuRect {
	left: number;
	top?: number;
	bottom?: number;
	width: number;
}

interface SlashState {
	index: number;
	active: number;
	command: string;
}

interface WikiState {
	index: number;
	query: string;
	active: number;
	start: number;
	end: number;
}

interface DragState {
	from: number;
	startY: number;
	dragging: boolean;
	pointerId: number;
}

const blockText = (block: MarkdownBlock): string => {
	if (typeof block.text === "string") return block.text;
	if (block.items?.length) return block.items.map((item, index) =>
		block.type === "ordered" ? `${(block.start ?? 1) + index}. ${item.text}`
			: `${item.done ? "- [x] " : "- "}${item.text}`).join("\n");
	if (block.rows?.length) return block.rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
	return "";
};

const wordCount = (value: string): number => {
	const matches = value.trim().match(/\S+/g);
	return matches ? matches.length : 0;
};

function sameRect(a: MenuRect | null, b: MenuRect | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.left === b.left && a.top === b.top && a.bottom === b.bottom && a.width === b.width;
}

const stopPointer = (event: ReactPointerEvent) => event.stopPropagation();

/** Toolbar/menu buttons must not take focus away from the editing textarea. */
export function keepFocusOnPointerDown(event: ReactPointerEvent): void {
	event.preventDefault();
	event.stopPropagation();
}

/**
 * Re-read the raw source of a structural block after an edit. Tables and images
 * are serialized from `rows` / `src`+`alt`, so typing into their textarea must
 * update those fields or the edit would never reach the saved Markdown. Invalid
 * input keeps its raw text for the next keystroke instead of crashing the doc.
 */
export function blockFromRawText(block: MarkdownBlock, raw: string): MarkdownBlock {
	if (block.type === "list" || block.type === "ordered" || block.type === "todo") {
		const parsed = markdownToBlocks(raw)[0];
		if (parsed?.type === block.type) {
			return { ...block, text: raw, items: parsed.items, ...(parsed.start !== undefined ? { start: parsed.start } : {}) };
		}
		return { ...block, text: raw };
	}
	if (block.type !== "table" && block.type !== "image") return { ...block, text: raw };
	if (block.type === "image") {
		const match = /^\s*!\[([^\]]*)\]\(([^)]*)\)\s*$/.exec(raw);
		return match
			? { ...block, alt: match[1]!, src: match[2]!, text: raw }
			: { ...block, text: raw };
	}
	const fromParser = markdownToBlocks(raw)[0];
	if (fromParser?.type === "table") return { ...block, rows: fromParser.rows, align: fromParser.align, text: raw };
	// A half-typed table (no leading pipe / separator yet) still round-trips as
	// rows so the user's cells are not lost between keystrokes.
	const rows = raw.split("\n").map((line) => line.trim()).filter(Boolean)
		.map((line) => line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim()))
		.filter((cells) => !cells.every((cell) => /^:?-{3,}:?$/.test(cell)));
	return rows.length ? { ...block, rows, text: raw } : { ...block, text: raw };
}

/** The block's own Markdown, used as the rendered source (shortcuts included). */
function blockMarkdown(block: MarkdownBlock): string {
	return blocksToMarkdown([block]);
}

/** The focused textarea's marker styling: raw bytes stay in the textarea. */
function InlineOverlay({ text }: { text: string }) {
	return createElement("div", {
		className: styles.inlineOverlay,
		"data-inline-overlay": "true",
		"aria-hidden": "true",
	}, overlayTokens(text).map((token, index) => createElement("span", {
		key: index,
		className: token.type === "text" || token.type === "escape" ? undefined
			: styles[`inline${token.type[0]!.toUpperCase()}${token.type.slice(1)}`],
	}, token.raw)));
}

/** The exact raw source shown in a focused textarea for any block type. */
export function blockRawText(block: MarkdownBlock): string {
	return block.type === "table" || block.type === "image" ? blockMarkdown(block) : blockText(block);
}

/** Markdown text split around wiki chips. Unresolved links stay clickable so
 *  the learner can create the note, but keep their literal `[[…]]` source. */
interface RenderSegment {
	text: string;
	link?: { name: string; heading?: string; display: string; unresolved: boolean };
}

function renderedSegments(text: string, library: WikiCandidate[]): RenderSegment[] {
	const segments: RenderSegment[] = [];
	let cursor = 0;
	for (const link of parseWikiLinks(text)) {
		const at = text.indexOf(link.raw, cursor);
		if (at < 0) continue;
		if (at > cursor) segments.push({ text: text.slice(cursor, at) });
		const unresolved = !resolveWikiLink(link.name, library);
		segments.push({
			text: link.raw,
			link: {
				name: link.name,
				...(link.heading ? { heading: link.heading } : {}),
				display: unresolved ? link.raw : (link.alias ?? link.name),
				unresolved,
			},
		});
		cursor = at + link.raw.length;
	}
	if (cursor < text.length) segments.push({ text: text.slice(cursor) });
	return segments.length ? segments : [{ text }];
}

export function MarkdownEditor({
	value,
	onChange,
	subjectId,
	onWikiLink,
	onImagePaste,
	library,
	status,
	compact = false,
	onSave,
	notice,
	undo,
	noteId,
	wikiCandidates,
	onWikiLinkResolved,
	onCreateNote,
	noteHeadings,
	backlinks: backlinksProp,
	noteDocs,
	attachments,
}: MarkdownEditorProps) {
	const [blocks, setBlocks] = useState<MarkdownBlock[]>(() => markdownToBlocks(parseFrontmatter(value).body));
	const [focused, setFocused] = useState<number | null>(null);
	const [focusedItem, setFocusedItem] = useState(0);
	const [slash, setSlash] = useState<SlashState | null>(null);
	const [slashRect, setSlashRect] = useState<MenuRect | null>(null);
	const [wiki, setWiki] = useState<WikiState | null>(null);
	const [wikiRect, setWikiRect] = useState<MenuRect | null>(null);
	const [handleOpen, setHandleOpen] = useState<number | null>(null);
	const [turnOpen, setTurnOpen] = useState<number | null>(null);
	const [dropFrom, setDropFrom] = useState<number | null>(null);
	const [dropTo, setDropTo] = useState<number | null>(null);
	const [selectionActive, setSelectionActive] = useState(false);
	const [activeMarks, setActiveMarks] = useState<Set<string>>(() => new Set());
	// FIX B2: whole-document source mode and the Obsidian-like panels.
	const [mode, setMode] = useState<"blocks" | "source">("blocks");
	const [sourceText, setSourceText] = useState(value);
	const [frontmatterRaw, setFrontmatterRaw] = useState(() => parseFrontmatter(value).raw);
	const [imageMenuOpen, setImageMenuOpen] = useState(false);
	const [sessionAttachments, setSessionAttachments] = useState<NoteAttachment[]>([]);
	const [backlinksOpen, setBacklinksOpen] = useState(false);
	const [frontmatterOpen, setFrontmatterOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [history, setHistory] = useState<NoteVersion[]>([]);
	const [historyPreview, setHistoryPreview] = useState<NoteVersion | null>(null);
	const [disambiguation, setDisambiguation] = useState<{
		index: number; name: string; heading?: string; matches: ResolvedWikiLink[];
	} | null>(null);
	const [unresolved, setUnresolved] = useState<{ name: string } | null>(null);
	const [unresolvedName, setUnresolvedName] = useState("");
	const [localNotice, setLocalNotice] = useState("");
	const [dragOver, setDragOver] = useState(false);

	const textareas = useRef(new Map<string, HTMLTextAreaElement | null>());
	const blockRefs = useRef(new Map<number, HTMLDivElement | null>());
	const sourceRef = useRef<HTMLTextAreaElement | null>(null);
	const frontmatterRawRef = useRef(frontmatterRaw);
	const historyTimer = useRef<number | undefined>(undefined);
	const sourceFullSelection = useRef(false);
	const lastEmitted = useRef(value);
	frontmatterRawRef.current = frontmatterRaw;
	/** Set by `onSelect` when the whole block is selected; consumed by a clear. */
	const fullSelection = useRef(false);
	const slashRef = useRef(slash);
	const wikiRef = useRef(wiki);
	const dragRef = useRef<DragState | null>(null);
	slashRef.current = slash;
	wikiRef.current = wiki;

	const refKey = (index: number, itemIndex?: number) => itemIndex === undefined ? `b${index}` : `i${index}:${itemIndex}`;
	const isList = (block: MarkdownBlock | undefined): block is MarkdownBlock & { type: "list" | "ordered" | "todo" } =>
		block?.type === "list" || block?.type === "ordered" || block?.type === "todo";

	useEffect(() => {
		if (value !== lastEmitted.current) {
			lastEmitted.current = value;
			const parsed = parseFrontmatter(value);
			setFrontmatterRaw(parsed.raw);
			setSourceText(value);
			setBlocks(markdownToBlocks(parsed.body));
			setSlash(null);
			setWiki(null);
		}
	}, [value]);

	/** Snapshot saves at most once per idle burst, newest first, in localStorage. */
	const scheduleHistory = useCallback((markdown: string) => {
		if (typeof window === "undefined") return;
		if (historyTimer.current !== undefined) window.clearTimeout(historyTimer.current);
		historyTimer.current = window.setTimeout(() => {
			setHistory((old) => {
				const next = addVersion(old, markdown);
				try { window.localStorage.setItem(historyKey(noteId ?? ""), JSON.stringify(next)); }
				catch { /* private mode / storage disabled: history is best-effort */ }
				return next;
			});
		}, 800);
	}, [noteId]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		try { setHistory(normalizeHistory(JSON.parse(window.localStorage.getItem(historyKey(noteId ?? "")) ?? "[]"))); }
		catch { setHistory([]); }
	}, [noteId]);

	useEffect(() => () => {
		if (historyTimer.current !== undefined) window.clearTimeout(historyTimer.current);
	}, []);

	/** Apply a full Markdown string (source mode, frontmatter, history restore). */
	const applyMarkdown = useCallback((next: string, meta?: { cleared?: boolean }) => {
		const parsed = parseFrontmatter(next);
		frontmatterRawRef.current = parsed.raw;
		setFrontmatterRaw(parsed.raw);
		lastEmitted.current = next;
		setSourceText(next);
		setBlocks(markdownToBlocks(parsed.body));
		onChange(next, meta);
		scheduleHistory(next);
	}, [onChange, scheduleHistory]);

	const commit = useCallback((next: MarkdownBlock[], meta?: { cleared?: boolean }) => {
		const body = blocksToMarkdown(next);
		const markdown = setRawFrontmatter(body, frontmatterRawRef.current);
		lastEmitted.current = markdown;
		setBlocks(next);
		setSourceText(markdown);
		onChange(markdown, meta);
		scheduleHistory(markdown);
	}, [onChange, scheduleHistory]);

	const focusKey = useCallback((key: string | null) => {
		if (!key) return;
		requestAnimationFrame(() => { textareas.current.get(key)?.focus(); });
	}, []);

	const focusBlock = useCallback((index: number) => {
		const total = blocks.length;
		if (!total) return;
		const start = ((index % total) + total) % total;
		for (let step = 0; step < total; step++) {
			const i = (start + step) % total;
			const block = blocks[i];
			if (!block || block.type === "divider") continue;
			setFocused(i);
			focusKey(isList(block) ? refKey(i, 0) : refKey(i));
			return;
		}
	}, [blocks, focusKey]);

	const focusRelative = useCallback((index: number, direction: 1 | -1) => {
		const total = blocks.length;
		if (!total) return;
		for (let step = 1; step <= total; step++) {
			const raw = direction === 1 ? index + step : index - step;
			const i = (raw % total + total) % total;
			const block = blocks[i];
			if (!block || block.type === "divider") continue;
			setFocused(i);
			if (isList(block)) {
				const last = Math.max(0, (block.items?.length ?? 1) - 1);
				focusKey(refKey(i, direction === 1 ? 0 : last));
			} else focusKey(refKey(i));
			return;
		}
	}, [blocks, focusKey]);

	/** Shared viewport anchoring for the slash and wiki portals. */
	const measure = useCallback((index: number, width: number, height: number): MenuRect | null => {
		const anchor = blockRefs.current.get(index);
		if (!anchor || typeof window === "undefined") return null;
		const rect = anchor.getBoundingClientRect();
		const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
		const spaceBelow = window.innerHeight - rect.bottom;
		const spaceAbove = rect.top;
		return spaceBelow < height + 8 && spaceAbove > spaceBelow
			? { left, width, bottom: Math.max(8, spaceAbove - 4) }
			: { left, width, top: Math.min(Math.max(8, rect.bottom + 4), Math.max(8, window.innerHeight - height - 8)) };
	}, []);

	useLayoutEffect(() => {
		for (const element of textareas.current.values()) {
			if (!element) continue;
			element.style.height = "auto";
			element.style.height = `${element.scrollHeight}px`;
		}
	}, [blocks, focused]);

	useLayoutEffect(() => {
		if (slash) {
			const next = measure(slash.index, Math.min(MENU_WIDTH, blockRefs.current.get(slash.index)?.clientWidth ?? MENU_WIDTH), MENU_HEIGHT);
			setSlashRect((old) => (sameRect(old, next) ? old : next));
		} else if (slashRect) setSlashRect(null);
	}, [slash, measure, slashRect]);

	useLayoutEffect(() => {
		if (wiki) {
			const next = measure(wiki.index, Math.min(WIKI_WIDTH, blockRefs.current.get(wiki.index)?.clientWidth ?? WIKI_WIDTH), WIKI_HEIGHT);
			setWikiRect((old) => (sameRect(old, next) ? old : next));
		} else if (wikiRect) setWikiRect(null);
	}, [wiki, measure, wikiRect]);

	useEffect(() => {
		if (!slash && !wiki) return;
		const replace = () => {
			const current = slashRef.current;
			const currentWiki = wikiRef.current;
			if (current) {
				const next = measure(current.index, Math.min(MENU_WIDTH, blockRefs.current.get(current.index)?.clientWidth ?? MENU_WIDTH), MENU_HEIGHT);
				setSlashRect((old) => (sameRect(old, next) ? old : next));
			}
			if (currentWiki) {
				const next = measure(currentWiki.index, Math.min(WIKI_WIDTH, blockRefs.current.get(currentWiki.index)?.clientWidth ?? WIKI_WIDTH), WIKI_HEIGHT);
				setWikiRect((old) => (sameRect(old, next) ? old : next));
			}
		};
		window.addEventListener("scroll", replace, true);
		window.addEventListener("resize", replace);
		return () => {
			window.removeEventListener("scroll", replace, true);
			window.removeEventListener("resize", replace);
		};
	}, [slash, wiki, measure]);

	/** Consume the whole-selection marker: only an empty result is a clear. */
	const takeCleared = useCallback((text: string) => {
		const cleared = text === "" && fullSelection.current;
		fullSelection.current = false;
		return cleared;
	}, []);

	const updateBlock = useCallback((index: number, text: string) => {
		const current = blocks[index];
		if (!current) return;
		const cleared = takeCleared(text);
		const shortcut = current.type === "paragraph" ? markdownShortcut(text) : null;
		const next = blocks.slice();
		if (shortcut) {
			next[index] = shortcut;
			setSlash(null);
			setWiki(null);
			commit(next);
			requestAnimationFrame(() => focusBlock(index));
			return;
		}
		if (isList(current)) {
			const items = (current.items ?? []).slice();
			const at = Math.min(focusedItem, items.length - 1);
			items[at] = { ...(items[at] ?? { text: "", done: false }), text };
			next[index] = { ...current, items };
		} else {
			next[index] = blockFromRawText(current, text);
		}
		commit(next, cleared ? { cleared: true } : undefined);

		// A whole-line `/…` opens the block menu; `[[` opens the note picker.
		const wholeLine = /^\/[a-z]*$/i.test(text) ? text : null;
		setSlash(wholeLine === null ? null : { index, active: 0, command: wholeLine });
		const open = text.lastIndexOf("[[");
		if (open >= 0 && text.indexOf("]]", open) === -1) {
			setWiki({ index, query: text.slice(open + 2), active: 0, start: open, end: text.length });
		} else setWiki(null);
	}, [blocks, commit, focusBlock, focusedItem, takeCleared]);

	const updateItem = useCallback((index: number, itemIndex: number, text: string) => {
		const current = blocks[index];
		if (!isList(current)) return;
		const cleared = takeCleared(text);
		const items = (current.items ?? []).slice();
		items[itemIndex] = { ...(items[itemIndex] ?? { text: "", done: false }), text };
		const next = blocks.slice();
		next[index] = { ...current!, items };
		commit(next, cleared ? { cleared: true } : undefined);
		const open = text.lastIndexOf("[[");
		if (open >= 0 && text.indexOf("]]", open) === -1) {
			setWiki({ index, query: text.slice(open + 2), active: 0, start: open, end: text.length });
		} else setWiki(null);
		setSlash(null);
	}, [blocks, commit, takeCleared]);

	const toggleItem = (index: number, itemIndex: number) => {
		const current = blocks[index];
		if (current?.type !== "todo") return;
		const items = (current.items ?? []).slice();
		const item = items[itemIndex];
		if (!item) return;
		items[itemIndex] = { ...item, done: !item.done };
		const next = blocks.slice();
		next[index] = { ...current, items };
		commit(next);
	};

	const slashChoices = useMemo(() => slash
		? SLASH_COMMANDS.filter((entry) => entry.command.startsWith(slash.command.toLowerCase()))
		: [], [slash]);

	const wikiChoices = useMemo(() => wiki
		? library.filter((entry) => {
			const query = wiki.query.trim().toLowerCase();
			if (!query) return true;
			const base = entry.fileName.replace(/\.md$/i, "").toLowerCase();
			return base.includes(query) || (entry.title ?? "").toLowerCase().includes(query);
		}).slice(0, 12)
		: [], [library, wiki]);

	const pickCommand = useCallback((command: string) => {
		if (!slash) return;
		const next = applySlashCommand(blocks, slash.index, command);
		setSlash(null);
		commit(next);
		focusBlock(slash.index);
	}, [blocks, commit, focusBlock, slash]);

	const insertText = useCallback((element: HTMLTextAreaElement, snippet: string, replaceStart?: number, replaceEnd?: number) => {
		const start = replaceStart ?? element.selectionStart;
		const end = replaceEnd ?? element.selectionEnd;
		const source = element.value;
		const nextText = source.slice(0, start) + snippet + source.slice(end);
		const caret = start + snippet.length;
		const current = blocks[focused ?? 0];
		if (!current) return;
		const next = blocks.slice();
		if (isList(current) && focusedItem >= 0) {
			const items = (current.items ?? []).slice();
			const at = Math.min(focusedItem, Math.max(0, items.length - 1));
			items[at] = { ...(items[at] ?? { text: "", done: false }), text: nextText };
			next[focused!] = { ...current, items };
		} else next[focused!] = blockFromRawText(current, nextText);
		commit(next);
		requestAnimationFrame(() => {
			element.focus();
			element.setSelectionRange(caret, caret);
		});
	}, [blocks, commit, focused, focusedItem]);

	/** Insert into the whole-document textarea, preserving the caret. */
	const insertIntoSource = useCallback((element: HTMLTextAreaElement, snippet: string) => {
		const start = element.selectionStart;
		const end = element.selectionEnd;
		const next = element.value.slice(0, start) + snippet + element.value.slice(end);
		applyMarkdown(next);
		requestAnimationFrame(() => {
			element.focus();
			element.setSelectionRange(start + snippet.length, start + snippet.length);
		});
	}, [applyMarkdown]);

	/** Upload an image through the existing route, remember it, and embed it. */
	const insertImage = useCallback(async (file: File, element?: HTMLTextAreaElement | null) => {
		const url = await onImagePaste(file);
		if (!url) { setLocalNotice("Could not store that image."); return; }
		setSessionAttachments((old) => [...old.filter((entry) => entry.url !== url), { name: file.name || "attachment", url }]);
		setLocalNotice("");
		const markup = `![](${url})`;
		if (mode === "source" && sourceRef.current) insertIntoSource(sourceRef.current, markup);
		else if (element) insertText(element, markup);
		else commit([...blocks, { type: "image", src: url, alt: "" }]);
		setImageMenuOpen(false);
	}, [blocks, commit, insertIntoSource, insertText, mode, onImagePaste]);

	const onDropImage = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
		const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith("image/"));
		if (!files.length) return;
		event.preventDefault();
		event.stopPropagation();
		setDragOver(false);
		for (const file of files) await insertImage(file);
	}, [insertImage]);

	const pickWiki = useCallback((entry: WikiCandidate) => {
		if (!wiki) return;
		const name = (entry.title || entry.fileName.replace(/\.md$/i, "")).trim();
		const element = document.querySelector<HTMLTextAreaElement>(`[data-editor-key="${refKey(wiki.index, isList(blocks[wiki.index] ?? { type: "paragraph" }) ? focusedItem : undefined)}"]`);
		if (element) insertText(element, `[[${name}]]`, wiki.start, wiki.end);
		setWiki(null);
	}, [blocks, focusedItem, insertText, wiki]);

	/** Wrap the selection (or caret) with inline markers. */
	const format = useCallback((marker: string, closing = marker) => {
		const index = focused ?? 0;
		const current = blocks[index];
		if (!current) return;
		const key = refKey(index, isList(current) ? focusedItem : undefined);
		const element = textareas.current.get(key);
		if (!element) return;
		const start = element.selectionStart;
		const end = element.selectionEnd;
		const selected = element.value.slice(start, end);
		const source = element.value;
		const wrapped = source.slice(0, start) + marker + selected + closing + source.slice(end);
		const next = blocks.slice();
		if (isList(current)) {
			const items = (current.items ?? []).slice();
			const at = Math.min(focusedItem, Math.max(0, items.length - 1));
			items[at] = { ...(items[at] ?? { text: "", done: false }), text: wrapped };
			next[index] = { ...current, items };
		} else next[index] = blockFromRawText(current, wrapped);
		commit(next);
		requestAnimationFrame(() => {
			element.focus();
			element.setSelectionRange(start + marker.length, start + marker.length + selected.length);
		});
	}, [blocks, commit, focused, focusedItem]);

	const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>, index: number, itemIndex?: number) => {
		const currentSlash = slash && slash.index === index ? slash : null;
		if (currentSlash) {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setSlash({ ...currentSlash, active: (currentSlash.active + 1) % Math.max(1, slashChoices.length) });
				return;
			}
			if (event.key === "ArrowUp") {
				event.preventDefault();
				setSlash({ ...currentSlash, active: (currentSlash.active - 1 + slashChoices.length) % Math.max(1, slashChoices.length) });
				return;
			}
			if (event.key === "Enter") {
				event.preventDefault();
				if (slashChoices.length) pickCommand(slashChoices[Math.min(currentSlash.active, slashChoices.length - 1)]!.command);
				return;
			}
		}
		const currentWiki = wiki && wiki.index === index ? wiki : null;
		if (currentWiki) {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setWiki({ ...currentWiki, active: (currentWiki.active + 1) % Math.max(1, wikiChoices.length) });
				return;
			}
			if (event.key === "ArrowUp") {
				event.preventDefault();
				setWiki({ ...currentWiki, active: (currentWiki.active - 1 + wikiChoices.length) % Math.max(1, wikiChoices.length) });
				return;
			}
			if (event.key === "Enter" && wikiChoices.length) {
				event.preventDefault();
				pickWiki(wikiChoices[Math.min(currentWiki.active, wikiChoices.length - 1)]!);
				return;
			}
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			setSlash(null);
			setWiki(null);
			setHandleOpen(null);
			setTurnOpen(null);
			return;
		}
		const mod = event.ctrlKey || event.metaKey;
		if (mod) {
			const key = event.key.toLowerCase();
			if (key === "s") { event.preventDefault(); onSave?.(); return; }
			if (key === "b") { event.preventDefault(); format("**"); return; }
			if (key === "i") { event.preventDefault(); format("*"); return; }
			if (key === "e") { event.preventDefault(); format("`"); return; }
			if (event.shiftKey && key === "x") { event.preventDefault(); format("~~"); return; }
			if (key === "k") {
				event.preventDefault();
				const element = event.currentTarget;
				const selected = element.value.slice(element.selectionStart, element.selectionEnd) || "label";
				insertText(element, `[${selected}](url)`);
				return;
			}
		}
		if (event.key === "Tab") {
			event.preventDefault();
			focusRelative(index, event.shiftKey ? -1 : 1);
			return;
		}
		if (event.key === "Enter" && !event.shiftKey && !slash && !wiki) {
			const block = blocks[index];
			if (isList(block)) {
				const items = (block!.items ?? []).slice();
				items.splice(itemIndex === undefined ? items.length : itemIndex + 1, 0, { text: "", done: false });
				const next = blocks.slice();
				next[index] = { ...block!, items };
				commit(next);
				event.preventDefault();
				const target = itemIndex === undefined ? items.length - 1 : itemIndex + 1;
				focusKey(refKey(index, target));
				return;
			}
			if (index === blocks.length - 1) {
				commit([...blocks, { type: "paragraph", text: "" }]);
				event.preventDefault();
				focusBlock(index + 1);
			}
		}
	};

	const onPaste = async (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
		if (!image) return;
		event.preventDefault();
		await insertImage(image, event.currentTarget);
	};

	const onSelect = (event: ChangeEvent<HTMLTextAreaElement>) => {
		const element = event.currentTarget;
		const start = element.selectionStart;
		const end = element.selectionEnd;
		fullSelection.current = end > start && start === 0 && end === element.value.length;
		setSelectionActive(end > start);
		const selected = element.value.slice(start, end);
		const marks = new Set<string>();
		if (selected.startsWith("**") && selected.endsWith("**")) marks.add("**");
		if (selected.startsWith("*") && selected.endsWith("*") && !marks.has("**")) marks.add("*");
		if (selected.startsWith("`") && selected.endsWith("`")) marks.add("`");
		if (selected.startsWith("~~") && selected.endsWith("~~")) marks.add("~~");
		if (selected.startsWith("[[")) marks.add("[[");
		setActiveMarks(marks);
	};

	const duplicateBlock = (index: number) => {
		const current = blocks[index];
		if (!current) return;
		const copy = structuredClone(current);
		const next = blocks.slice();
		next.splice(index + 1, 0, copy);
		commit(next);
		setHandleOpen(null);
		setTurnOpen(null);
	};

	const deleteBlock = (index: number) => {
		const wasEmpty = blocks.length === 1 && blockText(blocks[0]!).trim() === "";
		const next = blocks.filter((_, i) => i !== index);
		commit(next.length ? next : [{ type: "paragraph", text: "" }], !wasEmpty && !next.length ? { cleared: true } : undefined);
		setHandleOpen(null);
		setTurnOpen(null);
		focusBlock(Math.max(0, index - 1));
	};

	const turnInto = (index: number, type: BlockType) => {
		const current = blocks[index];
		if (!current) return;
		const next = blocks.slice();
		const text = blockText(current);
		next[index] = isList({ type })
			? { type, items: [{ text, done: false }] }
			: { type, text };
		if (type === "table") next[index] = { type, rows: [["", ""], ["", ""]] };
		if (type === "image") next[index] = { type, src: "", alt: "" };
		if (type === "callout") next[index] = { type, tone: "note", text };
		commit(next);
		setHandleOpen(null);
		setTurnOpen(null);
		focusBlock(index);
	};

	const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
		event.stopPropagation();
		dragRef.current = { from: index, startY: event.clientY, dragging: false, pointerId: event.pointerId };
		event.currentTarget.setPointerCapture?.(event.pointerId);
	};

	const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
		const drag = dragRef.current;
		if (!drag) return;
		const delta = event.clientY - drag.startY;
		if (!drag.dragging && Math.abs(delta) < DRAG_THRESHOLD) return;
		drag.dragging = true;
		let target = drag.from;
		for (const [index, element] of blockRefs.current) {
			if (!element) continue;
			const rect = element.getBoundingClientRect();
			if (event.clientY >= rect.top && event.clientY <= rect.bottom) { target = index; break; }
			if (event.clientY < rect.top && index < drag.from) { target = index; break; }
			if (event.clientY > rect.bottom && index > drag.from) target = index;
		}
		setDropFrom(drag.from);
		setDropTo(target);
	};

	const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
		const drag = dragRef.current;
		dragRef.current = null;
		event.currentTarget.releasePointerCapture?.(event.pointerId);
		if (!drag?.dragging) return;
		const target = dropTo ?? drag.from;
		if (target !== drag.from) commit(reorderBlocks(blocks, drag.from, target));
		setDropFrom(null);
		setDropTo(null);
	};

	const allCandidates = useMemo(() => wikiCandidates ?? library, [wikiCandidates, library]);
	const parsedFrontmatter = useMemo(() => parseFrontmatter(sourceText), [sourceText]);
	const allAttachments = useMemo(
		() => [...sessionAttachments, ...(attachments ?? []).filter((entry) => !sessionAttachments.some((own) => own.url === entry.url))],
		[sessionAttachments, attachments],
	);
	const backlinkTarget = useMemo(() => {
		const candidate = allCandidates.find((entry) => entry.id === noteId);
		return {
			id: noteId ?? "",
			name: candidate?.title || candidate?.fileName.replace(/\.md$/i, "") || blocks.find((block) => block.type === "h1")?.text || "",
		};
	}, [allCandidates, blocks, noteId]);
	const backlinks = backlinksProp ?? findBacklinks(noteDocs ?? [], backlinkTarget, allCandidates);

	const openResolved = useCallback((target: ResolvedWikiLink, heading?: string, fallbackName?: string) => {
		const verified = heading && noteHeadings?.[target.materialId]
			? findHeadingMatch(noteHeadings[target.materialId]!, heading)
			: undefined;
		if (verified) setLocalNotice("");
		if (onWikiLinkResolved) onWikiLinkResolved(target, verified ?? heading);
		else {
			const candidate = allCandidates.find((entry) => entry.id === target.materialId);
			const name = candidate?.title || candidate?.fileName.replace(/\.md$/i, "") || fallbackName || "";
			onWikiLink(name, verified ?? heading);
		}
		if (heading) {
			const anchor = headingAnchor(target.materialId, verified ?? heading);
			requestAnimationFrame(() => { document.getElementById(anchor)?.scrollIntoView({ block: "start" }); });
		}
		setDisambiguation(null);
	}, [allCandidates, noteHeadings, onWikiLink, onWikiLinkResolved]);

	const onWikiChip = useCallback((link: RenderSegment["link"]) => {
		if (!link) return;
		const matches = resolveWikiLinks(link.name, allCandidates);
		if (!matches.length) {
			setUnresolved({ name: link.name });
			setUnresolvedName(link.name);
			return;
		}
		if (matches.length > 1) {
			setDisambiguation({ index: 0, name: link.name, ...(link.heading ? { heading: link.heading } : {}), matches });
			return;
		}
		openResolved(matches[0]!, link.heading, link.name);
	}, [allCandidates, openResolved]);

	const rendered = (block: MarkdownBlock) => {
		// Structural Markdown must stay whole: extracting a chip out of a fence,
		// equation, table row or image would leave an unbalanced fragment.
		const structural = block.type === "code" || block.type === "math"
			|| block.type === "table" || block.type === "image";
		const pieces = structural
			? [{ text: blockMarkdown(block) }]
			: renderedSegments(blockMarkdown(block), library);
		const content = pieces.map((piece, i) => piece.link
			? createElement("button", {
				key: `wiki-${i}`,
				type: "button",
				className: `${styles.wikiChip} ${piece.link.unresolved ? styles.wikiChipUnresolved : ""}`,
				"data-wiki-link": piece.link.unresolved ? undefined : piece.link.name,
				"data-wiki-unresolved": piece.link.unresolved ? piece.link.name : undefined,
				title: piece.link.unresolved
					? `Create note ${piece.link.name}`
					: piece.link.heading ? `${piece.link.name}#${piece.link.heading}` : piece.link.name,
				onPointerDown: (event: ReactPointerEvent) => { keepFocusOnPointerDown(event); event.stopPropagation(); },
				onClick: (event: React.MouseEvent) => { event.stopPropagation(); onWikiChip(piece.link!); },
			}, piece.link.display)
			: createElement(HostMarkdown, { key: `md-${i}`, text: piece.text }));
		if (block.type === "callout") {
			const tone = block.tone ?? "note";
			const Icon = tone === "warning" ? TriangleAlert : tone === "tip" ? Lightbulb : Info;
			return createElement("div", {
				className: styles.calloutRender,
				"data-callout-tone": tone,
				"data-testid": "editor-callout",
			}, createElement(Icon, { key: "icon", size: 14, className: styles.calloutIcon, "aria-hidden": true }), ...content);
		}
		return content;
	};

	const headings = blocks
		.map((block, index) => ({ block, index }))
		.filter(({ block }) => /^h[1-6]$/.test(block.type));

	const slashMenu = slash && slashRect && typeof document !== "undefined"
		? createPortal(
			<div
				className={styles.slashMenu}
				role="listbox"
				aria-label="Insert block"
				style={{ left: slashRect.left, ...(slashRect.top !== undefined ? { top: slashRect.top } : { bottom: slashRect.bottom }), width: slashRect.width }}
				onPointerDown={stopPointer}
			>
				{slashChoices.length === 0
					? <div className={styles.slashEmpty}>No matching block</div>
					: slashChoices.map((entry, i) => {
						const Icon = SLASH_ICONS[entry.command] ?? NotebookPen;
						return (
							<button
								key={entry.command}
								type="button"
								role="option"
								aria-selected={i === slash.active}
								className={`${styles.slashRow} ${i === slash.active ? styles.slashActive : ""}`}
								onPointerDown={keepFocusOnPointerDown}
								onClick={() => pickCommand(entry.command)}
							>
								<Icon size={16} className={styles.slashIcon} />
								<span className={styles.slashCommand}>{entry.command}</span>
								<span className={styles.slashLabel}>{entry.label}</span>
								<span className={styles.slashDescription}>{entry.description}</span>
							</button>
						);
					})}
			</div>,
			document.body,
		)
		: null;

	const wikiMenu = wiki && wikiRect && typeof document !== "undefined" && wikiChoices.length > 0
		? createPortal(
			<div
				className={styles.wikiMenu}
				role="listbox"
				aria-label="Link to note"
				style={{ left: wikiRect.left, ...(wikiRect.top !== undefined ? { top: wikiRect.top } : { bottom: wikiRect.bottom }), width: wikiRect.width }}
				onPointerDown={stopPointer}
			>
				{wikiChoices.map((entry, i) => (
					<button
						key={entry.id}
						type="button"
						role="option"
						aria-selected={i === wiki.active}
						className={`${styles.wikiRow} ${i === wiki.active ? styles.wikiActive : ""}`}
						onPointerDown={keepFocusOnPointerDown}
						onClick={() => pickWiki(entry)}
					>
						<NotebookPen size={14} className={styles.slashIcon} />
						<span className={styles.wikiName}>{entry.title || entry.fileName.replace(/\.md$/i, "")}</span>
						<span className={styles.wikiSubject}>{entry.subjectId}</span>
					</button>
				))}
			</div>,
			document.body,
		)
		: null;

	const toolbarButtons: Array<{ label: string; mark: string; icon: LucideIcon; action?: () => void }> = [
		{ label: "Bold", mark: "**", icon: Bold },
		{ label: "Italic", mark: "*", icon: Italic },
		{ label: "Code", mark: "`", icon: Code },
		{ label: "Strikethrough", mark: "~~", icon: Strikethrough },
		{ label: "Link", mark: "[", icon: Link2, action: () => {
			const index = focused ?? 0;
			const current = blocks[index];
			const element = textareas.current.get(refKey(index, isList(current ?? { type: "paragraph" }) ? focusedItem : undefined));
			if (!element || !current) return;
			const selected = element.value.slice(element.selectionStart, element.selectionEnd) || "label";
			insertText(element, `[${selected}](url)`);
		} },
		{ label: "Wiki link", mark: "[[", icon: NotebookPen, action: () => {
			const index = focused ?? 0;
			const current = blocks[index];
			const element = textareas.current.get(refKey(index, isList(current ?? { type: "paragraph" }) ? focusedItem : undefined));
			if (!element || !current) return;
			insertText(element, "[[");
			setWiki({ index, query: "", active: 0, start: element.selectionStart - 2, end: element.selectionStart - 2 });
		} },
		{ label: "Table", mark: "", icon: Table2, action: () => {
			const index = focused ?? 0;
			if (!blocks[index]) return;
			const next = blocks.slice();
			next[index] = { type: "table", rows: [["", ""], ["", ""]] };
			commit(next);
			setFocused(index);
		} },
	];

	const empty = blocks.length === 1 && blockText(blocks[0]!).trim() === "";
	const words = wordCount(mode === "source" ? sourceText : parsedFrontmatter.body);
	const toolbarOpen = focused !== null || selectionActive;
	const closePanels = () => {
		setImageMenuOpen(false);
		setBacklinksOpen(false);
		setFrontmatterOpen(false);
		setHistoryOpen(false);
		setDisambiguation(null);
		setUnresolved(null);
		setHistoryPreview(null);
	};

	return (
		<div
			className={`${styles.editor} ${compact ? styles.compact : ""} ${dragOver ? styles.editorDragOver : ""}`}
			data-testid="note-editor"
			data-lh-note-editor
			/* Tile drags are armed only from a tab or a title-bar grip; the
			 * document-level listener uses this marker as a second guard. */
			data-dnd-no-drag
			onPointerDown={stopPointer}
			onDragOver={(event) => { if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) { event.preventDefault(); setDragOver(true); } }}
			onDragLeave={(event) => { if (event.currentTarget === event.target) setDragOver(false); }}
			onDrop={(event) => { void onDropImage(event); }}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				// Close editor menus/toolbar state first, and never let the
				// reader's window-level handler interpret this as "cancel edit".
				const open = slash !== null || wiki !== null || handleOpen !== null || turnOpen !== null
					|| imageMenuOpen || backlinksOpen || frontmatterOpen || historyOpen || disambiguation !== null || unresolved !== null;
				if (!open && focused === null && !selectionActive) return;
				event.preventDefault();
				event.stopPropagation();
				setSlash(null);
				setWiki(null);
				setHandleOpen(null);
				setTurnOpen(null);
				setSelectionActive(false);
				closePanels();
			}}
		>
			<div className={styles.editorBar} role="toolbar" aria-label="Note views" data-testid="note-editor-bar" onPointerDown={stopPointer}>
				<button
					type="button" data-testid="editor-mode-blocks" aria-pressed={mode === "blocks"}
					className={`${styles.modeButton} ${mode === "blocks" ? styles.modeActive : ""}`}
					onPointerDown={keepFocusOnPointerDown}
					onClick={() => { setMode("blocks"); closePanels(); }}
				><NotebookPen size={13} /> Blocks</button>
				<button
					type="button" data-testid="editor-mode-source" aria-pressed={mode === "source"}
					className={`${styles.modeButton} ${mode === "source" ? styles.modeActive : ""}`}
					onPointerDown={keepFocusOnPointerDown}
					onClick={() => { setMode("source"); closePanels(); }}
				><Code size={13} /> Source</button>
				<span className={styles.barSpacer} />
				<button type="button" className={styles.modeButton} aria-label="Insert image" data-testid="editor-insert-image"
					aria-expanded={imageMenuOpen} title="Insert image"
					onPointerDown={keepFocusOnPointerDown} onClick={() => { setImageMenuOpen(!imageMenuOpen); setBacklinksOpen(false); setFrontmatterOpen(false); setHistoryOpen(false); }}>
					<ImagePlus size={13} />
				</button>
				<button type="button" className={styles.modeButton} aria-label="Frontmatter" data-testid="editor-frontmatter"
					aria-expanded={frontmatterOpen} title="Subject and tag"
					onPointerDown={keepFocusOnPointerDown} onClick={() => { setFrontmatterOpen(!frontmatterOpen); setImageMenuOpen(false); setBacklinksOpen(false); setHistoryOpen(false); }}>
					<Tag size={13} />
				</button>
				<button type="button" className={styles.modeButton} aria-label="Backlinks" data-testid="editor-backlinks"
					aria-expanded={backlinksOpen} title="Notes linking here"
					onPointerDown={keepFocusOnPointerDown} onClick={() => { setBacklinksOpen(!backlinksOpen); setImageMenuOpen(false); setFrontmatterOpen(false); setHistoryOpen(false); }}>
					<Link2 size={13} />{backlinks.length ? <span className={styles.barCount}>{backlinks.length}</span> : null}
				</button>
				<button type="button" className={styles.modeButton} aria-label="History" data-testid="editor-history"
					aria-expanded={historyOpen} title="Version history"
					onPointerDown={keepFocusOnPointerDown} onClick={() => { setHistoryOpen(!historyOpen); setHistoryPreview(null); setImageMenuOpen(false); setBacklinksOpen(false); setFrontmatterOpen(false); }}>
					<History size={13} />
				</button>
			</div>
			{imageMenuOpen && (
				<div className={styles.featurePanel} data-testid="editor-image-menu" onPointerDown={stopPointer}>
					<strong>Attachment folder</strong>
					<p>Paste an image, drop a file here, or pick one below.</p>
					<label className={styles.uploadButton}>
						Upload from disk
						<input type="file" accept="image/*" data-testid="editor-image-file" hidden
							onChange={(event) => {
								const file = event.target.files?.[0];
								if (file) void insertImage(file);
								event.target.value = "";
							}} />
					</label>
					{allAttachments.length === 0
						? <p className={styles.featureEmpty}>No attachments yet.</p>
						: allAttachments.map((entry) => (
							<button key={entry.url} type="button" className={styles.featureRow} data-testid="editor-attachment"
								onPointerDown={keepFocusOnPointerDown}
								onClick={() => {
									if (mode === "source" && sourceRef.current) insertIntoSource(sourceRef.current, `![](${entry.url})`);
									else {
										const target = textareas.current.values().next().value;
										if (target) insertText(target, `![](${entry.url})`);
										else commit([...blocks, { type: "image", src: entry.url, alt: "" }]);
									}
									setImageMenuOpen(false);
								}}>{entry.name}</button>
						))}
				</div>
			)}
			{frontmatterOpen && (
				<div className={styles.featurePanel} data-testid="editor-frontmatter-panel" onPointerDown={stopPointer}>
					<strong>Frontmatter</strong>
					<label className={styles.fieldRow}>Subject
						<input data-testid="frontmatter-subject" value={String(parsedFrontmatter.frontmatter.subject ?? "")}
							onChange={(event) => applyMarkdown(withFrontmatter(sourceText, { subject: event.target.value }))} />
					</label>
					<label className={styles.fieldRow}>Tag
						<input data-testid="frontmatter-tag" value={String(parsedFrontmatter.frontmatter.tag ?? "")}
							onChange={(event) => applyMarkdown(withFrontmatter(sourceText, { tag: event.target.value }))} />
					</label>
				</div>
			)}
			{backlinksOpen && (
				<div className={styles.featurePanel} data-testid="editor-backlinks-panel" onPointerDown={stopPointer}>
					<strong>Backlinks</strong>
					{backlinks.length === 0 ? <p className={styles.featureEmpty}>No notes link here yet.</p>
						: backlinks.map((entry) => (
							<button key={entry.id} type="button" className={styles.backlinkRow} onPointerDown={keepFocusOnPointerDown}
								onClick={() => { onWikiLink(entry.title); setBacklinksOpen(false); }}>
								<span>{entry.title}</span><span className={styles.backlinkSubject}>{entry.subjectId}</span>
								<span className={styles.backlinkContext}>{entry.context}</span>
							</button>
						))}
				</div>
			)}
			{historyOpen && (
				<div className={styles.featurePanel} data-testid="editor-history-panel" onPointerDown={stopPointer}>
					<strong>Version history</strong>
					{history.length === 0 ? <p className={styles.featureEmpty}>No saved versions yet.</p>
						: history.map((version) => (
							<div key={version.id} className={styles.historyRow}>
								<button type="button" className={styles.featureRow} data-testid="history-preview"
									onPointerDown={keepFocusOnPointerDown} onClick={() => setHistoryPreview(version)}>
									{new Date(version.savedAt).toLocaleString()}
								</button>
								<button type="button" className={styles.featureRow} data-testid="history-restore"
									onPointerDown={keepFocusOnPointerDown}
									onClick={() => { applyMarkdown(version.markdown); setHistoryPreview(null); setHistoryOpen(false); }}>
									<RotateCcw size={12} /> Restore
								</button>
							</div>
						))}
					{historyPreview && <pre className={styles.historyPreview} data-testid="history-preview-text">{historyPreview.markdown}</pre>}
				</div>
			)}
			{unresolved && (
				<div className={styles.featurePanel} data-testid="editor-create-note" onPointerDown={stopPointer}>
					<strong>Create “{unresolved.name}”</strong>
					<form onSubmit={(event) => {
						event.preventDefault();
						const name = unresolvedName.trim();
						if (name) {
							if (onCreateNote) onCreateNote(name);
							else setLocalNotice("Creating notes is not available in this view.");
						}
						setUnresolved(null);
					}}>
						<input data-testid="editor-create-note-name" value={unresolvedName} autoFocus
							onChange={(event) => setUnresolvedName(event.target.value)} />
						<button type="submit" className={styles.modeButton}>Create</button>
						<button type="button" className={styles.modeButton} onClick={() => setUnresolved(null)}>Cancel</button>
					</form>
				</div>
			)}
			<div
				className={`${styles.toolbar} ${toolbarOpen ? "" : styles.toolbarClosed}`}
				role="toolbar"
				aria-label="Markdown formatting"
				onPointerDown={stopPointer}
			>
				{toolbarButtons.map((button) => {
					const Icon = button.icon;
					return (
						<button
							key={button.label}
							type="button"
							className={`${styles.toolButton} ${activeMarks.has(button.mark) ? styles.toolActive : ""}`}
							aria-label={button.label}
							title={button.label}
							onPointerDown={keepFocusOnPointerDown}
							onClick={() => { if (button.action) button.action(); else format(button.mark); }}
						>
							<Icon size={14} />
						</button>
					);
				})}
			</div>

			{mode === "blocks" && <div
				className={styles.blocks}
				onClick={(event) => {
					// An empty note's sole block renders no Markdown, so it has no
					// hit area of its own. Clicks that land on the container (or on
					// the pointer-transparent placeholder) focus its first editable
					// block. In a non-empty note the empty space below the last
					// block is left alone — jumping back to block 0 there would
					// yank the caret to the top of the document.
					if (empty && event.target === event.currentTarget) focusBlock(0);
				}}
			>
				<div className={`${styles.placeholder} ${empty ? "" : styles.placeholderHidden}`} data-testid="note-placeholder">{PLACEHOLDER}</div>
				{blocks.map((block, index) => {
					const list = isList(block);
					const isFocused = focused === index;
					const isDivider = block.type === "divider";
					return (
						<div
							key={index}
							ref={(element) => { if (element) blockRefs.current.set(index, element); else blockRefs.current.delete(index); }}
							className={`${styles.block} ${list ? styles.listBlock : ""} ${/^h[1-6]$/.test(block.type) ? styles[block.type] : ""} ${block.type === "callout" ? styles.callout : ""} ${block.type === "quote" ? styles.quote : ""}`}
							data-block-index={index}
							id={`note-block-${subjectId}-${index}`}
						>
							{/^h[1-6]$/.test(block.type) && (
								<span id={headingAnchor(noteId ?? subjectId, block.text ?? "")} aria-hidden="true" />
							)}
							{dropFrom !== null && dropTo === index && <div className={styles.insertionLine} aria-hidden="true" />}
							<div className={styles.handleWrap}>
								<button
									type="button"
									className={styles.handle}
									aria-label="Block options"
									aria-expanded={handleOpen === index}
									onPointerDown={(event) => handlePointerDown(event, index)}
									onPointerMove={handlePointerMove}
									onPointerUp={handlePointerUp}
									onClick={() => { if (!dragRef.current?.dragging) setHandleOpen(handleOpen === index ? null : index); }}
								>⋮</button>
								{dropFrom !== null && dropTo === index && <div className={styles.insertionLine} aria-hidden="true" />}
								{handleOpen === index && (
									<div className={styles.handleMenu} role="menu" aria-label="Block options">
										<button type="button" role="menuitem" onPointerDown={stopPointer} onClick={() => duplicateBlock(index)}>Duplicate</button>
										<button type="button" role="menuitem" onPointerDown={stopPointer} onClick={() => deleteBlock(index)}>Delete</button>
										<button
											type="button"
											role="menuitem"
											aria-expanded={turnOpen === index}
											onPointerDown={stopPointer}
											onClick={() => setTurnOpen(turnOpen === index ? null : index)}
										>Turn into ▸</button>
										{turnOpen === index && (
											<div className={`${styles.turnMenu} ${styles.submenu}`} role="menu" aria-label="Turn into">
												{SLASH_COMMANDS.filter((entry) => entry.command !== "/divider").map((entry) => (
													<button key={entry.command} type="button" role="menuitem" onPointerDown={stopPointer} onClick={() => turnInto(index, entry.block.type)}>{entry.label}</button>
												))}
											</div>
										)}
									</div>
								)}
							</div>

							{isDivider ? (
								<div className={styles.divider} role="separator" />
							) : list && isFocused ? (
								(block.items ?? [{ text: "", done: false }]).map((item, itemIndex) => (
									<div key={itemIndex} className={styles.itemRow}>
										{block.type === "todo" && (
											<input
												type="checkbox"
												className={styles.checkbox}
												checked={item.done}
												aria-label={item.text || `Todo item ${itemIndex + 1}`}
												onPointerDown={stopPointer}
												onChange={() => toggleItem(index, itemIndex)}
											/>
										)}
										<div className={styles.textareaWrap}>
											<InlineOverlay text={item.text} />
											<textarea
												data-editor-key={refKey(index, itemIndex)}
												ref={(element) => { textareas.current.set(refKey(index, itemIndex), element); }}
												className={`${styles.textarea} ${styles.textareaRaw} ${styles.itemText} ${item.done ? styles.done : ""}`}
												value={item.text}
												rows={1}
												spellCheck
												onPointerDown={stopPointer}
												onFocus={() => { setFocused(index); setFocusedItem(itemIndex); }}
												onChange={(event) => updateItem(index, itemIndex, event.target.value)}
												onBlur={() => { setFocused(null); setWiki(null); setSelectionActive(false); }}
												onKeyDown={(event) => onKeyDown(event, index, itemIndex)}
												onSelect={onSelect}
												onPaste={(event) => { void onPaste(event); }}
											/>
										</div>
									</div>
								))
							) : isFocused ? (
								<div className={styles.textareaWrap}>
									<InlineOverlay text={blockRawText(block)} />
									<textarea
										data-editor-key={refKey(index)}
										ref={(element) => { textareas.current.set(refKey(index), element); }}
										className={`${styles.textarea} ${styles.textareaRaw} ${block.type === "code" ? styles.code : ""} ${block.type === "math" ? styles.code : ""}`}
										value={blockRawText(block)}
										placeholder={undefined}
										rows={1}
										spellCheck
										onPointerDown={stopPointer}
										onFocus={() => { setFocused(index); setFocusedItem(0); }}
										onBlur={() => { setFocused(null); setSlash(null); setWiki(null); setSelectionActive(false); }}
										onChange={(event) => updateBlock(index, event.target.value)}
										onKeyDown={(event) => onKeyDown(event, index)}
										onSelect={onSelect}
										onPaste={(event) => { void onPaste(event); }}
									/>
								</div>
							) : (
								<div
									className={`${styles.rendered} ${block.type === "table" ? styles.tableBlock : ""} ${block.type === "image" ? styles.imageBlock : ""}`}
									data-focus-block={index}
									tabIndex={0}
									aria-label={`Edit block ${index + 1}`}
									onClick={() => {
										if (isDivider) return;
										setFocused(index);
										focusKey(refKey(index, list ? 0 : undefined));
									}}
									onKeyDown={(event) => {
										if (isDivider) return;
										if (event.key === "Enter" || event.key === " ") {
											event.preventDefault();
											setFocused(index);
											focusKey(refKey(index, list ? 0 : undefined));
										}
									}}
								>
									{rendered(block)}
								</div>
							)}
						</div>
					);
				})}
			</div>}

			{mode === "source" && (
				<div className={styles.sourceWrap}>
					<InlineOverlay text={sourceText} />
					<textarea
						data-testid="note-source-editor"
						data-editor-key="source"
						ref={(element) => { sourceRef.current = element; }}
						className={`${styles.textarea} ${styles.textareaRaw} ${styles.sourceEditor}`}
						value={sourceText}
						spellCheck
						onPointerDown={stopPointer}
						onChange={(event) => {
							const next = event.target.value;
							const cleared = next === "" && sourceFullSelection.current && sourceText !== "";
							sourceFullSelection.current = false;
							applyMarkdown(next, cleared ? { cleared: true } : undefined);
						}}
						onSelect={(event) => {
							const element = event.currentTarget;
							sourceFullSelection.current = element.selectionEnd > element.selectionStart
								&& element.selectionStart === 0 && element.selectionEnd === element.value.length;
						}}
						onPaste={(event) => { void onPaste(event); }}
						onKeyDown={(event) => {
							if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
								event.preventDefault();
								onSave?.();
							}
						}}
					/>
				</div>
			)}

			{slashMenu}
			{wikiMenu}
			{disambiguation && typeof document !== "undefined" && (
				createPortal(
					<div className={styles.wikiMenu} role="listbox" aria-label="Choose note" data-testid="wiki-disambiguation"
						style={{ left: 16, top: 80, width: WIKI_WIDTH + 60 }} onPointerDown={stopPointer}>
						<p className={styles.disambiguationTitle}>{disambiguation.name} — choose a note</p>
						{disambiguation.matches.map((match) => (
							<button key={match.materialId} type="button" role="option" className={styles.wikiRow}
								onPointerDown={keepFocusOnPointerDown}
								onClick={() => openResolved(match, disambiguation.heading, disambiguation.name)}>
								<NotebookPen size={14} className={styles.slashIcon} />
								<span className={styles.wikiName}>{allCandidates.find((entry) => entry.id === match.materialId)?.fileName ?? match.materialId}</span>
								<span className={styles.wikiSubject}>{match.subjectId}</span>
							</button>
						))}
					</div>,
					document.body,
				)
			)}

			<div className={styles.footer}>
				{/* T176 review: no "Saving…" wait line. The row holds the last
				    real outcome; aria-busy says the autosave is in flight. */}
				<div className={styles.status} aria-live="polite" aria-busy={status === "saving"}>
					{(notice || localNotice) && <span className={styles.notice}>{notice || localNotice}</span>}
					{undo && (
						<button type="button" data-testid="note-undo-clear" className={styles.retry} onPointerDown={keepFocusOnPointerDown} onClick={undo.onClick}>{undo.label ?? "Undo clear"}</button>
					)}
					{status === "saved" && <span>Saved</span>}
					{status === "error" && (
						<>
							<span>Could not save — retry</span>
							<button type="button" className={styles.retry} onPointerDown={keepFocusOnPointerDown} onClick={() => onSave?.()}>Retry</button>
						</>
					)}
				</div>
				<div className={styles.count}>
					<span>{words} words</span>
					{mode === "blocks" && <span className={styles.blockCount}> · {blocks.length} blocks</span>}
				</div>
				<div className={styles.outline} aria-label="Headings">
					{headings.map(({ block, index }) => (
						<button
							key={index}
							type="button"
							className={`${styles.outlineItem} ${block.type === "h2" ? styles.outlineSub : ""}`}
							onPointerDown={keepFocusOnPointerDown}
							onClick={() => document.getElementById(`note-block-${subjectId}-${index}`)?.scrollIntoView({ block: "start" })}
						>
								{block.text || "Untitled"}
							</button>
						))}
				</div>
			</div>
		</div>
	);
}

/** Exposed for wrappers that want the inline parse without importing core again. */
export function inlineTokens(text: string) {
	return parseInline(text);
}

/** Exposed for wrappers that resolve wiki names against their own library. */
export function wikiTarget(name: string, library: WikiCandidate[]) {
	return resolveWikiLink(name, library);
}

/** Exposed for wrappers that need the raw link list (e.g. hover previews). */
export function wikiLinks(text: string) {
	return parseWikiLinks(text);
}

/** React is imported as a namespace so SSR consumers can set `globalThis.React`. */
export type EditorNode = ReactNode;
