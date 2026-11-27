"use client";

/**
 * T129 — the Markdown note tile. The tile slot owns the surface (title bar,
 * border, focus ring); this renderer only fills the body with a plain-text
 * block editor whose draft is a real `.md` material in the Study library.
 *
 * No rich notebook model, no execCommand: blocks are plain textareas, the
 * Markdown round-trip lives in the pure core helper, and formatting is done
 * with selectionStart/selectionEnd.
 */
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
	applySlashCommand,
	blocksToMarkdown,
	markdownShortcut,
	markdownToBlocks,
	SLASH_COMMANDS,
	blocksFromState,
	type MarkdownBlock,
} from "@/src/core";
import styles from "./note-tile.module.css";

const AUTOSAVE_MS = 600;
const STATUS_MS = 3000;
const PLACEHOLDER = "Start writing, or type / for blocks.";
const MENU_MAX_HEIGHT = 220;
const MENU_WIDTH = 180;

type SaveStatus = "idle" | "saving" | "saved" | "error";

interface SlashMenuState {
	index: number;
	active: number;
	command: string;
}

/** Viewport coordinates for the portaled slash menu; one of top/bottom is set. */
interface MenuRect {
	left: number;
	top?: number;
	bottom?: number;
	width: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sameRect(a: MenuRect | null, b: MenuRect | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.left === b.left && a.top === b.top && a.bottom === b.bottom && a.width === b.width;
}

/** The draft is persisted with the layout; anything malformed resets to one empty paragraph. */
function readDraft(state: unknown): MarkdownBlock[] {
	const raw = isRecord(state) ? state.markdown : undefined;
	return markdownToBlocks(typeof raw === "string" ? raw : "");
}

export function NoteTile({ tile, setState }: import("@/src/core").TileComponentProps) {
	const [blocks, setBlocks] = useState<MarkdownBlock[]>(() => readDraft(tile.state));
	const [status, setStatus] = useState<SaveStatus>("idle");
	const [menu, setMenu] = useState<SlashMenuState | null>(null);
	const [menuRect, setMenuRect] = useState<MenuRect | null>(null);
	const [handleOpen, setHandleOpen] = useState<number | null>(null);
	const [notice, setNotice] = useState("");
	// Refs are keyed by block *and* item so every list/todo row auto-heights and
	// Tab can reach the next real textarea instead of a divider's empty slot.
	const textareas = useRef(new Map<string, HTMLTextAreaElement | null>());
	const blockRefs = useRef(new Map<number, HTMLDivElement | null>());
	const fileId = typeof tile.state?.fileId === "string" ? tile.state.fileId : undefined;
	const fileIdRef = useRef(fileId);
	fileIdRef.current = fileId;
	const blocksRef = useRef(blocks);
	blocksRef.current = blocks;
	const menuRef = useRef(menu);
	menuRef.current = menu;
	const dirtyRef = useRef(false);
	const firstRender = useRef(true);
	const creating = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const noticeTimer = useRef<number | undefined>(undefined);

	const refKey = (blockIndex: number, itemIndex?: number) =>
		itemIndex === undefined ? `b${blockIndex}` : `i${blockIndex}:${itemIndex}`;

	const focusKey = (key: string | null) => {
		if (!key) return;
		requestAnimationFrame(() => { textareas.current.get(key)?.focus(); });
	};

	/** Focus the first editable row of a block, walking past dividers. */
	const focusBlock = (index: number) => {
		const total = blocksRef.current.length;
		if (!total) return;
		const start = ((index % total) + total) % total;
		for (let step = 0; step < total; step++) {
			const i = (start + step) % total;
			const block = blocksRef.current[i];
			if (!block || block.type === "divider") continue;
			focusKey(block.type === "list" || block.type === "todo" ? refKey(i, 0) : refKey(i));
			return;
		}
	};

	/** Tab / Shift+Tab: skip dividers and land on the last item when going back. */
	const focusRelative = (index: number, direction: 1 | -1) => {
		const total = blocksRef.current.length;
		if (!total) return;
		for (let step = 1; step <= total; step++) {
			const raw = direction === 1 ? index + step : index - step;
			const i = (raw % total + total) % total;
			const block = blocksRef.current[i];
			if (!block || block.type === "divider") continue;
			if (block.type === "list" || block.type === "todo") {
				const items = block.items ?? [{ text: "", done: false }];
				focusKey(refKey(i, direction === 1 ? 0 : items.length - 1));
			} else {
				focusKey(refKey(i));
			}
			return;
		}
	};

	const setNoticeFor = useCallback((message: string) => {
		setNotice(message);
		if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
		noticeTimer.current = window.setTimeout(() => setNotice(""), STATUS_MS);
	}, []);

	/**
	 * The slash menu lives in a portal: its scrolling ancestor would otherwise
	 * clip it near the bottom of the editor. Measure the anchor in viewport
	 * coords, flip above when there is no room below, and clamp to the window.
	 */
	const updateMenuRect = useCallback(() => {
		const current = menuRef.current;
		const anchor = current ? blockRefs.current.get(current.index) : undefined;
		if (!current || !anchor || typeof window === "undefined") {
			setMenuRect((old) => (old === null ? old : null));
			return;
		}
		const rect = anchor.getBoundingClientRect();
		const width = Math.min(MENU_WIDTH, rect.width);
		const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
		const spaceBelow = window.innerHeight - rect.bottom;
		const spaceAbove = rect.top;
		const next: MenuRect = spaceBelow < MENU_MAX_HEIGHT + 8 && spaceAbove > spaceBelow
			? {
				left,
				width,
				bottom: Math.max(8, Math.min(window.innerHeight - 8, window.innerHeight - rect.top + 4)),
			}
			: {
				left,
				width,
				top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - MENU_MAX_HEIGHT - 8)),
			};
		setMenuRect((old) => (sameRect(old, next) ? old : next));
	}, []);

	/** Auto-height every textarea to its content (min one line, long lines wrap). */
	useLayoutEffect(() => {
		for (const element of textareas.current.values()) {
			if (!element) continue;
			element.style.height = "auto";
			element.style.height = `${element.scrollHeight}px`;
		}
		updateMenuRect();
	}, [blocks, updateMenuRect]);

	useLayoutEffect(() => { updateMenuRect(); }, [menu, updateMenuRect]);

	useEffect(() => {
		if (!menu) return;
		const rePlace = () => updateMenuRect();
		window.addEventListener("scroll", rePlace, true);
		window.addEventListener("resize", rePlace);
		return () => {
			window.removeEventListener("scroll", rePlace, true);
			window.removeEventListener("resize", rePlace);
		};
	}, [menu, updateMenuRect]);

	useEffect(() => () => {
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
	}, []);

	/** Create the `.md` material on first edit. A failed attempt keeps the draft and retries next edit. */
	const ensureFile = useCallback(async (): Promise<string | null> => {
		if (fileIdRef.current) return fileIdRef.current;
		if (creating.current) return null;
		creating.current = true;
		try {
			const title = typeof window.prompt === "function" ? (window.prompt("Note title", "New note") || "New note").trim() || "New note" : "New note";
			const date = new Date().toISOString().slice(0, 10);
			const form = new FormData();
			form.set("subjectId", tile.subjectId);
			const file = new File([blocksToMarkdown(blocksRef.current)], `${date} ${title}.md`, { type: "text/markdown" });
			form.append("files", file, file.name);
			const created = await fetch("/api/study/materials", { method: "POST", body: form });
			if (!created.ok) throw new Error("create failed");
			const data = await created.json() as { materials?: Array<{ material?: { id?: string } }> };
			const id = data.materials?.[0]?.material?.id;
			if (!id) throw new Error("no material id");
			try {
				await fetch("/api/study/library", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "set-meta", id, meta: { source: "notes", kind: "other", title } }),
				});
			} catch { /* the note is already saved; metadata is cosmetic */ }
			fileIdRef.current = id;
			setState({ fileId: id, markdown: blocksToMarkdown(blocksRef.current) });
			return id;
		} catch {
			return null;
		} finally {
			creating.current = false;
		}
	}, [setState, tile.subjectId]);

	const saveNow = useCallback(async () => {
		if (timer.current !== undefined) { window.clearTimeout(timer.current); timer.current = undefined; }
		const id = await ensureFile();
		if (!id) { setStatus("error"); return; }
		setStatus("saving");
		try {
			const response = await fetch("/api/study/note", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ materialId: id, text: blocksToMarkdown(blocksRef.current) }),
			});
			if (!response.ok) throw new Error("save failed");
			dirtyRef.current = false;
			setStatus("saved");
		} catch {
			setStatus("error");
		}
	}, [ensureFile]);

	/** Persist the live draft with the layout and schedule a debounced save. */
	const commit = useCallback((next: MarkdownBlock[]) => {
		blocksRef.current = next;
		setBlocks(next);
		setState({ markdown: blocksToMarkdown(next) });
		dirtyRef.current = true;
		setStatus("idle");
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => { void saveNow(); }, AUTOSAVE_MS);
	}, [saveNow, setState]);

	const onChange = (index: number, text: string) => {
		const current = blocksRef.current[index];
		if (!current) return;
		const next = blocks.slice();
		// Typing shortcuts only apply to a plain paragraph whose whole line is the prefix.
		const converted = current.type === "paragraph" ? markdownShortcut(text) : null;
		if (converted) {
			next[index] = converted;
			setMenu(null);
			commit(next);
			requestAnimationFrame(() => focusBlock(index));
			return;
		}
		if (current.type === "paragraph" || current.type === "h1" || current.type === "h2" || current.type === "quote" || current.type === "code") {
			next[index] = { ...current, text };
		} else {
			const items = (current.items ?? []).slice();
			items[0] = { ...(items[0] ?? { text: "", done: false }), text };
			next[index] = { ...current, items };
		}
		const command = /^\/[a-z]*$/i.test(text) ? text : null;
		setMenu(command === null ? null : { index, active: 0, command });
		commit(next);
	};

	const onItemChange = (index: number, itemIndex: number, text: string) => {
		const current = blocksRef.current[index];
		if (!current) return;
		const items = (current.items ?? []).slice();
		items[itemIndex] = { ...(items[itemIndex] ?? { text: "", done: false }), text };
		const next = blocks.slice();
		next[index] = { ...current, items };
		commit(next);
	};

	const toggleItem = (index: number, itemIndex: number) => {
		const current = blocksRef.current[index];
		if (!current || current.type !== "todo") return;
		const items = (current.items ?? []).slice();
		const item = items[itemIndex];
		if (!item) return;
		items[itemIndex] = { ...item, done: !item.done };
		const next = blocks.slice();
		next[index] = { ...current, items };
		commit(next);
	};

	const pickCommand = (command: string) => {
		if (!menu) return;
		const next = applySlashCommand(blocks, menu.index, command);
		setMenu(null);
		commit(next);
		requestAnimationFrame(() => focusBlock(menu.index));
	};

	/** Ctrl/Cmd+B/I/E wrap the selection (or insert markers around the caret). */
	const format = (element: HTMLTextAreaElement, index: number, marker: string, itemIndex?: number) => {
		const current = blocksRef.current[index];
		if (!current) return;
		const start = element.selectionStart;
		const end = element.selectionEnd;
		const source = element.value;
		const selected = source.slice(start, end);
		const wrapped = source.slice(0, start) + marker + selected + marker + source.slice(end);
		const caretStart = start + marker.length;
		const caretEnd = caretStart + selected.length;
		const next = blocks.slice();
		if (itemIndex !== undefined && (current.type === "list" || current.type === "todo")) {
			const items = (current.items ?? []).slice();
			if (!items[itemIndex]) return;
			items[itemIndex] = { ...items[itemIndex]!, text: wrapped };
			next[index] = { ...current, items };
		} else if ("text" in current) {
			next[index] = { ...current, text: wrapped };
		} else {
			return;
		}
		commit(next);
		requestAnimationFrame(() => {
			element.focus();
			element.setSelectionRange(caretStart, caretEnd);
		});
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, index: number, itemIndex?: number) => {
		if (menu && menu.index === index) {
			const choices = SLASH_COMMANDS.filter((c) => c.command.startsWith(menu.command.toLowerCase()));
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setMenu({ ...menu, active: (menu.active + 1) % Math.max(1, choices.length) });
				return;
			}
			if (event.key === "ArrowUp") {
				event.preventDefault();
				setMenu({ ...menu, active: (menu.active - 1 + choices.length) % Math.max(1, choices.length) });
				return;
			}
			if (event.key === "Enter") {
				event.preventDefault();
				if (choices.length) pickCommand(choices[Math.min(menu.active, choices.length - 1)]!.command);
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setMenu(null);
				return;
			}
		}
		const mod = event.ctrlKey || event.metaKey;
		if (mod && !event.shiftKey && !event.altKey) {
			const key = event.key.toLowerCase();
			if (key === "s") { event.preventDefault(); void saveNow(); return; }
			const element = event.currentTarget;
			if (key === "b") { event.preventDefault(); format(element, index, "**", itemIndex); return; }
			if (key === "i") { event.preventDefault(); format(element, index, "*", itemIndex); return; }
			if (key === "e") { event.preventDefault(); format(element, index, "`", itemIndex); return; }
		}
		if (event.key === "Tab") {
			event.preventDefault();
			focusRelative(index, event.shiftKey ? -1 : 1);
			return;
		}
		if (event.key === "Enter" && !event.shiftKey) {
			const current = blocksRef.current[index];
			if (current && (current.type === "list" || current.type === "todo")) {
				const items = (current.items ?? []).slice();
				items.push({ text: "", done: false });
				const next = blocks.slice();
				next[index] = { ...current, items };
				commit(next);
				event.preventDefault();
				focusKey(refKey(index, items.length - 1));
				requestAnimationFrame(() => {
					const element = textareas.current.get(refKey(index, items.length - 1));
					element?.setSelectionRange(element.value.length, element.value.length);
				});
			} else if (index === blocksRef.current.length - 1) {
				const next = [...blocksRef.current, { type: "paragraph" as const, text: "" }];
				commit(next);
				event.preventDefault();
				focusBlock(index + 1);
			}
		}
	};

	const onPaste = async (event: ClipboardEvent<HTMLTextAreaElement>, index: number, itemIndex?: number) => {
		const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
		if (!image) return; // normal text paste: never interfere with the draft
		event.preventDefault();
		const element = event.currentTarget;
		const current = blocksRef.current[index];
		if (!current) return;
		const isItem = itemIndex !== undefined && (current.type === "list" || current.type === "todo");
		if (!isItem && !("text" in current)) return;
		const form = new FormData();
		form.set("subjectId", tile.subjectId);
		const materialId = fileIdRef.current ?? await ensureFile();
		if (!materialId) { setNoticeFor("Could not paste image — draft kept."); return; }
		form.set("materialId", materialId);
		form.append("image", image, image.name || "pasted-image");
		try {
			const response = await fetch("/api/study/note-image", { method: "POST", body: form });
			if (!response.ok) throw new Error("upload failed");
			const data = await response.json() as { url?: string };
			if (!data.url) throw new Error("no url");
			const start = element.selectionStart;
			const end = element.selectionEnd;
			const snippet = `![](${data.url})`;
			const source = element.value;
			const nextText = source.slice(0, start) + snippet + source.slice(end);
			const next = blocks.slice();
			if (isItem && itemIndex !== undefined) {
				const items = (current.items ?? []).slice();
				if (!items[itemIndex]) return;
				items[itemIndex] = { ...items[itemIndex]!, text: nextText };
				next[index] = { ...current, items };
			} else if ("text" in current) {
				next[index] = { ...current, text: nextText };
			} else {
				return;
			}
			commit(next);
			requestAnimationFrame(() => {
				element.focus();
				element.setSelectionRange(start + snippet.length, start + snippet.length);
			});
		} catch {
			setNoticeFor("Could not paste image — draft kept.");
		}
	};

	const deleteBlock = (index: number) => {
		const next = blocksRef.current.filter((_, i) => i !== index);
		commit(next.length ? next : [{ type: "paragraph", text: "" }]);
		setHandleOpen(null);
		focusBlock(Math.max(0, index - 1));
	};

	const duplicateBlock = (index: number) => {
		const current = blocksRef.current[index];
		if (!current) return;
		const next = blocksRef.current.slice();
		next.splice(index + 1, 0, structuredClone(current));
		commit(next);
		setHandleOpen(null);
		focusBlock(index + 1);
	};

	const stopPointer = (event: ReactPointerEvent) => event.stopPropagation();
	const activeCommands = menu
		? SLASH_COMMANDS.filter((c) => c.command.startsWith(menu.command.toLowerCase()))
		: [];

	// Portaled so the scrollport of .blocks can never clip the choices; fixed
	// positioning keeps the full menu visible even for the last block.
	const slashMenu = menu && menuRect && typeof document !== "undefined"
		? createPortal(
			<div
				className={styles.slashMenu}
				role="listbox"
				aria-label="Insert block"
				style={{
					left: menuRect.left,
					...(menuRect.top !== undefined ? { top: menuRect.top } : {}),
					...(menuRect.bottom !== undefined ? { bottom: menuRect.bottom } : {}),
					width: menuRect.width,
				}}
				onPointerDown={stopPointer}
			>
				{activeCommands.length === 0 ? (
					<div className={styles.slashEmpty}>No matching block</div>
				) : activeCommands.map((command) => (
					<button
						key={command.command}
						type="button"
						role="option"
						aria-selected={activeCommands[menu.active]?.command === command.command}
						className={`${styles.slashRow} ${activeCommands[menu.active]?.command === command.command ? styles.slashActive : ""}`}
						onPointerDown={stopPointer}
						onClick={() => pickCommand(command.command)}
					>
						<span className={styles.slashCommand}>{command.command}</span>
						<span className={styles.slashLabel}>{command.label}</span>
					</button>
				))}
			</div>,
			document.body,
		)
		: null;

	return (
		<div className={styles.editor} data-testid="note-editor" onPointerDown={stopPointer}>
			<div className={styles.blocks}>
				{blocks.map((block, index) => {
					const isList = block.type === "list" || block.type === "todo";
					return (
						<div
							key={index}
							ref={(element) => { blockRefs.current.set(index, element); }}
							className={`${styles.block} ${isList ? styles.listBlock : ""}`}
							data-block-index={index}
						>
							<div className={styles.handleWrap}>
								<button
									type="button"
									className={styles.handle}
									aria-label="Block options"
									aria-expanded={handleOpen === index}
									onPointerDown={stopPointer}
									onClick={() => setHandleOpen(handleOpen === index ? null : index)}
								>
									⋮
								</button>
								{handleOpen === index && (
									<div className={styles.handleMenu} role="menu" aria-label="Block options">
										<button type="button" role="menuitem" onPointerDown={stopPointer} onClick={() => duplicateBlock(index)}>Duplicate</button>
										<button type="button" role="menuitem" onPointerDown={stopPointer} onClick={() => deleteBlock(index)}>Delete</button>
									</div>
								)}
							</div>
							{block.type === "divider" ? (
								<div className={styles.divider} role="separator" />
							) : isList ? (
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
										<textarea
											ref={(element) => { textareas.current.set(refKey(index, itemIndex), element); }}
											className={`${styles.textarea} ${styles.itemText} ${item.done ? styles.done : ""}`}
											value={item.text}
											rows={1}
											spellCheck
											onPointerDown={stopPointer}
											onChange={(event) => onItemChange(index, itemIndex, event.target.value)}
											onKeyDown={(event) => onKeyDown(event, index, itemIndex)}
											onPaste={(event) => { void onPaste(event, index, itemIndex); }}
										/>
									</div>
								))
							) : (
								<textarea
									ref={(element) => { textareas.current.set(refKey(index), element); }}
									className={`${styles.textarea} ${block.type === "h1" ? styles.h1 : ""} ${block.type === "h2" ? styles.h2 : ""} ${block.type === "code" ? styles.code : ""}`}
									value={block.text ?? ""}
									placeholder={index === 0 ? PLACEHOLDER : undefined}
									rows={1}
									spellCheck
									onPointerDown={stopPointer}
									onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onChange(index, event.target.value)}
									onKeyDown={(event) => onKeyDown(event, index)}
									onPaste={(event) => { void onPaste(event, index); }}
								/>
							)}
						</div>
					);
				})}
			</div>
			{slashMenu}
			<div className={styles.status} aria-live="polite">
				{notice && <span className={styles.notice}>{notice}</span>}
				{status === "saving" && <span>Saving…</span>}
				{status === "saved" && <span>Saved</span>}
				{status === "error" && (
					<>
						<span>Could not save — retry</span>
						<button type="button" className={styles.retry} onPointerDown={stopPointer} onClick={() => { void saveNow(); }}>Retry</button>
					</>
				)}
			</div>
		</div>
	);
}

// Module side effect, never in a render body: last registration wins.
import { registerTileKind } from "../tile-registry.tsx";
registerTileKind("note", NoteTile);
