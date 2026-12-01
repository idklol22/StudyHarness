/**
 * Today data service: file IO, hub refresh/push and response composition.
 * All date, cache, view and metric rules live in the pure src/core/today modules.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PATHS, TODAY_HUB_CACHE_FILE, TODAY_TASKS_FILE } from "../../config.ts";
import {
	cacheRows,
	mergePull,
	mergeTaskIntoCache,
	mergeTaskIntoStore,
	parseTodayCache,
	parseTodayLocalStore,
	storeRows,
} from "../core/today/cache.ts";
import { isValidDateISO, yearMonthOf } from "../core/today/date.ts";
import type { ChatsBySubject } from "../core/today/metrics.ts";
import { buildWidgets } from "../core/today/metrics.ts";
import type { CategoryRow, HubPullResult, TaskRow, TodayResponse, TodayWriteResponse } from "../core/today/model.ts";
import { buildMonthMarks, comingUp, groupTasks, taskView } from "../core/today/view.ts";
import type { StudyLink } from "../core/study/links.ts";
import type { Library } from "../core/study/model.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { HubClient } from "./cloud-agent/client.ts";
import { loadCloudAgentConfig, type CloudAgentConfig } from "./cloud-agent/config.ts";
import type { HubOp, OpsResult } from "./cloud-agent/types.ts";
import { readCards } from "./study-cards.ts";
import { chatsInScope } from "./study-digest.ts";
import { study } from "./study-runtime.ts";

/** A GET refreshes at most once per 30 seconds, in-process only (never on disk). */
const PULL_INTERVAL_MS = 30_000;
let lastPullAt = 0;
let lastSynced = false;

/** Test seam: forget the gate and the sync status without touching either JSON file. */
export function resetTodayPullGate(): void {
	lastPullAt = 0;
	lastSynced = false;
}

export class TodayInputError extends Error {}
export class TodayNotFoundError extends Error {}

export interface TodayHub {
	pull(since?: number): Promise<HubPullResult>;
	pushOps(ops: readonly HubOp[]): Promise<OpsResult>;
}

export interface TodayDeps {
	config?: () => CloudAgentConfig | null;
	hub?: (config: CloudAgentConfig) => TodayHub;
	now?: () => Date;
	cacheFile?: string;
	tasksFile?: string;
	memoryRoot?: string;
	library?: () => Library;
	cards?: (subjectId: string) => readonly import("../core/study/cards.ts").Card[];
	chats?: (subjectId: string) => ChatsBySubject[string];
	/** 02-T163 seam: the cross-subject links used by the board inside `readiness`. */
	links?: () => StudyLink[];
}

type Resolved = {
	config: () => CloudAgentConfig | null;
	hub: (config: CloudAgentConfig) => TodayHub;
	now: () => Date;
	cacheFile: string;
	tasksFile: string;
	memoryRoot: string;
	library: () => Library;
	cards: (subjectId: string) => readonly import("../core/study/cards.ts").Card[];
	chats: (subjectId: string) => ChatsBySubject[string];
	links: () => StudyLink[];
};

function resolve(deps: TodayDeps): Resolved {
	return {
		config: deps.config ?? (() => loadCloudAgentConfig()),
		hub: deps.hub ?? ((config) => new HubClient(config)),
		now: deps.now ?? (() => new Date()),
		cacheFile: deps.cacheFile ?? TODAY_HUB_CACHE_FILE,
		tasksFile: deps.tasksFile ?? TODAY_TASKS_FILE,
		memoryRoot: deps.memoryRoot ?? path.join(/* turbopackIgnore: true */ PATHS.study, "memory"),
		library: deps.library ?? (() => study.library()),
		cards: deps.cards ?? ((subjectId) => readCards({ subjectId }).cards),
		chats: deps.chats ?? ((subjectId) => chatsInScope({ subjectId })),
		links: deps.links ?? (() => study.links().links),
	};
}

