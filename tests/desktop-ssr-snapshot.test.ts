/** T165 review: the server-rendered Today snapshot must be local-only. It
 *  reads the device cache/task files and never awaits a hub or writes state —
 *  the client effect owns the quiet refresh. node:test, no jsdom. */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { emptyLibrary } from "../src/core/study/model.ts";
import { getTodaySnapshot } from "../src/server/today.ts";

describe("Today SSR snapshot (local only)", () => {
	it("never calls a hub, never writes, and still renders device data", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "lh-ssr-snapshot-"));
		const cacheFile = path.join(dir, "today-cache.json");
		const tasksFile = path.join(dir, "today-tasks.json");
		const task = {
			id: "t-1", title: "Read chapter 4", date: "2026-11-30",
			categoryId: null, parentId: null, seriesId: null, order: 1,
			done: false, completedAt: null, time: null, durationMin: null,
			rrule: null, deadline: false, kind: "study", note: null,
			createdAt: "2026-11-29T00:00:00Z", updatedAt: "2026-11-29T00:00:00Z", deletedAt: null,
		};
		const cacheRaw = `${JSON.stringify({ version: 1, cursor: 7, rows: {} })}\n`;
		const tasksRaw = `${JSON.stringify({ version: 1, rows: { [task.id]: task } })}\n`;
		writeFileSync(cacheFile, cacheRaw);
		writeFileSync(tasksFile, tasksRaw);
		const configCalls: string[] = [];
		try {
			const data = getTodaySnapshot("2026-11-30", {
				now: () => new Date("2026-11-30T12:00:00Z"),
				cacheFile, tasksFile, memoryRoot: path.join(dir, "memory"),
				library: () => emptyLibrary(),
				cards: () => [],
				chats: () => [],
				links: () => [],
				config: () => { configCalls.push("config"); return null; },
				hub: () => { throw new Error("SSR must never create a hub client"); },
			});
			assert.deepEqual(configCalls, [], "the SSR path must not even look up hub config");
			assert.equal(data.date, "2026-11-30");
			assert.equal(data.synced, false);
			assert.equal(data.groups.flatMap(group => group.tasks).some(row => row.title === task.title), true);
			assert.equal(readFileSync(cacheFile, "utf8"), cacheRaw, "cache file was rewritten during SSR");
			assert.equal(readFileSync(tasksFile, "utf8"), tasksRaw, "task file was rewritten during SSR");
			assert.deepEqual(readdirSync(dir).sort(), ["today-cache.json", "today-tasks.json"], "no files created during SSR");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("works with no device files at all (offline first launch)", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "lh-ssr-empty-"));
		try {
			const data = getTodaySnapshot("2026-11-30", {
				now: () => new Date("2026-11-30T12:00:00Z"),
				cacheFile: path.join(dir, "absent-cache.json"),
				tasksFile: path.join(dir, "absent-tasks.json"),
				memoryRoot: path.join(dir, "memory"),
				library: () => emptyLibrary(),
				cards: () => [],
				chats: () => [],
				links: () => [],
				hub: () => { throw new Error("SSR must never create a hub client"); },
			});
			assert.equal(data.groups.reduce((n, group) => n + group.tasks.length, 0), 0, "a fresh boot has no tasks");
			assert.deepEqual(data.comingUp, []);
			assert.equal(data.synced, false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
