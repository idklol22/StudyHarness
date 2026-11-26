/**
 * T62 route pins under a temp LH_DATA_DIR set BEFORE the dynamic imports:
 * validation errors, full local write rows, offline mirroring, hub pull/push
 * and the in-process 30s gate. No real network, no repo data dir writes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-today-routes-"));
const DATA = path.join(ROOT, "data");
fs.mkdirSync(DATA, { recursive: true });
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
delete process.env.HUB_URL;
delete process.env.HUB_TOKEN;

const realFetch = globalThis.fetch;
const { GET } = await import("../app/api/today/route.ts");
const { POST } = await import("../app/api/today/tasks/route.ts");
const { PATCH } = await import("../app/api/today/tasks/[id]/route.ts");
const { TODAY_HUB_CACHE_FILE, TODAY_TASKS_FILE } = await import("../config.ts");
const { localDateISO } = await import("../src/core/today/date.ts");
const { resetTodayPullGate } = await import("../src/server/today.ts");
import type { CategoryRow, TaskRow } from "../src/core/today/model.ts";

after(() => {
	globalThis.fetch = realFetch;
	delete process.env.HUB_URL;
	delete process.env.HUB_TOKEN;
	fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
	fs.rmSync(path.join(DATA, "today"), { recursive: true, force: true });
	delete process.env.HUB_URL;
	delete process.env.HUB_TOKEN;
	resetTodayPullGate();
	globalThis.fetch = (async () => { throw new Error("Unexpected hub call"); }) as typeof fetch;
});

const jsonRequest = (value: unknown, method: "POST" | "PATCH") => new Request("http://test/api/today/tasks", {
	method,
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(value),
});

const readLocal = (): Record<string, TaskRow> =>
	(JSON.parse(fs.readFileSync(TODAY_TASKS_FILE, "utf8")) as { rows: Record<string, TaskRow> }).rows;

const readCache = (): { cursor: number; rows: Record<string, Record<string, TaskRow | CategoryRow>> } =>
	JSON.parse(fs.readFileSync(TODAY_HUB_CACHE_FILE, "utf8"));

/** Seed the two records by hand so a test can make them legitimately diverge. */
const writeLocal = (rows: Record<string, TaskRow>): void => {
	fs.mkdirSync(path.dirname(TODAY_TASKS_FILE), { recursive: true });
	fs.writeFileSync(TODAY_TASKS_FILE, JSON.stringify({ version: 1, rows }));
};
const writeCache = (value: { version: 1; cursor: number; rows: Record<string, Record<string, TaskRow | CategoryRow>> }): void => {
	fs.mkdirSync(path.dirname(TODAY_HUB_CACHE_FILE), { recursive: true });
	fs.writeFileSync(TODAY_HUB_CACHE_FILE, JSON.stringify(value));
};

const categoryRow = (): CategoryRow => ({
	id: "c1", name: "Study", color: "#123456", icon: null, order: 1, linkedSubjectId: null,
	archived: false, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", deletedAt: null,
});

const taskRow = (id: string): TaskRow => ({
	id, title: "Local task", date: "2026-11-26", categoryId: null, parentId: null, seriesId: null,
	order: 0, done: false, completedAt: null, time: null, durationMin: null, rrule: null,
	deadline: false, kind: "general", note: null, createdAt: "2026-11-20T00:00:00.000Z",
	updatedAt: "2026-11-20T00:00:00.000Z", deletedAt: null,
});

const tombstone = (id: string, updatedAt: string): TaskRow => ({
	...taskRow(id), title: `Deleted ${id}`, updatedAt, deletedAt: updatedAt,
});

describe("GET /api/today", () => {
	it("rejects a malformed date and defaults to local today", async () => {
		const bad = await GET(new Request("http://test/api/today?date=2026-02-30"));
		assert.equal(bad.status, 400);
		assert.deepEqual(await bad.json(), { error: "Date must be YYYY-MM-DD." });
		const ok = await GET(new Request("http://test/api/today"));
		assert.equal(ok.status, 200);
		const body = await ok.json() as { date: string; synced: boolean; groups: unknown[]; widgets: Record<string, unknown> };
		assert.equal(body.date, localDateISO());
		assert.equal(body.synced, false);
		assert.deepEqual(body.groups, [{ categoryId: null, name: "Uncategorized", color: "", tasks: [] }]);
		assert.deepEqual(body.widgets, { readiness: null, cardsDue: null, nextExam: null, continue: null, leastRead: null });
	});
});