function readText(file: string): string | null {
	try { return fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`);
}

const objectOf = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Live categories always come from the cache; the local mirror holds tasks only. */
function categoriesOf(cacheFile: string): CategoryRow[] {
	return cacheRows(parseTodayCache(readText(cacheFile)), "category");
}

function studyPayload(resolved: Resolved, now: Date) {
	const library = resolved.library();
	const cards: Record<string, readonly import("../core/study/cards.ts").Card[]> = {};
	const chats: Record<string, ChatsBySubject[string]> = {};
	const memories: Record<string, { readonly read: readonly number[] }> = {};
	const mtimes: Record<string, number> = {};
	for (const subject of library.subjects) {
		try { cards[subject.id] = resolved.cards(subject.id); } catch { cards[subject.id] = []; }
		try { chats[subject.id] = resolved.chats(subject.id); } catch { chats[subject.id] = []; }
	}
	for (const material of library.materials) {
		const file = path.join(resolved.memoryRoot, `${material.sha256}.json`);
		try {
			const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { read?: unknown };
			const read = Array.isArray(raw?.read) ? raw.read.filter((n): n is number => Number.isFinite(n)) : [];
			memories[material.sha256] = { read };
			mtimes[material.sha256] = fs.statSync(file).mtimeMs;
		} catch { /* no page memory yet: no read pages, no mtime */ }
	}
	return { library, cards, chats, deadlines: library.deadlines ?? [], memories, mtimes, now, links: resolved.links() };
}

/** POST /ops — a hub push failure never becomes an HTTP error, but it is sync state. */
async function pushTask(row: TaskRow, resolved: Resolved): Promise<boolean> {
	const config = resolved.config();
	if (!config) {
		lastSynced = false;
		return false;
	}
	try {
		await resolved.hub(config).pushOps([{ table: "task", row } as HubOp]);
		lastSynced = true;
		return true;
	} catch {
		lastSynced = false;
		return false;
	}
}

export async function getToday(date: string, deps: TodayDeps = {}): Promise<TodayResponse> {
	const resolved = resolve(deps);
	const now = resolved.now();
	let cache = parseTodayCache(readText(resolved.cacheFile));
	const local = parseTodayLocalStore(readText(resolved.tasksFile));
	const config = resolved.config();

	let rows: TaskRow[];
	if (!config) {
		rows = storeRows(local);
		lastSynced = false;
	} else {
		const at = now.getTime();
		if (at - lastPullAt >= PULL_INTERVAL_MS) {
			lastPullAt = at; // gate attempts too: a failing hub is not polled on every GET
			try {
				const pull = await resolved.hub(config).pull(cache.cursor);
				cache = mergePull(cache, pull);
				// Mirror hub task rows — tombstones included — so a later offline
				// read cannot resurrect a deleted or completed Planner task.
				let mirror = local;
				for (const change of pull.changes) {
					if (change.table === "task") mirror = mergeTaskIntoStore(mirror, change.row as TaskRow);
				}
				writeJson(resolved.cacheFile, cache);
				writeJson(resolved.tasksFile, mirror);
				lastSynced = true;
			} catch {
				lastSynced = false;
			}
		}
		// Any failed hub call (pull here, or a push remembered from a write)
		// makes tasks.json the response source; the cache is only used when synced.
		rows = lastSynced ? cacheRows(cache, "task") : storeRows(local);
	}

	const categories = cacheRows(cache, "category");
	const { year, month } = yearMonthOf(date);
	const studyData = studyPayload(resolved, now);
	return {
		date,
		synced: !!config && lastSynced,
		groups: groupTasks(rows.filter((row) => row.date === date), categories, studyData.library),
		month: buildMonthMarks(rows, studyData.deadlines, year, month),
		comingUp: comingUp(rows, studyData.deadlines, now),
		widgets: buildWidgets(studyData),
	};
}

/**
 * Local-only snapshot for the server render of `/` (owner rule: first paint
 * must never wait on a hub round-trip or an AI call). Reads exactly the same
 * device files `getToday` uses, but NEVER calls `resolved.hub`, NEVER writes
 * and NEVER touches the in-process pull gate. The client effect owns the
 * quiet background refresh through GET /api/today.
 */
export function getTodaySnapshot(date: string, deps: TodayDeps = {}): TodayResponse {
	const resolved = resolve(deps);
	const now = resolved.now();
	const cache = parseTodayCache(readText(resolved.cacheFile));
	const local = parseTodayLocalStore(readText(resolved.tasksFile));
	const rows = storeRows(local);
	const categories = cacheRows(cache, "category");
	const { year, month } = yearMonthOf(date);
	const studyData = studyPayload(resolved, now);
	return {
		date,
		synced: false,
		groups: groupTasks(rows.filter((row) => row.date === date), categories, studyData.library),
		month: buildMonthMarks(rows, studyData.deadlines, year, month),
		comingUp: comingUp(rows, studyData.deadlines, now),
		widgets: buildWidgets(studyData),
	};
}

function loadAll(resolved: Resolved): { cache: ReturnType<typeof parseTodayCache>; local: ReturnType<typeof parseTodayLocalStore> } {
	return {
		cache: parseTodayCache(readText(resolved.cacheFile)),
		local: parseTodayLocalStore(readText(resolved.tasksFile)),
	};
}

/** POST /api/today/tasks — a full Planner wire row, persisted locally before the push. */
export async function createTodayTask(input: unknown, deps: TodayDeps = {}): Promise<TodayWriteResponse> {
	const resolved = resolve(deps);
	const body = objectOf(input);
	if (!body) throw new TodayInputError("Send a JSON object.");
	if (typeof body.title !== "string" || !body.title.trim()) throw new TodayInputError("Give the task a title.");
	if (!isValidDateISO(body.date)) throw new TodayInputError("Date must be YYYY-MM-DD.");
	const rawCategory = body.categoryId;
	if (rawCategory !== undefined && rawCategory !== null && typeof rawCategory !== "string") {
		throw new TodayInputError("categoryId must be text or null.");
	}
	const categoryId = typeof rawCategory === "string" ? rawCategory : null;

	const { cache, local } = loadAll(resolved);
	const categories = cacheRows(cache, "category");
	if (categoryId !== null && !categories.some((category) => category.id === categoryId)) {
		throw new TodayInputError("Unknown category.");
	}
	const allTasks = [...cacheRows(cache, "task"), ...storeRows(local)];
	const known = new Set<string>();
	let order = -1;
	for (const task of allTasks) {
		if (known.has(task.id)) continue;
		known.add(task.id);
		if (Number.isFinite(task.order) && task.order > order) order = task.order;
	}
	const at = resolved.now().toISOString();
	const row: TaskRow = {
		id: `task_${randomUUID().slice(0, 8)}`,
		title: body.title.trim(),
		date: body.date,
		categoryId,
		parentId: null,
		seriesId: null,
		order: order + 1,
		done: false,
		completedAt: null,
		time: null,
		durationMin: null,
		rrule: null,
		deadline: false,
		kind: "general",
		note: null,
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
	};
	writeJson(resolved.cacheFile, mergeTaskIntoCache(cache, row));
	writeJson(resolved.tasksFile, mergeTaskIntoStore(local, row));
	const synced = await pushTask(row, resolved);
	return { task: taskView(row, categories, resolved.library()), synced };
}

/** PATCH /api/today/tasks/:id — only done, title and date may change. */
export async function patchTodayTask(id: string, input: unknown, deps: TodayDeps = {}): Promise<TodayWriteResponse> {
	const resolved = resolve(deps);
	const body = objectOf(input);
	if (!body) throw new TodayInputError("Send a JSON object.");
	const keys = ["done", "title", "date"].filter((key) => key in body);
	if (!keys.length) throw new TodayInputError("Nothing to change.");
	if ("done" in body && typeof body.done !== "boolean") throw new TodayInputError("done must be true or false.");
	if ("title" in body && (typeof body.title !== "string" || !body.title.trim())) throw new TodayInputError("Give the task a title.");
	if ("date" in body && !isValidDateISO(body.date)) throw new TodayInputError("Date must be YYYY-MM-DD.");

	const { cache, local } = loadAll(resolved);
	const found = (cache.rows.task?.[id] as TaskRow | undefined) ?? local.rows[id];
	if (!found || found.deletedAt) throw new TodayNotFoundError("Task not found.");

	const at = resolved.now().toISOString();
	const next: TaskRow = { ...found };
	if ("title" in body) next.title = (body.title as string).trim();
	if ("date" in body) next.date = body.date as string;
	if ("done" in body) {
		const done = body.done as boolean;
		if (done !== next.done) next.completedAt = done ? at : null;
		next.done = done;
	}
	next.updatedAt = at;
	writeJson(resolved.cacheFile, mergeTaskIntoCache(cache, next));
	writeJson(resolved.tasksFile, mergeTaskIntoStore(local, next));
	const synced = await pushTask(next, resolved);
	return { task: taskView(next, cacheRows(cache, "category"), resolved.library()), synced };
}
