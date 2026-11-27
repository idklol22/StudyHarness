/**
 * Subject delete → linked Planner task cleanup (T100). The pure planner works
 * on raw hub rows; the pending queue retries through an injected fake hub.
 * No Next runtime and no network here.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { CategoryRow, HubPullResult, TaskRow } from "../src/core/today/model.ts";
import type { CloudAgentConfig } from "../src/server/cloud-agent/config.ts";
import {
	flushPendingSubjectDeletes,
	planSubjectDeleteOps,
	queueSubjectDelete,
	readPendingSubjectDeletes,
} from "../src/server/cloud-agent/subject-deletion.ts";
import type { HubOp } from "../src/server/cloud-agent/types.ts";

const NOW = new Date("2026-11-27T10:00:00.000Z");
const STAMP = NOW.toISOString();

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function tempFile(name = "pending-subject-deletes.json"): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "subject-delete-"));
	roots.push(root);
	return path.join(root, name);
}

function category(id: string, linkedSubjectId: string | null, over: Partial<CategoryRow> = {}): CategoryRow {
	return {
		id, name: id, color: "blue", icon: null, order: 0, linkedSubjectId,
		archived: false, createdAt: STAMP, updatedAt: STAMP, deletedAt: null, ...over,
	};
}

function task(id: string, over: Partial<TaskRow> = {}): TaskRow {
	return {
		id, title: id, date: "2026-11-27", categoryId: "cat_1", parentId: null,
		seriesId: null, order: 0, done: false, completedAt: null, time: null,
		durationMin: null, rrule: null, deadline: false, kind: "general", note: null,
		createdAt: STAMP, updatedAt: STAMP, deletedAt: null, ...over,
	};
}

const config: CloudAgentConfig = { hubUrl: "http://hub.test", hubToken: "token", device: "test", timeoutMs: 1000 };

class FakeHub {
	readonly pulls: number[] = [];
	readonly pushes: HubOp[][] = [];
	pullResult: HubPullResult = { changes: [], cursor: 0, more: false };
	failPull = 0;
	failPush = 0;

	async pull(since = 0) {
		this.pulls.push(since);
		if (this.failPull-- > 0) throw new Error("hub down");
		return this.pullResult;
	}
	async pushOps(ops: readonly HubOp[]) {
		if (this.failPush-- > 0) throw new Error("push failed");
		this.pushes.push([...ops]);
		return { applied: ops.length, cursor: ops.length };
	}
}

describe("planSubjectDeleteOps", () => {
	it("deletes direct tasks and transitive subtasks, including a null-category child", () => {
		const rows = {
			tasks: [
				task("task_1"),
				task("sub_1", { categoryId: null, parentId: "task_1" }),
				task("sub_2", { categoryId: "other_cat", parentId: "sub_1" }),
				task("other_task", { categoryId: "cat_2" }),
			],
			categories: [category("cat_1", "sub_1"), category("cat_2", "other_sub")],
		};
		const before = structuredClone(rows);
		const ops = planSubjectDeleteOps("sub_1", rows, NOW);

		assert.deepEqual(ops.map((entry) => [entry.table, entry.row.id]), [
			["task", "task_1"], ["task", "sub_1"], ["task", "sub_2"], ["category", "cat_1"],
		]);
		const bumped = "2026-11-27T10:00:00.001Z";
		for (const entry of ops.filter((op) => op.table === "task")) {
			assert.equal((entry.row as TaskRow).deletedAt, STAMP);
			// A same-millisecond old stamp must still be beaten by the write.
			assert.equal((entry.row as TaskRow).updatedAt, bumped);
		}
		const catOp = ops.find((entry) => entry.table === "category")!;
		assert.equal((catOp.row as CategoryRow).linkedSubjectId, null);
		assert.deepEqual(rows, before, "inputs are not mutated");
	});

	it("skips already-deleted tasks and never touches another subject's rows", () => {
		const rows = {
			tasks: [
				task("gone", { deletedAt: "2026-11-01T00:00:00.000Z" }),
				task("keep", { categoryId: "cat_2" }),
			],
			categories: [category("cat_1", "sub_1"), category("cat_2", "other_sub")],
		};
		const ops = planSubjectDeleteOps("sub_1", rows, NOW);
		assert.deepEqual(ops.map((entry) => entry.row.id), ["cat_1"]);
	});

	it("clears a live or archived linked category with a strictly newer stamp", () => {
		const old = "2026-11-27T10:00:00.000Z";
		const rows = {
			tasks: [],
			categories: [
				category("cat_live", "sub_1", { updatedAt: old }),
				category("cat_archived", "sub_1", { archived: true, updatedAt: old }),
			],
		};
		const ops = planSubjectDeleteOps("sub_1", rows, NOW);
		assert.deepEqual(ops.map((entry) => entry.row.id), ["cat_live", "cat_archived"]);
		for (const entry of ops) {
			assert.equal((entry.row as CategoryRow).linkedSubjectId, null);
			assert.equal((entry.row as CategoryRow).updatedAt, "2026-11-27T10:00:00.001Z");
		}
	});

	it("dedupes rows that appear more than once in the inputs", () => {
		const rows = {
			tasks: [task("task_1"), task("task_1")],
			categories: [category("cat_1", "sub_1"), category("cat_1", "sub_1")],
		};
		const ops = planSubjectDeleteOps("sub_1", rows, NOW);
		assert.deepEqual(ops.map((entry) => [entry.table, entry.row.id]), [
			["task", "task_1"], ["category", "cat_1"],
		]);
	});

	it("does nothing for an already-unlinked category or an unknown subject", () => {
		const rows = { tasks: [task("task_1")], categories: [category("cat_1", null)] };
		assert.deepEqual(planSubjectDeleteOps("sub_1", rows, NOW), []);
		assert.deepEqual(planSubjectDeleteOps("nobody", rows, NOW), []);
	});
});

describe("pending subject deletes", () => {
	it("reads a missing or corrupt file as an empty queue", () => {
		const file = tempFile();
		assert.deepEqual(readPendingSubjectDeletes(file), { version: 1, ids: [] });
		fs.writeFileSync(file, "{not json");
		assert.deepEqual(readPendingSubjectDeletes(file), { version: 1, ids: [] });
		fs.writeFileSync(file, JSON.stringify({ version: 2, ids: ["sub_1"] }));
		assert.deepEqual(readPendingSubjectDeletes(file), { version: 1, ids: [] });
	});

	it("queue is idempotent and dedupes existing ids", () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		queueSubjectDelete("sub_1", file);
		queueSubjectDelete("sub_2", file);
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_1", "sub_2"]);
	});

	it("retries after a failed pull or push and clears only after a successful push", async () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		const hub = new FakeHub();
		hub.pullResult = { changes: [{ table: "category", row: category("cat_1", "sub_1") }], cursor: 1, more: false };
		hub.failPull = 1;

		const first = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(first.pending, 1);
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_1"], "a failed pull keeps the id");

		hub.failPush = 1;
		const second = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(second.pending, 1);
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_1"], "a failed push keeps the id");

		const third = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.deepEqual(third, { configured: true, pending: 0, flushed: 1, ops: 1 });
		assert.deepEqual(readPendingSubjectDeletes(file), { version: 1, ids: [] });
		assert.deepEqual(hub.pushes[0]!.map((entry) => entry.row.id), ["cat_1"]);
		assert.deepEqual(hub.pulls, [0, 0, 0]);
	});

	it("reads every page of a long change log before deleting", async () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		const hub = new FakeHub();
		hub.pull = async (since = 0) => {
			hub.pulls.push(since);
			return since === 0
				? { changes: [{ table: "category", row: category("cat_1", "sub_1") }], cursor: 5000, more: true }
				: { changes: [{ table: "task", row: task("task_1") }], cursor: 5001, more: false };
		};

		const result = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(result.pending, 0);
		assert.deepEqual(hub.pulls, [0, 5000]);
		assert.deepEqual(hub.pushes[0]!.map((entry) => entry.row.id).sort(), ["cat_1", "task_1"]);
	});

	it("keeps an id queued while an earlier flush is still running", async () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		const hub = new FakeHub();
		hub.pull = async () => {
			queueSubjectDelete("sub_2", file);
			return { changes: [], cursor: 0, more: false };
		};

		const result = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(result.pending, 1);
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_2"]);
	});

	it("leaves the id pending when a pull is truncated or the hub is unconfigured", async () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		const hub = new FakeHub();
		hub.pullResult = { changes: [], cursor: 1, more: true };
		const partial = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(partial.pending, 1);
		assert.equal(hub.pushes.length, 0);
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_1"]);

		const offline = await flushPendingSubjectDeletes({ hub, config: () => null, pendingFile: file });
		assert.deepEqual(offline, { configured: false, pending: 1, flushed: 0, ops: 0 });
		assert.deepEqual(readPendingSubjectDeletes(file).ids, ["sub_1"]);
	});

	it("finishes duplicate ids and an id with no linked category without pushing ops", async () => {
		const file = tempFile();
		queueSubjectDelete("sub_1", file);
		queueSubjectDelete("sub_1", file);
		queueSubjectDelete("unknown", file);
		const hub = new FakeHub();
		const result = await flushPendingSubjectDeletes({ hub, config: () => config, pendingFile: file });
		assert.equal(result.flushed, 2);
		assert.equal(result.ops, 0);
		assert.equal(hub.pushes.length, 0);
		assert.deepEqual(readPendingSubjectDeletes(file), { version: 1, ids: [] });
	});
});
