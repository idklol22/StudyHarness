/**
 * Per-subject running notes (T19): two plain lists — OPEN QUESTIONS and TODOS —
 * kept as ordinary Markdown under `<data>/study/notes/<subjectId>/running.md`.
 * A silent, throttled helper merges the latest exchange into them after a
 * turn settles; it never blocks settlement and never makes an activity-dock
 * entry (same discipline as chat titles).
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { PiEngine } from "../agent/models.ts";
import { mergeRunningNotes } from "../agent/subagents/study-workers.ts";
import { placementScopeLabel, subjectOf, type Library } from "../core/study/model.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { chatLines } from "./study-digest.ts";
import { stores } from "./stores.ts";
import { waitForIdle } from "./jobs.ts";

const SUBJECT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const HOUR_MS = 3_600_000;
const LIST_CAP = 20;
const TRANSCRIPT_CHARS = 12_000;

export interface RunningNoteLists {
	openQuestions: string[];
	todos: string[];
}

function notesDir(subjectId: string): string {
	if (!SUBJECT_ID.test(subjectId)) throw new Error(`Invalid subject id: ${subjectId}`);
	return path.join(/* turbopackIgnore: true */ PATHS.study, "notes", subjectId);
}

export function runningNotesFile(subjectId: string): string {
	return path.join(notesDir(subjectId), "running.md");
}

export function runningStampFile(subjectId: string): string {
	return path.join(notesDir(subjectId), "running.stamp.json");
}

