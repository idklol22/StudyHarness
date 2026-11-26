"use client";

/**
 * T65 — the middle Today slot: a calm, category-grouped task list with an
 * add row. Data comes from GET /api/today; every write is made here and the
 * server's view is handed back through onAdded/onPatched for TodayScreen to
 * merge and quietly refetch. Optimistic rows are local so a rollback cannot
 * erase a task added while a request was in flight.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
	applyTaskPatch,
	countDone,
	countTasks,
	formatLongDate,
	insertTaskView,
	mergeRetainedTasks,
	removeTaskView,
	replaceTaskView,
	taskHeading,
} from "@/src/core";
import type { RetainedTask } from "@/src/core";
import type { TodayGroup, TodayTaskView, TodayWriteResponse } from "./types";
import styles from "./today.module.css";

const ERROR_MS = 4000;

type Pending =
	| { kind: "add"; tempId: string; task: TodayTaskView }
	| { kind: "tick"; id: string; done: boolean };

export function TasksCard({
	date,
	today,
	groups,
	synced,
	onAdded,
	onPatched,
}: {
	date: string;
	today: string;
	groups: TodayGroup[];
	synced: boolean;
	total: number;
	done: number;
	onAdded: (task: TodayTaskView) => void;
	onPatched: (task: TodayTaskView) => void;
}) {
	const [rows, setRows] = useState<TodayGroup[]>(groups);
	const [draft, setDraft] = useState("");
	const [showError, setShowError] = useState(false);
	const pending = useRef<Pending[]>([]);
	const sequence = useRef(0);
	const errorTimer = useRef<number | null>(null);
	/** GET /api/today omits done rows, so locally touched views are kept by id
	 *  and folded back into every fresh response before rebasing. */
	const retained = useRef<Map<string, RetainedTask>>(new Map());
	const lastDate = useRef(date);

	/** Re-apply writes still in flight to fresh server data (e.g. after a
	 *  sibling write's refetch) so an optimistic row is never dropped early. */
	const rebase = useCallback((fresh: TodayGroup[]): TodayGroup[] => {
		let next = fresh;
		for (const operation of pending.current) {
			next = operation.kind === "add"
				? insertTaskView(next, operation.task)
				: applyTaskPatch(next, operation.id, { done: operation.done });
		}
		return next;
	}, []);

	/** Remember a touched task's last local view with the group it came from. */
	const retain = useCallback((task: TodayTaskView, categoryId: string | null): void => {
		retained.current.set(task.id, { task, categoryId });
	}, []);

	useEffect(() => {
		if (lastDate.current !== date) {
			lastDate.current = date;
			retained.current.clear();
		}
		setRows(rebase(mergeRetainedTasks(groups, [...retained.current.values()])));
	}, [date, groups, rebase]);
	useEffect(() => () => {
		if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
	}, []);

	const finish = (operation: Pending): void => {
		pending.current = pending.current.filter((item) => item !== operation);
	};

	const flashError = useCallback(() => {
		setShowError(true);
		if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
		errorTimer.current = window.setTimeout(() => {
			setShowError(false);
			errorTimer.current = null;
		}, ERROR_MS);
	}, []);

	const add = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.shiftKey) return;
		const title = draft.trim();
		if (!title) return;

		sequence.current += 1;
		const tempId = `temp_${sequence.current}_${Date.now()}`;
		const task: TodayTaskView = { id: tempId, title, done: false, time: null, meta: "" };
		const operation: Pending = { kind: "add", tempId, task };
		pending.current = [...pending.current, operation];
		setRows((previous) => insertTaskView(previous, task));

		void (async () => {
			try {
				const response = await fetch("/api/today/tasks", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title, date, categoryId: null }),
				});
				if (!response.ok) throw new Error(`Add failed (${response.status}).`);
				const result = (await response.json()) as TodayWriteResponse;
				finish(operation);
				retain(result.task, null);
				setRows((previous) => replaceTaskView(previous, tempId, result.task));
				setDraft("");
				onAdded(result.task);
			} catch {
				finish(operation);
				setRows((previous) => removeTaskView(previous, tempId));
				flashError();
			}
		})();
	};

	const toggle = (task: TodayTaskView, categoryId: string | null) => {
		const done = !task.done;
		const operation: Pending = { kind: "tick", id: task.id, done };
		pending.current = [...pending.current, operation];
		retain({ ...task, done }, categoryId);
		setRows((previous) => applyTaskPatch(previous, task.id, { done }));

		void (async () => {
			try {
				const response = await fetch(`/api/today/tasks/${encodeURIComponent(task.id)}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ done }),
				});
				if (!response.ok) throw new Error(`Tick failed (${response.status}).`);
				const result = (await response.json()) as TodayWriteResponse;
				finish(operation);
				retain(result.task, categoryId);
				// A synced:false write still succeeded locally: the retained view
				// survives the quiet refetch even though the API drops done rows.
				onPatched(result.task);
			} catch {
				finish(operation);
				// Restore by id, never by index, so a concurrent add survives.
				retain({ ...task, done: task.done }, categoryId);
				setRows((previous) => applyTaskPatch(previous, task.id, { done: task.done }));
				flashError();
			}
		})();
	};

	/** The header and the list read the same rows, so an optimistic write or a
	 *  retained done view can never make the count lag behind the screen. */
	const total = countTasks(rows);
	const done = countDone(rows);
	const visible = rows.filter((group) => group.tasks.length > 0);
	const lastRowId = visible.flatMap((group) => group.tasks).at(-1)?.id;

	return (
		<div
			data-testid="today-tasks-card"
			className={`${styles.tasksCard} flex-1 min-w-0 border border-border rounded-lg bg-card px-6 pt-5 pb-2 flex flex-col min-h-0 overflow-hidden`}
		>
			<div className="flex shrink-0 items-start justify-between gap-3">
				<div className="min-w-0">
					<div
						data-testid="tasks-kicker"
						className="text-[11px] uppercase tracking-[.08em] text-muted-foreground"
					>
						{taskHeading(date, today)}
					</div>
					<h2
						data-testid="tasks-date"
						className="mt-1 text-[28px] font-semibold tracking-tight"
					>
						{formatLongDate(date)}
					</h2>
				</div>
				<div className="flex shrink-0 items-center gap-2 pt-1">
					{synced === false && (
						<span data-testid="tasks-offline" className="text-[11px] text-muted-foreground">
							Offline
						</span>
					)}
					<span data-testid="tasks-count" className="text-[13px] text-muted-foreground">
						{done} of {total}
					</span>
				</div>
			</div>

			<div className="mt-4 flex h-[46px] shrink-0 items-center gap-3 border-b border-border">
				<span aria-hidden="true" className="text-[20px] text-muted-foreground">
					+
				</span>
				<input
					data-testid="tasks-add-input"
					aria-label="Add a task"
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={add}
					placeholder="Add a task"
					className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				/>
				<kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 font-ui text-[11px] text-muted-foreground">
					Enter
				</kbd>
			</div>

			{showError && (
				<p data-testid="tasks-write-error" className="pt-2 text-[13px] text-muted-foreground">
					Could not save task.
				</p>
			)}

			<div className={`${styles.taskList} min-h-0 flex-1`}>
				{total === 0 ? (
					<p data-testid="tasks-empty" className="py-6 text-[15px] text-muted-foreground">
						Nothing planned.
					</p>
				) : (
					visible.map((group) => (
						<section
							key={group.categoryId ?? "uncategorized"}
							data-testid="today-task-group"
							data-category={group.categoryId ?? ""}
							className="shrink-0"
						>
							<div className="mt-1.5 flex h-[30px] items-center gap-2">
								<span
									aria-hidden="true"
									className="h-2 w-2 shrink-0"
									style={{ background: group.color || "var(--color-faint)" }}
								/>
								<span className="text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground">
									{group.name}
								</span>
							</div>
							{group.tasks.map((task) => (
								<div
									key={task.id}
									data-testid="today-task-row"
									data-task-id={task.id}
									tabIndex={0}
									onKeyDown={(event) => {
										if (event.key === " " && event.target === event.currentTarget) {
											event.preventDefault();
											toggle(task, group.categoryId);
										}
									}}
									className={`flex h-[44px] items-center gap-3 border-b border-border ${task.id === lastRowId ? "last:border-b-0" : ""} hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}
								>
									<button
										type="button"
										role="checkbox"
										aria-checked={task.done}
										aria-label={`Toggle ${task.title}`}
										onClick={() => toggle(task, group.categoryId)}
										className={`flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-border-strong text-[12px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${task.done ? "border-foreground bg-foreground text-background" : ""}`}
									>
										{task.done ? "✓" : null}
									</button>
									<span
										className={`min-w-0 flex-1 truncate text-[15px] ${task.done ? "line-through text-muted-foreground" : ""}`}
									>
										{task.title}
									</span>
									<span className="shrink-0 whitespace-nowrap text-[13px] text-muted-foreground">
										{task.meta}
									</span>
								</div>
							))}
						</section>
					))
				)}
			</div>
		</div>
	);
}