describe("POST /api/today/tasks", () => {
	it("writes a full wire row to both files and returns the compact view", async () => {
		const res = await POST(jsonRequest({ title: " Read chapter ", date: "2026-11-26" }, "POST"));
		assert.equal(res.status, 200);
		const result = await res.json() as { task: { id: string; title: string; meta: string }; synced: boolean };
		assert.equal(result.synced, false);
		assert.match(result.task.id, /^task_[0-9a-f]{8}$/);
		assert.equal(result.task.title, "Read chapter");
		assert.equal(result.task.meta, "");

		const row = readLocal()[result.task.id]!;
		assert.deepEqual(Object.keys(row).sort(), [
			"id", "title", "date", "categoryId", "parentId", "seriesId", "order", "done", "completedAt",
			"time", "durationMin", "rrule", "deadline", "kind", "note", "createdAt", "updatedAt", "deletedAt",
		].sort());
		assert.equal(row.date, "2026-11-26");
		assert.equal(row.categoryId, null);
		assert.equal(row.parentId, null);
		assert.equal(row.seriesId, null);
		assert.equal(row.order, 0);
		assert.equal(row.done, false);
		assert.equal(row.completedAt, null);
		assert.equal(row.time, null);
		assert.equal(row.durationMin, null);
		assert.equal(row.rrule, null);
		assert.equal(row.deadline, false);
		assert.equal(row.kind, "general");
		assert.equal(row.note, null);
		assert.equal(row.createdAt, row.updatedAt);
		assert.equal(row.deletedAt, null);
		assert.equal(readCache().rows.task?.[result.task.id]?.id, result.task.id);
	});

	it("refuses malformed bodies, bad dates and unknown categories", async () => {
		for (const bad of [{}, { title: "", date: "2026-11-26" }, { title: "x", date: "2026-02-30" },
			{ title: "x", date: "2026-11-26", categoryId: 7 }, { title: "x", date: "2026-11-26", categoryId: "nope" }, null]) {
			const res = await POST(jsonRequest(bad, "POST"));
			assert.equal(res.status, 400, JSON.stringify(bad));
			assert.equal(typeof (await res.json() as { error: string }).error, "string");
		}
		const malformed = await POST(new Request("http://test/api/today/tasks", { method: "POST", body: "not json" }));
		assert.equal(malformed.status, 400);
	});
});

describe("PATCH /api/today/tasks/:id", () => {
	const context = (id: string) => ({ params: Promise.resolve({ id }) });

	it("toggles done with completedAt, changes only the allowed fields, and 404s unknown ids", async () => {
		const created = await POST(jsonRequest({ title: "Task", date: "2026-11-26" }, "POST"));
		const { task } = await created.json() as { task: { id: string } };
		const before = readLocal()[task.id]!;
		const patched = await PATCH(jsonRequest({ done: true }, "PATCH"), context(task.id));
		assert.equal(patched.status, 200);
		const afterDone = readLocal()[task.id]!;
		assert.equal(afterDone.done, true);
		assert.equal(typeof afterDone.completedAt, "string");
		assert.equal(afterDone.title, before.title);
		assert.equal(afterDone.date, before.date);
		assert.equal(afterDone.order, before.order);
		assert.notEqual(afterDone.updatedAt, before.updatedAt);

		const unchecked = await PATCH(jsonRequest({ done: false }, "PATCH"), context(task.id));
		assert.equal(unchecked.status, 200);
		assert.equal((await unchecked.json() as { task: { done: boolean } }).task.done, false);
		assert.equal(readLocal()[task.id]?.completedAt, null);

		const renamed = await PATCH(jsonRequest({ title: "Renamed", date: "2026-11-27" }, "PATCH"), context(task.id));
		assert.equal(renamed.status, 200);
		const row = readLocal()[task.id]!;
		assert.equal(row.title, "Renamed");
		assert.equal(row.date, "2026-11-27");

		assert.equal((await PATCH(jsonRequest({}, "PATCH"), context(task.id))).status, 400);
		assert.equal((await PATCH(jsonRequest({ done: "yes" }, "PATCH"), context(task.id))).status, 400);
		assert.equal((await PATCH(jsonRequest({ done: true }, "PATCH"), context("task_unknown"))).status, 404);
	});
});

