/**
 * Subject-delete → Planner task cleanup (T100). When a Study subject is
 * deleted, the linked Planner category is unlinked and every task in it (plus
 * subtasks, including those whose category was cleared) is soft-deleted.
 *
 * The planner is reached only through the hub. The pure planner needs just
 * raw task/category rows and a clock; the IO layer needs an injectable hub,
 * file path and config. A queued id survives a down hub and is retried on the
 * next cloud-agent pass. Nothing here touches Study's library or chats.
 */
import fs from "node:fs";
import path from "node:path";
import { PLANNER_PENDING_DELETES_FILE } from "../../../config.ts";
import { emptyTodayCache, mergeChange } from "../../core/today/cache.ts";
import type { CategoryRow, HubPullChange, TaskRow } from "../../core/today/model.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { HubClient } from "./client.ts";
import { loadCloudAgentConfig, type CloudAgentConfig } from "./config.ts";
import type { HubOp, HubRow, HubTable, HubPullResult } from "./types.ts";

/** The on-disk pending record: versioned ids, nothing else. */
export interface PendingSubjectDeletes {
	version: 1;
	ids: string[];
}

export function emptyPendingSubjectDeletes(): PendingSubjectDeletes {
	return { version: 1, ids: [] };
}

const objectOf = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Tolerant read: a missing/corrupt record is simply an empty queue. */
export function readPendingSubjectDeletes(file: string = PLANNER_PENDING_DELETES_FILE): PendingSubjectDeletes {
	let raw: string;
	try { raw = fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyPendingSubjectDeletes();
		throw error;
	}
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return emptyPendingSubjectDeletes(); }
	const record = objectOf(parsed);
	if (!record || record.version !== 1 || !Array.isArray(record.ids)) return emptyPendingSubjectDeletes();
	return {
		version: 1,
		ids: [...new Set(record.ids.filter((id): id is string => typeof id === "string" && id.length > 0))],
	};
}

