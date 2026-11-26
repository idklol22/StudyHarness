/**
 * Today's cache rules, kept pure: newest `updatedAt` wins, tombstones are
 * retained in the cache but never surfaced by a view, and a missing/corrupt
 * record is an empty v1 record. Disk IO lives in src/server/today.ts.
 */
import type { CategoryRow, HubPullChange, HubPullResult, TaskRow, TodayCache, TodayLocalStore } from "./model.ts";

export const emptyTodayCache = (): TodayCache => ({ version: 1, cursor: 0, rows: {} });
export const emptyTodayLocalStore = (): TodayLocalStore => ({ version: 1, rows: {} });

const objectOf = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const rowish = (value: unknown): value is TaskRow & CategoryRow => {
	const row = objectOf(value);
	return !!row && typeof row.id === "string" && row.id.length > 0 &&
		typeof row.updatedAt === "string" && (row.deletedAt === null || row.deletedAt === undefined || typeof row.deletedAt === "string");
};

/** Tolerate missing, truncated or hand-edited files: never throw on a read. */
export function parseTodayCache(raw: string | null | undefined): TodayCache {
	if (!raw) return emptyTodayCache();
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return emptyTodayCache(); }
	const record = objectOf(parsed);
	if (!record || record.version !== 1 || typeof record.cursor !== "number" || !Number.isFinite(record.cursor)) return emptyTodayCache();
	const source = objectOf(record.rows);
	const cache: TodayCache = { version: 1, cursor: Math.max(0, Math.floor(record.cursor)), rows: {} };
	if (!source) return cache;
	for (const table of ["task", "category"] as const) {
		const rows = objectOf(source[table]);
		if (!rows) continue;
		const kept: Record<string, TaskRow | CategoryRow> = {};
		for (const [id, value] of Object.entries(rows)) {
			if (!rowish(value) || value.id !== id) continue;
			kept[id] = value as TaskRow | CategoryRow;
		}
		cache.rows[table] = kept;
	}
	return cache;
}

export function parseTodayLocalStore(raw: string | null | undefined): TodayLocalStore {
	if (!raw) return emptyTodayLocalStore();
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return emptyTodayLocalStore(); }
	const record = objectOf(parsed);
	if (!record || record.version !== 1) return emptyTodayLocalStore();
	const source = objectOf(record.rows);
	const store: TodayLocalStore = { version: 1, rows: {} };
	if (!source) return store;
	for (const [id, value] of Object.entries(source)) {
		if (!rowish(value) || value.id !== id) continue;
		store.rows[id] = value as TaskRow;
	}
	return store;
}

/**
 * Upsert one row: the newest `updatedAt` wins. An older change can never bring
 * a tombstoned row back, and neither can a same-stamp change.
 */
export function mergeChange(cache: TodayCache, change: HubPullChange): TodayCache {
	const table = change.table;
	const row = change?.row;
	if ((table !== "task" && table !== "category") || !rowish(row)) return cache;
	const rows = { ...(cache.rows[table] ?? {}) };
	const current = rows[row.id];
	if (current && typeof current.updatedAt === "string" && current.updatedAt >= row.updatedAt) return cache;
	rows[row.id] = row as TaskRow | CategoryRow;
	return { ...cache, rows: { ...cache.rows, [table]: rows } };
}

/** Apply a whole pull in order and advance the cursor without ever regressing it. */
export function mergePull(cache: TodayCache, pull: HubPullResult): TodayCache {
	let next = cache;
	for (const change of pull?.changes ?? []) next = mergeChange(next, change);
	const cursor = Number.isFinite(pull?.cursor) ? Math.max(next.cursor, 0, Math.floor(pull.cursor)) : next.cursor;
	return cursor === next.cursor ? next : { ...next, cursor };
}

/** Merge a locally written task into both records (same newest-wins rule). */
export function mergeTaskIntoCache(cache: TodayCache, row: TaskRow): TodayCache {
	return mergeChange(cache, { table: "task", row });
}

export function mergeTaskIntoStore(store: TodayLocalStore, row: TaskRow): TodayLocalStore {
	if (!rowish(row)) return store;
	const current = store.rows[row.id];
	if (current && current.updatedAt >= row.updatedAt) return store;
	return { ...store, rows: { ...store.rows, [row.id]: row } };
}

/** Live task rows of a table, excluding tombstones (and archived categories). */
export function cacheRows(cache: TodayCache, table: "task"): TaskRow[];
export function cacheRows(cache: TodayCache, table: "category"): CategoryRow[];
export function cacheRows(cache: TodayCache, table: "task" | "category"): Array<TaskRow | CategoryRow> {
	const rows = Object.values(cache.rows[table] ?? {});
	if (table === "task") return rows.filter((row): row is TaskRow => !row.deletedAt);
	return rows.filter((row): row is CategoryRow => !row.deletedAt && !(row as CategoryRow).archived);
}

/** Offline mirror rows, excluding tombstones. */
export function storeRows(store: TodayLocalStore): TaskRow[] {
	return Object.values(store.rows).filter((row) => !row.deletedAt);
}
