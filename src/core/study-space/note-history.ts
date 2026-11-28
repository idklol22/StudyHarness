/**
 * FIX B2 — pure snapshot-history rules for note saves. The editor keeps the
 * array in localStorage under `historyKey(noteId)`; this module owns the cap,
 * de-duplication and restore-safe ordering so the behaviour is unit-testable.
 */
export interface NoteVersion {
	id: string;
	markdown: string;
	savedAt: string;
}

/** Newest first; old versions are dropped once the list reaches this size. */
export const MAX_NOTE_VERSIONS = 20;

export const historyKey = (noteId: string): string => `lh:note-history:${noteId || "draft"}`;

/** Add a snapshot unless it equals the newest one. Returns a new array. */
export function addVersion(
	history: readonly NoteVersion[],
	markdown: string,
	savedAt: string = new Date().toISOString(),
): NoteVersion[] {
	if (typeof markdown !== "string" || !Array.isArray(history)) return history ? [...history] : [];
	if (history[0]?.markdown === markdown) return [...history];
	const version: NoteVersion = {
		id: `${Date.parse(savedAt) || Date.now()}-${history.length}`,
		markdown,
		savedAt,
	};
	return [version, ...history].slice(0, MAX_NOTE_VERSIONS);
}

/** Defensive read for data coming out of localStorage. */
export function normalizeHistory(value: unknown): NoteVersion[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry): NoteVersion[] => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
		const raw = entry as Record<string, unknown>;
		if (typeof raw.markdown !== "string" || typeof raw.savedAt !== "string") return [];
		return [{
			id: typeof raw.id === "string" ? raw.id : `${raw.savedAt}-0`,
			markdown: raw.markdown,
			savedAt: raw.savedAt,
		}];
	}).slice(0, MAX_NOTE_VERSIONS);
}
