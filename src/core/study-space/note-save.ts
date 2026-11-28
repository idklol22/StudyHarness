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
