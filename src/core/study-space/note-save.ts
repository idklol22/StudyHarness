/**
 * 01-T149 — pure data-safety rules shared by the Workspace note tile and the
 * reader's Markdown edit mode. No IO, no DOM, no React.
 *
 * The two ways a note can lose content are (1) an autosave firing before the
 * initial text has arrived and (2) an empty document being written over a
 * non-empty file because a load failed or an editor reset. Both are decided
 * here so the tile and the reader cannot drift apart.
 */

/** The load handshake: autosave is only allowed once the text is in hand. */
export type NoteLoadState = "loading" | "ready";

export interface NoteSaveGuardInput {
	/** Whether the initial content has loaded. */
	loadState: NoteLoadState;
	/** The last text known to be on disk (also the text an undo restores). */
	saved: string;
	/** The text about to be written. */
	next: string;
	/** Only true for a deliberate select-all + delete or removal of the last block. */
	explicitClear?: boolean;
}

/** A refusal carries why; an allowed clear carries the text to restore. */
export type NoteSaveDecision =
	| { save: false; reason: "loading" | "empty-overwrite" }
	| { save: true; undo?: string };

const empty = (value: string): boolean => typeof value !== "string" || value.trim() === "";

/**
 * Decide whether a note write may go out. A blank document never replaces a
 * non-empty file unless the learner deliberately cleared it; even then the
 * previous text is returned as `undo` so the caller can offer a recovery.
 */
export function noteSaveDecision(input: NoteSaveGuardInput): NoteSaveDecision {
	if (!input || input.loadState !== "ready") return { save: false, reason: "loading" };
	const saved = typeof input.saved === "string" ? input.saved : "";
	const next = typeof input.next === "string" ? input.next : "";
	if (empty(next) && !empty(saved)) {
		return input.explicitClear ? { save: true, undo: saved } : { save: false, reason: "empty-overwrite" };
	}
	return { save: true };
}

// ── Note creation / persistence (FIX B1) ────────────────────────────────────
// Pure rules shared by the tile (client), the Study service (server) and the
// tests. No IO, no DOM: the localStorage seam is injected as a tiny interface.

/** Windows/Mac-unfriendly characters plus control characters, including both separators. */
const INVALID_NOTE_NAME = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
export const NOTE_NAME_MAX = 90;

/** A user-entered note name → safe, single-line file-name stem (never a path). */
export function sanitizeNoteName(raw: unknown, fallback = "New note"): string {
	const text = typeof raw === "string" ? raw.replace(INVALID_NOTE_NAME, " ").replace(/\s+/g, " ").trim() : "";
	return (text || fallback).slice(0, NOTE_NAME_MAX);
}

/** `<YYYY-MM-DD> <name>.md`, with the name validated first. */
export function noteFileName(name: unknown, date = new Date().toISOString().slice(0, 10)): string {
	const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);
	return `${day} ${sanitizeNoteName(name)}.md`;
}

/**
 * Case-insensitive collision check. A taken name gets ` (2)`, ` (3)`… appended
 * to the stem (never an overwrite). `unique` is false when a suffix was used,
 * so the UI can warn while letting the learner edit the suggestion.
 */
export function uniqueNoteFileName(fileName: string, usedNames: Iterable<string>): { fileName: string; unique: boolean } {
	const used = new Set([...usedNames].map((name) => name.toLowerCase()));
	if (!used.has(fileName.toLowerCase())) return { fileName, unique: true };
	const stem = fileName.toLowerCase().endsWith(".md") ? fileName.slice(0, -3) : fileName;
	for (let n = 2; ; n++) {
		const suffix = ` (${n})`;
		const candidate = `${stem.slice(0, NOTE_NAME_MAX + 11 - suffix.length).trimEnd()}${suffix}.md`;
		if (!used.has(candidate.toLowerCase())) return { fileName: candidate, unique: false };
	}
}

/** Prefill for the save dialog: the chat/topic the note was opened from, else the subject. */
export function defaultSubjectFromContext(input: {
	topicName?: string;
	chatTitle?: string;
	subjectName?: string;
}): string {
	return sanitizeNoteName(input.topicName || input.chatTitle || input.subjectName || "", "");
}

export interface NoteFileMeta {
	/** The subject the note belongs to — recorded in frontmatter, never as a folder. */
	subject: string;
	/** The learner's note name (without the date or extension). */
	title: string;
	/** ISO calendar day the note was created. */
	date: string;
}

const scalar = (value: string): string => JSON.stringify(sanitizeNoteName(value, ""));

/** YAML frontmatter for the one user-visible `.md` file. */
export function noteFrontmatter(meta: NoteFileMeta): string {
	return ["---", `subject: ${scalar(meta.subject)}`, `title: ${scalar(meta.title)}`, `date: ${scalar(meta.date)}`, "---"].join("\n");
}

/** Frontmatter + the exact Markdown the editor produced (one trailing newline). */
export function serializeNoteFile(meta: NoteFileMeta, body: string): string {
	return `${noteFrontmatter(meta)}\n\n${(typeof body === "string" ? body : "").replace(/\n+$/, "")}\n`;
}

/** Read frontmatter back for compat/migration; a plain body has empty metadata. */
export function parseNoteFile(text: string): { meta: Partial<NoteFileMeta>; body: string } {
	const source = typeof text === "string" ? text : "";
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
	if (!match) return { meta: {}, body: source };
	const meta: Partial<NoteFileMeta> = {};
	for (const line of match[1]!.split(/\r?\n/)) {
		const field = /^(subject|title|date):\s*(.*)$/.exec(line);
		if (!field) continue;
		let value = field[2]!.trim();
		if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
			try { value = JSON.parse(value) as string; } catch { /* keep the raw value */ }
		}
		meta[field[1] as keyof NoteFileMeta] = value;
	}
	return { meta, body: source.slice(match[0].length).replace(/^\n/, "").replace(/\n+$/, "") };
}

// ── LocalStorage draft seam ─────────────────────────────────────────────────

export interface NoteDraftStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export const NOTE_DRAFT_PREFIX = "lh.study.note.draft.";
export const noteDraftKey = (tileId: string): string => `${NOTE_DRAFT_PREFIX}${tileId}`;

/** The browser store, when available; private mode / SSR simply disables drafts. */
export function noteDraftStore(): NoteDraftStore | undefined {
	try { return typeof localStorage === "undefined" ? undefined : localStorage; }
	catch { return undefined; }
}

/** Only Markdown text is ever read back; anything else (including quota junk) is ignored. */
export function readNoteDraft(store: NoteDraftStore | undefined, tileId: string): string | undefined {
	if (!store || typeof tileId !== "string" || !tileId) return undefined;
	try {
		const raw = store.getItem(noteDraftKey(tileId));
		return typeof raw === "string" ? raw : undefined;
	} catch { return undefined; }
}

export function writeNoteDraft(store: NoteDraftStore | undefined, tileId: string, text: string): void {
	if (!store || typeof tileId !== "string" || !tileId) return;
	try { store.setItem(noteDraftKey(tileId), typeof text === "string" ? text : ""); }
	catch { /* a full or disabled store never breaks typing */ }
}

export function clearNoteDraft(store: NoteDraftStore | undefined, tileId: string): void {
	if (!store || typeof tileId !== "string" || !tileId) return;
	try { store.removeItem(noteDraftKey(tileId)); } catch { /* ignore */ }
}