/** Atomic write of the whole queue; the caller owns any read-modify-write. */
export function writePendingSubjectDeletes(state: PendingSubjectDeletes, file: string = PLANNER_PENDING_DELETES_FILE): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(state, null, "\t")}\n`);
}

/** Append one id, idempotently. A duplicate pending id never produces more work. */
export function queueSubjectDelete(subjectId: string, file: string = PLANNER_PENDING_DELETES_FILE): void {
	if (typeof subjectId !== "string" || !subjectId) return;
	const state = readPendingSubjectDeletes(file);
	if (state.ids.includes(subjectId)) return;
	writePendingSubjectDeletes({ version: 1, ids: [...state.ids, subjectId] }, file);
}

/** The slice of the hub this cleanup needs. */
export interface SubjectDeleteHub {
	pull(since?: number): Promise<HubPullResult>;
	pushOps(ops: readonly HubOp[]): Promise<unknown>;
}

export interface SubjectDeleteDeps {
	hub?: SubjectDeleteHub;
	config?: () => CloudAgentConfig | null;
	now?: () => Date;
	pendingFile?: string;
}

type Resolved = {
	hub: SubjectDeleteHub | ((config: CloudAgentConfig) => SubjectDeleteHub);
	config: () => CloudAgentConfig | null;
	now: () => Date;
	pendingFile: string;
};

function resolve(deps: SubjectDeleteDeps): Resolved {
	return {
		config: deps.config ?? (() => loadCloudAgentConfig()),
		hub: deps.hub ?? ((config) => new HubClient(config)),
		now: deps.now ?? (() => new Date()),
		pendingFile: deps.pendingFile ?? PLANNER_PENDING_DELETES_FILE,
	};
}

/** ISO text for a write that must win a same-millisecond race. */
function stampAfter(now: string, old: string | undefined): string {
	const at = Date.parse(now);
	const oldAt = typeof old === "string" ? Date.parse(old) : Number.NaN;
	return Number.isFinite(oldAt) && oldAt >= at ? new Date(oldAt + 1).toISOString() : now;
}

export interface SubjectDeleteRows {
	tasks: readonly TaskRow[];
	categories: readonly CategoryRow[];
}

/**
 * Pure planner from raw hub rows to `{ops:[{table,row}]}`. Rows are full
 * camelCase TaskRow/CategoryRow shapes with only deletedAt/updatedAt changed;
 * never a partial row, never a mirror/message row, never another subject's
 * task. The input rows and their fields are never mutated.
 */
export function planSubjectDeleteOps(subjectId: string, rows: SubjectDeleteRows, now: Date = new Date()): HubOp[] {
	const at = now.toISOString();
	const categories = rows.categories.filter((row) => row.linkedSubjectId === subjectId);
	const categoryIds = new Set(categories.map((row) => row.id));
	const ids = new Set<string>();
	const ops: HubOp[] = [];
	const push = (table: HubTable, row: HubRow) => {
		const key = `${table}:${row.id}`;
		if (ids.has(key)) return;
		ids.add(key);
		ops.push({ table, row });
	};

	// Direct tasks in a linked category, plus every descendant through the
	// parentId chain — including subtasks whose own categoryId is already null.
	const tasksById = new Map(rows.tasks.map((row) => [row.id, row]));
	const children = new Map<string, TaskRow[]>();
	for (const task of rows.tasks) {
		if (!task.parentId) continue;
		const siblings = children.get(task.parentId) ?? [];
		siblings.push(task);
		children.set(task.parentId, siblings);
	}
	const doomed = new Set<string>();
	const visit = (id: string) => {
		if (doomed.has(id)) return;
		doomed.add(id);
		for (const child of children.get(id) ?? []) visit(child.id);
	};
	for (const task of rows.tasks) if (task.categoryId && categoryIds.has(task.categoryId)) visit(task.id);

	for (const id of doomed) {
		const row = tasksById.get(id);
		if (!row || row.deletedAt) continue;
		const next: TaskRow = { ...row, deletedAt: at, updatedAt: stampAfter(at, row.updatedAt) };
		push("task", next as unknown as HubRow);
	}
	for (const row of categories) {
		const next: CategoryRow = { ...row, linkedSubjectId: null, updatedAt: stampAfter(at, row.updatedAt) };
		push("category", next as unknown as HubRow);
	}
	return ops;
}

export interface SubjectDeleteResult {
	configured: boolean;
	/** Ids still waiting for a hub that could not be reached (or a partial pull). */
	pending: number;
	flushed: number;
	ops: number;
}

/**
 * Flush every pending id. All sync pages are gathered first; a pull that stops
 * advancing leaves the ids pending — deleting from a partial row set is never
 * safe. Any hub failure leaves them pending
 * and is swallowed: a subject-delete retry must never fail the whole pass.
 */
export async function flushPendingSubjectDeletes(deps: SubjectDeleteDeps = {}): Promise<SubjectDeleteResult> {
	const resolved = resolve(deps);
	const state = readPendingSubjectDeletes(resolved.pendingFile);
	if (!state.ids.length) return { configured: false, pending: 0, flushed: 0, ops: 0 };
	const config = resolved.config();
	if (!config) return { configured: false, pending: state.ids.length, flushed: 0, ops: 0 };
	let hub: SubjectDeleteHub;
	try {
		hub = typeof resolved.hub === "function" ? resolved.hub(config) : resolved.hub;
		let cache = emptyTodayCache();
		// The hub's change log only grows, so one capped pull is not enough: keep
		// reading from the returned cursor until the whole log has been seen.
		let cursor = 0;
		for (;;) {
			const pull = await hub.pull(cursor);
			for (const change of pull?.changes ?? []) cache = mergeChange(cache, change as HubPullChange);
			if (!pull?.more) break;
			if (!(pull.cursor > cursor)) throw new Error("Hub sync stalled; refusing a partial delete.");
			cursor = pull.cursor;
		}
		const tasks = Object.values(cache.rows.task ?? {}) as TaskRow[];
		const categories = Object.values(cache.rows.category ?? {}) as CategoryRow[];
		const rows: SubjectDeleteRows = { tasks, categories };
		const ops: HubOp[] = [];
		const flushed: string[] = [];
		for (const id of state.ids) {
			const planned = planSubjectDeleteOps(id, rows, resolved.now());
			if (planned.length) ops.push(...planned);
			// An already-unlinked category (or a missing subject) is finished too.
			flushed.push(id);
		}
		if (ops.length) await hub.pushOps(ops);
		// Re-read: another delete may have been queued while the hub was busy.
		const done = new Set(flushed);
		const remaining = readPendingSubjectDeletes(resolved.pendingFile).ids.filter((id) => !done.has(id));
		writePendingSubjectDeletes({ version: 1, ids: remaining }, resolved.pendingFile);
		return { configured: true, pending: remaining.length, flushed: flushed.length, ops: ops.length };
	} catch {
		// Keep the ids exactly as they were: the next pass retries them.
		return { configured: true, pending: state.ids.length, flushed: 0, ops: 0 };
	}
}
