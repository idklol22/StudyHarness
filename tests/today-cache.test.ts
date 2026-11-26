/**
 * T62: cache merge rules — newest updatedAt wins, tombstones are kept in the
 * cache but hidden from views, and a corrupt/missing record is an empty v1 one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cacheRows,
	emptyTodayCache,
	emptyTodayLocalStore,
	mergeChange,
	mergePull,
	mergeTaskIntoCache,
	mergeTaskIntoStore,
	parseTodayCache,
	parseTodayLocalStore,
	storeRows,
} from "../src/core/today/cache.ts";
import type { CategoryRow, TaskRow } from "../src/core/today/model.ts";

const task = (id: string, updatedAt: string, over: Partial<TaskRow> = {}): TaskRow => ({
	id, title: `Task ${id}`, date: "2026-11-26", categoryId: null, parentId: null, seriesId: null,
	order: 0, done: false, completedAt: null, time: null, durationMin: null, rrule: null,
	deadline: false, kind: "general", note: null, createdAt: "2026-11-20T10:00:00.000Z",
	updatedAt, deletedAt: null, ...over,
});

const category = (id: string, updatedAt: string, over: Partial<CategoryRow> = {}): CategoryRow => ({
	id, name: id, color: "#fff", icon: null, order: 0, linkedSubjectId: null, archived: false,
	createdAt: "2026-11-20T10:00:00.000Z", updatedAt, deletedAt: null, ...over,
});

describe("missing or corrupt records", () => {
	it("parse to empty v1 records, not errors", () => {
		assert.deepEqual(parseTodayCache(null), emptyTodayCache());
		assert.deepEqual(parseTodayCache(undefined), emptyTodayCache());
		assert.deepEqual(parseTodayCache("{nope"), emptyTodayCache());
		assert.deepEqual(parseTodayCache("{}"), emptyTodayCache());
		assert.deepEqual(parseTodayCache('{"version":2,"cursor":3,"rows":{}}'), emptyTodayCache());
		assert.deepEqual(parseTodayLocalStore("garbage"), emptyTodayLocalStore());
		assert.deepEqual(parseTodayLocalStore('{"version":9,"rows":{}}'), emptyTodayLocalStore());
	});

	it("drop malformed rows but keep valid ones and the cursor", () => {
		const raw = JSON.stringify({
			version: 1, cursor: 7,
			rows: { task: { a: task("a", "2026-01-01T00:00:00.000Z"), bad: { id: "wrong" } }, category: null },
		});
		const parsed = parseTodayCache(raw);
		assert.equal(parsed.cursor, 7);
		assert.deepEqual(Object.keys(parsed.rows.task ?? {}), ["a"]);
	});
});

describe("newest wins", () => {
	it("keeps the later updatedAt and ignores an older change", () => {
		let cache = mergeChange(emptyTodayCache(), { table: "task", row: task("t1", "2026-11-25T00:00:00.000Z", { title: "New" }) });
		cache = mergeChange(cache, { table: "task", row: task("t1", "2026-11-20T00:00:00.000Z", { title: "Old" }) });
		cache = mergeChange(cache, { table: "task", row: task("t1", "2026-11-25T00:00:00.000Z", { title: "Same" }) });
		assert.equal((cache.rows.task?.t1 as TaskRow).title, "New");
	});

	it("keeps a tombstone and never resurrects it with an older change", () => {
		let cache = mergeChange(emptyTodayCache(), {
			table: "task", row: task("t1", "2026-11-26T00:00:00.000Z", { deletedAt: "2026-11-26T00:00:00.000Z" }),
		});
		cache = mergeChange(cache, { table: "task", row: task("t1", "2026-11-25T23:00:00.000Z") });
		cache = mergeChange(cache, { table: "task", row: task("t1", "2026-11-26T00:00:00.000Z") });
		assert.ok((cache.rows.task?.t1 as TaskRow).deletedAt);
		assert.deepEqual(cacheRows(cache, "task"), []);
	});

	it("stores rows at rows[table][row.id] and hides archived/deleted categories", () => {
		let cache = emptyTodayCache();
		cache = mergeChange(cache, { table: "category", row: category("c1", "2026-01-01T00:00:00.000Z") });
		cache = mergeChange(cache, { table: "category", row: category("c2", "2026-01-01T00:00:00.000Z", { archived: true }) });
		cache = mergeChange(cache, { table: "category", row: category("c3", "2026-01-01T00:00:00.000Z", { deletedAt: "2026-01-02T00:00:00.000Z" }) });
		assert.equal(cache.rows.category?.c1?.id, "c1");
		assert.equal(Object.keys(cache.rows.category ?? {}).length, 3, "tombstones and archived rows stay in the cache");
		assert.deepEqual(cacheRows(cache, "category").map((c) => c.id), ["c1"]);
	});
});

describe("cursor and local mirror", () => {
	it("merges a whole pull in order and advances the cursor without regressing", () => {
		const cache = mergePull(emptyTodayCache(), {
			changes: [
				{ table: "category", row: category("c1", "2026-01-01T00:00:00.000Z") },
				{ table: "task", row: task("t1", "2026-01-01T00:00:00.000Z") },
			],
			cursor: 12, more: false,
		});
		assert.equal(cache.cursor, 12);
		assert.equal(Object.keys(cache.rows.task ?? {}).length, 1);
		assert.equal(mergePull(cache, { changes: [], cursor: 3, more: false }).cursor, 12);
	});

	it("mirrors local tasks with the same newest-wins rule and hides tombstones", () => {
		let store = mergeTaskIntoStore(emptyTodayLocalStore(), task("t1", "2026-11-25T00:00:00.000Z", { title: "New" }));
		store = mergeTaskIntoStore(store, task("t1", "2026-11-20T00:00:00.000Z", { title: "Old" }));
		assert.equal(store.rows.t1?.title, "New");
		assert.equal(storeRows(store).length, 1);
		const tombstone = task("t2", "2026-11-26T00:00:00.000Z", { deletedAt: "2026-11-26T00:00:00.000Z" });
		store = mergeTaskIntoStore(store, tombstone);
		assert.deepEqual(storeRows(store).map((row) => row.id), ["t1"]);
	});

	it("a local write lands in the cache too", () => {
		const row = task("t9", "2026-11-26T00:00:00.000Z");
		const cache = mergeTaskIntoCache(emptyTodayCache(), row);
		assert.equal(cache.rows.task?.t9?.id, "t9");
	});
});