function missingFile(error: unknown): boolean {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** Missing file reads as the empty document. */
export function readRunningNotes(subjectId: string): string {
	try {
		return readFileSync(runningNotesFile(subjectId), "utf8");
	} catch (error) {
		if (missingFile(error)) return "";
		throw error;
	}
}

export function writeRunningNotes(subjectId: string, text: string): void {
	mkdirSync(notesDir(subjectId), { recursive: true });
	writeFileAtomicSync(runningNotesFile(subjectId), `${text}\n`);
}

export type RunningStamps = Record<string, string>;

export function readRunningStamps(subjectId: string): RunningStamps {
	try {
		const parsed: unknown = JSON.parse(readFileSync(runningStampFile(subjectId), "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as RunningStamps : {};
	} catch (error) {
		if (missingFile(error) || error instanceof SyntaxError) return {};
		throw error;
	}
}

/** Stamp only AFTER a successful merge + write — a helper failure leaves the
 *  old stamp, so the hour is not consumed by a failed pass. */
export function writeRunningStamp(subjectId: string, chatId: string, nowMs: number): void {
	const stamps = readRunningStamps(subjectId);
	stamps[chatId] = new Date(nowMs).toISOString();
	mkdirSync(notesDir(subjectId), { recursive: true });
	writeFileAtomicSync(runningStampFile(subjectId), `${JSON.stringify(stamps)}\n`);
}

/** Reads ONLY the two exact headings and their `- ` bullets; all other lines
 *  (unknown headings, prose, junk) are ignored. */
export function parseRunningNotes(text: string): RunningNoteLists {
	const out: RunningNoteLists = { openQuestions: [], todos: [] };
	let section: keyof RunningNoteLists | undefined;
	for (const line of String(text ?? "").split(/\r?\n/)) {
		if (line === "## Open questions") { section = "openQuestions"; continue; }
		if (line === "## Todos") { section = "todos"; continue; }
		if (line.startsWith("## ")) { section = undefined; continue; }
		if (!section) continue;
		const bullet = /^- (.*)$/.exec(line);
		if (!bullet) continue;
		const item = bullet[1]!.trim();
		if (item) out[section].push(item);
	}
	return out;
}

function normalizeBullet(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.replace(/^[-*+]\s+/, "").replace(/\s+/g, " ").trim();
}

/** The exact on-disk text (the writer appends the trailing newline). */
function renderNotes(openQuestions: readonly string[], todos: readonly string[]): string {
	return [
		"## Open questions", "",
		...openQuestions.map((q) => `- ${q}`),
		"",
		"## Todos", "",
		...todos.map((t) => `- ${t}`),
	].join("\n");
}

/** Normalize bullets, keep existing items that still appear in `incoming`
 *  (verbatim), append new incoming items once (case-insensitive), drop
 *  resolved items, and render the exact format. */
export function mergeRunningNotesText(existing: string, incoming: RunningNoteLists | string): string {
	const current = parseRunningNotes(existing);
	const next = typeof incoming === "string" ? parseRunningNotes(incoming) : incoming;
	const merge = (before: string[], after: readonly string[]): string[] => {
		const byKey = new Map(before.map((x) => [x.toLowerCase(), x]));
		const kept: string[] = [];
		const added: string[] = [];
		const seen = new Set<string>();
		for (const raw of after) {
			const item = normalizeBullet(raw);
			if (!item) continue;
			const key = item.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			const original = byKey.get(key);
			if (original !== undefined) kept.push(original);
			else added.push(item);
		}
		return [...kept, ...added].slice(0, LIST_CAP);
	};
	return renderNotes(merge(current.openQuestions, next.openQuestions ?? []), merge(current.todos, next.todos ?? []));
}

/** No stamp, an unparsable stamp, or an hour or more since it → due. */
export function runningNotesDue(stamp: string | undefined | null | Record<string, unknown>, nowMs: number, chatId?: string): boolean {
	const value = typeof stamp === "string" ? stamp : stamp && typeof stamp === "object" && chatId !== undefined ? stamp[chatId] : undefined;
	if (typeof value !== "string" || !value) return true;
	const at = Date.parse(value);
	if (!Number.isFinite(at)) return true;
	return nowMs - at >= HOUR_MS;
}

export interface RunningNotesDeps {
	engineFor: () => PiEngine | undefined;
	now: () => number;
	library: () => Library;
}

// Module-level single-flight per chat (titles use a similar discipline).
const inflight = new Map<string, Promise<void>>();

/** Fire-and-forget from onFinish. Never throws; failures are logged only. */
export function runningNotesAfterTurn(chatId: string, deps: RunningNotesDeps): void {
	if (inflight.has(chatId)) return;
	const task = runRunningNotes(chatId, deps)
		.catch((error) => { console.error(`[running-notes] ${chatId}:`, error); })
		.finally(() => { inflight.delete(chatId); });
	inflight.set(chatId, task);
}

async function runRunningNotes(chatId: string, deps: RunningNotesDeps): Promise<void> {
	await waitForIdle(chatId);
	const record = stores.chatStore.getChat(chatId);
	if (!record || record.kind === "practice" || !record.placement) return;
	const lines = chatLines(record);
	if (!lines.some((l) => l.startsWith("Learner: ")) || !lines.some((l) => l.startsWith("Tutor: "))) return;
	const library = deps.library();
	const subject = subjectOf(library, record.placement.subjectId);
	if (!subject) return;
	const subjectId = record.placement.subjectId;
	if (!runningNotesDue(readRunningStamps(subjectId)[chatId], deps.now())) return;
	const engine = deps.engineFor();
	if (!engine) return; // no free route — skip silently, never strong
	const place = placementScopeLabel(library, record.placement);
	const transcript = `${place ? `Place: ${place}\n` : ""}${lines.join("\n")}`.slice(-TRANSCRIPT_CHARS);
	const existing = readRunningNotes(subjectId);
	const current = parseRunningNotes(existing);
	const merged = await mergeRunningNotes(
		{ subject: subject.name, place, openQuestions: current.openQuestions, todos: current.todos, transcript },
		{ engine, chatId },
	);
	writeRunningNotes(subjectId, mergeRunningNotesText(existing, merged));
	writeRunningStamp(subjectId, chatId, deps.now());
}
