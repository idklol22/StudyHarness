/**
 * T127 — the public study-space TILE CONTRACT. Pure: types + helpers, no React
 * runtime, no DOM, no IO. The shell imports these through the single
 * `@/src/core` barrel (see eslint.config.mjs) so later lanes can add real
 * renderers without changing the workspace shell.
 *
 * The five kinds are fixed here. A tile is a reference into the Study library
 * (`subjectId`, optional `fileId`/`chatId`) plus a small per-tile `state` bag.
 * The one cross-lane rule is `state.page`: PDF and slides tiles write it, and
 * `visibleContextOf` reads it to describe what the learner can currently see.
 */

import type { Library, Subject } from "../study/model.ts";

/** The closed set of kinds the workspace can open. */
export type TileKind = "pdf" | "slides" | "note" | "chat" | "generated";

/** One open tile: a reference plus its private, renderer-owned state. */
export interface TileRef {
	id: string;
	kind: TileKind;
	subjectId: string;
	fileId?: string;
	chatId?: string;
	title: string;
	state?: Record<string, unknown>;
}

/** One entry in the ordered description of what is currently visible. */
export interface VisibleContextEntry {
	kind: TileKind;
	fileId?: string;
	title: string;
	/** 1-based, floored. Written by PDF/slides tiles as `tile.state.page`. */
	page?: number;
}

/** Options shared by both openTile entry points (slot and workspace API). */
export interface OpenTileOptions {
	/** Target column; absent = the shell chooses. */
	column?: number;
	/** Focus the newly opened tile. */
	focus?: boolean;
	/** Id of an existing tile to stack the new window below (never a tab). */
	stackOn?: string;
}

/** Props every registered tile renderer receives from its slot. */
export interface TileComponentProps {
	tile: TileRef;
	focused: boolean;
	/** Merge this partial into `tile.state` (the slot owns the merge). */
	setState(partial: Record<string, unknown>): void;
	openTile(ref: TileRef, opts?: OpenTileOptions): void;
	/** The library entry matching `tile.subjectId`, when the shell has it. */
	subject?: Subject;
	/** The full Library, when the shell has it. Note tiles use it for wiki links. */
	library?: Library;
}

/** The value published by `StudySpaceProvider` (the shell builds it in T125). */
export interface StudySpaceApi {
	tiles: TileRef[];
	openTile(ref: TileRef, opts?: OpenTileOptions): void;
	closeTile(id: string): void;
	focusTile(id: string): void;
	/** Ordered snapshot of the open tiles, built from `visibleContextOf`. */
	visibleContext(): VisibleContextEntry[];
	/** Open a chat follow-up tile beside `parentId`, carrying the selection. */
	followUp?(parentId: string, selection: string): void;
}

/** The closed set, in a stable order (used to register placeholders). */
export const TILE_KINDS: readonly TileKind[] = ["pdf", "slides", "note", "chat", "generated"];

export function isTileKind(value: unknown): value is TileKind {
	return typeof value === "string" && (TILE_KINDS as readonly string[]).includes(value);
}

/** Options for deterministic `makeTileId` calls in tests. */
export interface MakeTileIdOptions {
	/** Fixed `Date.now()` value in ms; absent = the real clock. */
	now?: number;
	/** Random source in [0, 1); absent = `Math.random`. */
	rand?: () => number;
}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * `tile_<timestamp36>_<6 random chars>` — the same shape as `createSubject`
 * in `src/core/study/model.ts`, with a six-character suffix.
 *
 * Test seams: pass `{ now, rand }` for an exact id, or a function returning
 * the complete id (the `make`-style injection used by the Study model).
 */
export function makeTileId(options?: MakeTileIdOptions | (() => string)): string {
	if (typeof options === "function") return options();
	const now = options?.now ?? Date.now();
	const rand = options?.rand ?? Math.random;
	let suffix = "";
	for (let i = 0; i < 6; i++) {
		const raw = rand();
		const r = Number.isFinite(raw) ? raw : 0;
		const index = Math.min(35, Math.max(0, Math.floor(r * 36)));
		suffix += ID_ALPHABET.charAt(index);
	}
	const stamp = Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)).toString(36);
	return `tile_${stamp}_${suffix}`;
}

/**
 * Describe the tiles named by `ids`, in that exact order. Unknown ids are
 * skipped and repeated ids are emitted once. The input is never mutated and
 * a fresh array of fresh entries is returned every call.
 *
 * Defensive on purpose: persisted `state` can be null, an array or a string,
 * and only a finite `state.page` becomes an entry's `page` (floored to >= 1).
 */
export function visibleContextOf(tiles: readonly TileRef[], ids: readonly string[]): VisibleContextEntry[] {
	const byId = new Map<string, TileRef>();
	for (const tile of tiles) {
		if (!tile || typeof tile !== "object") continue;
		if (typeof tile.id !== "string") continue;
		if (!byId.has(tile.id)) byId.set(tile.id, tile);
	}
	const seen = new Set<string>();
	const out: VisibleContextEntry[] = [];
	for (const id of ids) {
		if (typeof id !== "string" || seen.has(id)) continue;
		seen.add(id);
		const tile = byId.get(id);
		if (!tile) continue;
		const state: unknown = tile.state;
		const page = state && typeof state === "object" && !Array.isArray(state)
			? (state as Record<string, unknown>).page
			: undefined;
		out.push({
			kind: tile.kind,
			...(tile.fileId ? { fileId: tile.fileId } : {}),
			title: tile.title,
			...(typeof page === "number" && Number.isFinite(page) ? { page: Math.max(1, Math.floor(page)) } : {}),
		});
	}
	return out;
}
