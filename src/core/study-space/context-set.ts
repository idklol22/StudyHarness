/**
 * 03-T134 — pure helper for the "Add chat" context chip. Derives a compact,
 * ordered description of every open tile (any subject), independent of the
 * chat engine and the library index. No React, no DOM, no IO: the caller feeds
 * it the same `TileRef[]` / ordered ids that back `visibleContextOf`, so the
 * chip can be rendered from a live snapshot even while a chat is loading.
 *
 * The chip is informational: it never changes the chat's POST `viewContext`
 * field (T130) and is never persisted with the tile.
 */

import { visibleContextOf, type TileRef, type VisibleContextEntry } from "./kinds.ts";

export interface ChatContextSet {
	/** Ordered, deduped entries — the same shape as `visibleContextOf`. */
	tiles: VisibleContextEntry[];
	/** Unique subject ids in first-seen order. */
	subjectIds: string[];
	/** Unique file ids in first-seen order. */
	fileIds: string[];
	/** e.g. "3 open files · 2 subjects" or "No open files". */
	summary: string;
}

export interface ContextListRow {
	/** Subject name (or the id when the name is unknown). */
	subject: string;
	/** File title. */
	title: string;
	/** 1-based page, when known. */
	page?: number;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A tile is usable when it has an id, a subject id and a well-formed state bag. */
function isUsable(value: unknown): value is TileRef {
	if (!value || typeof value !== "object") return false;
	const tile = value as Partial<TileRef>;
	if (typeof tile.id !== "string" || !tile.id) return false;
	if (typeof tile.subjectId !== "string" || !tile.subjectId) return false;
	const state: unknown = tile.state;
	return state === undefined || (!!state && typeof state === "object" && !Array.isArray(state));
}

/**
 * Count the "open files": every distinct fileId plus every non-chat tile that
 * has no fileId (a note counts as one open file; a chat does not). Repeats of
 * the same file are counted once.
 */
function fileCount(entries: readonly VisibleContextEntry[]): number {
	const ids = new Set<string>();
	let loose = 0;
	for (const entry of entries) {
		if (entry.fileId) ids.add(entry.fileId);
		else if (entry.kind !== "chat") loose += 1;
	}
	return ids.size + loose;
}

/**
 * Derive the chip data from the open tiles and the strip's reading order.
 * Pure: nothing is mutated and a fresh object/arrays are returned each call.
 * Malformed tile entries (null, string `state`, missing ids) are skipped by
 * `visibleContextOf`; the id lists use only well-formed strings.
 */
export function contextSetOf(tiles: readonly TileRef[], ids: readonly string[]): ChatContextSet {
	const usable = (Array.isArray(tiles) ? tiles : []).filter(isUsable);
	const ordered = Array.isArray(ids) ? ids : [];
	const entries = visibleContextOf(usable, ordered);
	const byId = new Map<string, TileRef>();
	for (const tile of usable) if (!byId.has(tile.id)) byId.set(tile.id, tile);
	const subjectIds: string[] = [];
	const seenSubjects = new Set<string>();
	const fileIds: string[] = [];
	const seenFiles = new Set<string>();
	const seenTiles = new Set<string>();
	for (const id of ordered) {
		if (typeof id !== "string" || seenTiles.has(id)) continue;
		seenTiles.add(id);
		const tile = byId.get(id);
		if (!tile) continue;
		if (!seenSubjects.has(tile.subjectId)) {
			seenSubjects.add(tile.subjectId);
			subjectIds.push(tile.subjectId);
		}
		if (typeof tile.fileId === "string" && tile.fileId && !seenFiles.has(tile.fileId)) {
			seenFiles.add(tile.fileId);
			fileIds.push(tile.fileId);
		}
	}
	const files = fileCount(entries);
	const subjectLabel = plural(subjectIds.length, "subject");
	// Chat-only tiles have no files, but they still carry subjects: keep the
	// subject count instead of collapsing to the empty-context label.
	const summary = entries.length === 0
		? "No open files"
		: files === 0
			? `0 open files · ${subjectLabel}`
			: `${plural(files, "open file")} · ${subjectLabel}`;
	return { tiles: entries, subjectIds, fileIds, summary };
}

/**
 * A stable key for the entries `visibleContextOf` emits, so a row can resolve
 * its source tile with one map lookup instead of a linear `find` + a fresh
 * `visibleContextOf([tile], [tile.id])` allocation per row.
 */
function entryKey(entry: Pick<VisibleContextEntry, "kind" | "fileId" | "title" | "page">): string {
	return `${entry.kind}\u0000${entry.fileId ?? ""}\u0000${entry.title}\u0000${entry.page ?? ""}`;
}

/** The same page normalisation as `visibleContextOf`, read straight from a tile. */
function tilePage(tile: TileRef): number | undefined {
	const state: unknown = tile.state;
	const page = state && typeof state === "object" && !Array.isArray(state)
		? (state as Record<string, unknown>).page
		: undefined;
	return typeof page === "number" && Number.isFinite(page) ? Math.max(1, Math.floor(page)) : undefined;
}

/**
 * Pure list builder for the chip's popover: one `subject — title (p. N)` row
 * per context entry, in reading order. The subject name comes from the library
 * when supplied; ids are used as a stable fallback. Chat rows and untitled
 * entries are omitted (they have no file to name).
 */
export function contextListOf(
	set: ChatContextSet,
	tiles: readonly TileRef[],
	names: Readonly<Record<string, string>> = {},
): ContextListRow[] {
	// One pass over the tiles builds the lookup; rows below never re-scan them.
	const byEntry = new Map<string, TileRef>();
	for (const tile of tiles) {
		if (!tile || typeof tile !== "object" || typeof tile.id !== "string") continue;
		const signature = entryKey({
			kind: tile.kind,
			fileId: tile.fileId,
			title: tile.title,
			page: tilePage(tile),
		});
		if (!byEntry.has(signature)) byEntry.set(signature, tile);
	}
	const rows: ContextListRow[] = [];
	const seen = new Set<string>();
	for (const entry of set.tiles) {
		if (!entry || entry.kind === "chat") continue;
		const title = typeof entry.title === "string" ? entry.title.trim() : "";
		if (!title) continue;
		const key = entry.fileId ? `file:${entry.fileId}:${entry.page ?? ""}` : `title:${title}:${entry.page ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const source = byEntry.get(entryKey(entry));
		const subjectId = source?.subjectId ?? "";
		const subjectName = names[subjectId];
		rows.push({
			subject: typeof subjectName === "string" && subjectName.trim() ? subjectName : (subjectId || "Workspace"),
			title,
			...(entry.page !== undefined ? { page: entry.page } : {}),
		});
	}
	return rows;
}