describe("HubClient.pull", () => {
	it("follows more pages by cursor and throws HubError on a non-ok response", async () => {
		const { HubClient, HubError } = await import("../src/server/cloud-agent/client.ts");
		const client = new HubClient({ hubUrl: "https://hub.test", hubToken: "tok", device: "test", timeoutMs: 1000 });
		const urls: string[] = [];
		globalThis.fetch = (async (input) => {
			const url = String(input);
			urls.push(url);
			const since = Number(new URL(url).searchParams.get("since"));
			return Response.json({ changes: [{ table: "task", row: taskRow(`task_${since}`) }], cursor: since + 1, more: since < 3 });
		}) as typeof fetch;
		const result = await client.pull();
		assert.equal(result.changes.length, 4);
		assert.equal(result.cursor, 4);
		assert.equal(result.more, false);
		assert.deepEqual(urls, [
			"https://hub.test/sync?since=0", "https://hub.test/sync?since=1",
			"https://hub.test/sync?since=2", "https://hub.test/sync?since=3",
		]);

		globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
		await assert.rejects(client.pull(), HubError);
	});
});

describe("hub online / offline", () => {
	it("pulls once per 30s, serves hub rows, and pushes writes", async () => {
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		const syncs: number[] = [];
		const ops: Array<{ table: string; row: TaskRow }> = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			assert.equal((init?.headers as Record<string, string>)?.Authorization, "Bearer token-1");
			if (url.includes("/sync")) {
				const since = Number(new URL(url).searchParams.get("since"));
				syncs.push(since);
				return Response.json({
					changes: [
						{ table: "category", row: categoryRow() },
						{ table: "task", row: { ...taskRow("task_hub"), title: "Hub task" } },
					],
					cursor: 5, more: false,
				});
			}
			if (url.endsWith("/ops")) {
				ops.push(...((JSON.parse(String(init?.body)) as { ops: typeof ops }).ops));
				return Response.json({ applied: 1, cursor: 6 });
			}
			throw new Error(`Unexpected hub URL ${url}`);
		}) as typeof fetch;

		const first = await GET(new Request("http://test/api/today?date=2026-11-26"));
		const body = await first.json() as { synced: boolean; groups: Array<{ tasks: Array<{ title: string }> }> };
		assert.equal(body.synced, true);
		assert.equal(body.groups.find((g) => g.tasks.length)?.tasks[0]?.title, "Hub task");
		assert.deepEqual(syncs, [0]);
		assert.equal(readCache().cursor, 5);

		await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.deepEqual(syncs, [0], "the 30s gate suppresses a second pull");

		const created = await POST(jsonRequest({ title: "New", date: "2026-11-26", categoryId: "c1" }, "POST"));
		const written = await created.json() as { synced: boolean; task: { id: string } };
		assert.equal(written.synced, true);
		assert.equal(ops.length, 1);
		assert.equal(ops[0]!.table, "task");
		assert.equal(ops[0]!.row.id, written.task.id);
		assert.equal(ops[0]!.row.categoryId, "c1");
	});

	it("keeps a failed push local and reports synced:false", async () => {
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async (input) => {
			if (String(input).endsWith("/ops")) return new Response("boom", { status: 500 });
			return Response.json({ changes: [], cursor: 0, more: false });
		}) as typeof fetch;
		const res = await POST(jsonRequest({ title: "Offline-ish", date: "2026-11-26" }, "POST"));
		assert.equal(res.status, 200);
		const result = await res.json() as { synced: boolean; task: { id: string } };
		assert.equal(result.synced, false);
		assert.equal(readLocal()[result.task.id]?.title, "Offline-ish");
	});

	it("falls back to the local mirror when a pull fails", async () => {
		const added = await POST(jsonRequest({ title: "Kept locally", date: "2026-11-26" }, "POST"));
		const { task } = await added.json() as { task: { id: string } };
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
		const res = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal(res.status, 200);
		const body = await res.json() as { synced: boolean; groups: Array<{ tasks: Array<{ id: string }> }> };
		assert.equal(body.synced, false);
		assert.ok(body.groups.some((group) => group.tasks.some((item) => item.id === task.id)));
	});

	it("uses the local store on a failed pull even when it diverges from the cache", async () => {
		const older = "2026-11-20T00:00:00.000Z";
		const newer = "2026-11-25T00:00:00.000Z";
		writeLocal({
			localNewer: { ...taskRow("localNewer"), title: "Local wins", updatedAt: newer },
			hubDeletedStillLive: { ...taskRow("hubDeletedStillLive"), title: "Mirror live", updatedAt: newer },
		});
		writeCache({
			version: 1, cursor: 7,
			rows: { task: {
				localNewer: { ...taskRow("localNewer"), title: "Hub older", updatedAt: older },
				hubDeletedStillLive: tombstone("hubDeletedStillLive", newer),
				cacheOnly: { ...taskRow("cacheOnly"), title: "Hub only", updatedAt: newer },
			} },
		});
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;

		const res = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal(res.status, 200);
		const body = await res.json() as {
			synced: boolean;
			groups: Array<{ tasks: Array<{ id: string; title: string }> }>;
		};
		assert.equal(body.synced, false);
		const items = body.groups.flatMap((group) => group.tasks);
		assert.deepEqual(items.map((item) => item.id).sort(), ["hubDeletedStillLive", "localNewer"],
			"the response comes from tasks.json, not from the cache's tombstone or cache-only row");
		assert.equal(items.find((item) => item.id === "localNewer")?.title, "Local wins");
		assert.equal(readCache().cursor, 7, "a failed pull leaves the cache untouched");
	});

	it("mirrors hub task rows including tombstones after a successful pull", async () => {
		const now = "2026-11-26T01:00:00.000Z";
		writeLocal({
			hubDeleted: { ...taskRow("hubDeleted"), title: "Was live", updatedAt: "2026-11-20T00:00:00.000Z" },
			localOnly: { ...taskRow("localOnly"), title: "Local only", updatedAt: "2026-11-24T00:00:00.000Z" },
		});
		writeCache({ version: 1, cursor: 3, rows: {} });
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async (input) => {
			assert.ok(String(input).includes("/sync"), "only the pull should run");
			return Response.json({
				changes: [
					{ table: "task", row: tombstone("hubDeleted", now) },
					{ table: "task", row: { ...taskRow("hubTask"), title: "From hub", updatedAt: now } },
				],
				cursor: 4, more: false,
			});
		}) as typeof fetch;

		const first = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal((await first.json() as { synced: boolean }).synced, true);
		assert.equal(readCache().cursor, 4);
		assert.ok(readLocal().hubDeleted?.deletedAt, "the tombstone must reach the local mirror");
		assert.equal(readLocal().hubTask?.title, "From hub");
		assert.equal(readLocal().localOnly?.title, "Local only", "local-only rows survive");

		delete process.env.HUB_URL;
		delete process.env.HUB_TOKEN;
		const offline = await GET(new Request("http://test/api/today?date=2026-11-26"));
		const body = await offline.json() as {
			synced: boolean;
			groups: Array<{ tasks: Array<{ id: string }> }>;
		};
		assert.equal(body.synced, false);
		const ids = body.groups.flatMap((group) => group.tasks.map((item) => item.id));
		assert.deepEqual(ids.sort(), ["hubTask", "localOnly"], "the deleted row must not reappear offline");
	});

	it("keeps synced:false on a gated GET after a failed push", async () => {
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async (input) => {
			const url = String(input);
			if (url.includes("/sync")) return Response.json({ changes: [], cursor: 1, more: false });
			if (url.endsWith("/ops")) return new Response("boom", { status: 500 });
			throw new Error(`Unexpected hub URL ${url}`);
		}) as typeof fetch;
		const first = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal((await first.json() as { synced: boolean }).synced, true);
		const written = await POST(jsonRequest({ title: "Failed save", date: "2026-11-26" }, "POST"));
		assert.equal((await written.json() as { synced: boolean }).synced, false);
		const second = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal((await second.json() as { synced: boolean }).synced, false,
			"the gate suppresses a pull, so the failed push still decides the label");
	});

	it("clears a failed pull after a successful push", async () => {
		process.env.HUB_URL = "https://hub.test";
		process.env.HUB_TOKEN = "token-1";
		globalThis.fetch = (async (input) => {
			const url = String(input);
			if (url.includes("/sync")) return new Response("down", { status: 503 });
			if (url.endsWith("/ops")) return Response.json({ applied: 1, cursor: 2 });
			throw new Error(`Unexpected hub URL ${url}`);
		}) as typeof fetch;
		const first = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal((await first.json() as { synced: boolean }).synced, false);
		const written = await POST(jsonRequest({ title: "Now saved", date: "2026-11-26" }, "POST"));
		assert.equal((await written.json() as { synced: boolean }).synced, true);
		const second = await GET(new Request("http://test/api/today?date=2026-11-26"));
		assert.equal((await second.json() as { synced: boolean }).synced, true,
			"the successful push replaces the earlier failed pull");
	});
});
