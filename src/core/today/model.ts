/**
 * Today data shapes (T62). The Planner wire rows are mirrored EXACTLY as the hub
 * sends them: camelCase, local `YYYY-MM-DD` dates, ISO timestamps. Nothing here
 * touches IO; every reader/writer is in src/server/today.ts.
 */
import type { MessageRow } from "../phone/messages.ts";

export type CategoryRow = {
	id: string;
	name: string;
	color: string;
	icon: string | null;
	order: number;
	linkedSubjectId: string | null;
	archived: boolean;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
};

export type TaskKind = "general" | "class" | "study" | "revisit" | "practice" | "research" | "meeting";

export type TaskRow = {
	id: string;
	title: string;
	date: string;
	categoryId: string | null;
	parentId: string | null;
	seriesId: string | null;
	order: number;
	done: boolean;
	completedAt: string | null;
	time: string | null;
	durationMin: number | null;
	rrule: string | null;
	deadline: boolean;
	kind: TaskKind;
	note: Record<string, unknown> | null;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
};

/** One change from GET /sync. Phone messages ride the same feed (T98). */
export type HubPullChange =
	| { table: "task" | "category"; row: TaskRow | CategoryRow }
	| { table: "message"; row: MessageRow };

/** One page (or the whole aggregated run) of GET /sync. */
export type HubPullResult = { changes: HubPullChange[]; cursor: number; more: boolean };

/** The on-disk hub cache: rows[table][row.id], newest `updatedAt` wins, tombstones kept. */
export type TodayCache = {
	version: 1;
	cursor: number;
	rows: Record<string, Record<string, TaskRow | CategoryRow>>;
};

/** The offline mirror: local task rows only (categories live in the hub cache). */
export type TodayLocalStore = { version: 1; rows: Record<string, TaskRow> };

// ── API response shapes ─────────────────────────────────────────────────────
// Kept next to the wire shapes so the UI can re-export them from one place.

export type TodayMarkKind = "task" | "deadline" | "exam";

export type TodayTaskView = {
	id: string;
	title: string;
	done: boolean;
	time: string | null;
	meta: string;
};

export type TodayGroup = {
	categoryId: string | null;
	name: string;
	color: string;
	tasks: TodayTaskView[];
};

export type TodayMonth = {
	year: number;
	month: number;
	marks: Record<string, TodayMarkKind[]>;
	counts: Record<string, number>; // local YYYY-MM-DD keys, shown month only
};

export type TodayComingUp = { date: string; title: string; kind: TodayMarkKind };

export type TodayExam = { title: string; date: string; days: number };

export type TodayContinue = {
	fileId: string;
	name: string;
	page: number;
	pages: number;
	/** Additive: T66 links the Continue tile to /subjects/<subjectId>/read/<fileId>. */
	subjectId: string;
};

export type TodayWidgets = {
	readiness: number | null;
	cardsDue: number | null;
	nextExam: TodayExam | null;
	continue: TodayContinue | null;
	leastRead: { subject: string; read: number; total: number } | null;
	reviewHref?: string;
};

export type TodayResponse = {
	date: string;
	synced: boolean;
	groups: TodayGroup[];
	month: TodayMonth;
	comingUp: TodayComingUp[];
	widgets: TodayWidgets;
};

export type TodayWriteResponse = { task: TodayTaskView; synced: boolean };
