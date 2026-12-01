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
	visibleTaskGroups,
} from "@/src/core";
import type { RetainedTask } from "@/src/core";
import { applyOptimistic } from "@/lib/optimistic";
import type { TodayGroup, TodayTaskView, TodayWriteResponse } from "./types";
import styles from "./today.module.css";

const WRITE_TOAST = "Could not save task. Your change was reverted.";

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
	/** The second argument is the date the WRITE was issued on, captured at
	 *  write time so a slow response can never be folded into another date. */
	onAdded: (task: TodayTaskView, writeDate: string) => void;
	onPatched: (task: TodayTaskView, writeDate: string) => void;
}) {
	const [rows, setRows] = useState<TodayGroup[]>(groups);
	const [draft, setDraft] = useState("");
	const pending = useRef<Pending[]>([]);
	const sequence = useRef(0);
	/** Locally touched views are kept by id and folded back into every fresh
	 *  response before rebasing, so an optimistic write is never dropped. */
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
	const finish = (operation: Pending): void => {
		pending.current = pending.current.filter((item) => item !== operation);
	};

	const add = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.shiftKey || event.repeat) return;
		// A confirming Enter belongs to the IME, not to the add row.
		if (event.nativeEvent?.isComposing) return;
		const title = draft.trim();
		if (!title) return;
		// Capture the date of THIS write: a slow response must never be folded
		// into whichever date happens to be selected when it lands.
		const writeDate = date;

		sequence.current += 1;
		const tempId = `temp_${sequence.current}_${Date.now()}`;
		const task: TodayTaskView = { id: tempId, title, done: false, time: null, meta: "" };
		const operation: Pending = { kind: "add", tempId, task };
		pending.current = [...pending.current, operation];
		let saved: TodayWriteResponse | null = null;

		void applyOptimistic<TodayGroup[]>({
			current: rows,
			optimistic: (current) => insertTaskView(current, task),
			action: async () => {
				const response = await fetch("/api/today/tasks", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title, date, categoryId: null }),
				});
				if (!response.ok) throw new Error(`Add failed (${response.status}).`);
				saved = (await response.json()) as TodayWriteResponse;
				finish(operation);
				retain(saved.task, null);
				// A confirmed server row is authoritative (same rule as the tick
				// path): a later refetch must be able to drop it if another
				// device deleted it. Only an unsynced write stays retained.
				if (saved.synced !== false) retained.current.delete(saved.task.id);
				return rows; // reconciled in onCommit against the latest rows
			},
			onApply: (next) => setRows(next),
			onCommit: () => {
				// Replace by temp id against the LATEST rows so a sibling
				// write that landed while this one was in flight survives.
				setRows((previous) => saved ? replaceTaskView(previous, tempId, saved.task) : previous);
				setDraft("");
				if (saved) onAdded(saved.task, writeDate);
			},
			onRollback: () => {
				finish(operation);
				setRows((previous) => removeTaskView(previous, tempId));
			},
			toastMessage: WRITE_TOAST,
		});
	};

	const toggle = (task: TodayTaskView, categoryId: string | null) => {
		const done = !task.done;
		const writeDate = date;
		const operation: Pending = { kind: "tick", id: task.id, done };
		pending.current = [...pending.current, operation];
		retain({ ...task, done }, categoryId);
		let saved: TodayWriteResponse | null = null;

		void applyOptimistic<TodayGroup[]>({
			current: rows,
			optimistic: (current) => applyTaskPatch(current, task.id, { done }),
			action: async () => {
				const response = await fetch(`/api/today/tasks/${encodeURIComponent(task.id)}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ done }),
				});
				if (!response.ok) throw new Error(`Tick failed (${response.status}).`);
				saved = (await response.json()) as TodayWriteResponse;
				finish(operation);
				retain(saved.task, categoryId);
				// Once the hub has confirmed the write, its row is authoritative:
				// drop the retained view so a later refetch can reflect a change
				// made on another device. A synced:false write keeps its local
				// view through the quiet refetch, since the hub does not have it.
				if (saved.synced !== false) retained.current.delete(task.id);
				return rows; // the optimistic row is already painted; refetch reconciles
			},
			onApply: (next) => setRows(next),
			onCommit: () => {
				if (saved) onPatched(saved.task, writeDate);
			},
			onRollback: () => {
				finish(operation);
				// Restore by id, never by index, so a concurrent add survives.
				retain({ ...task, done: task.done }, categoryId);
				setRows((previous) => applyTaskPatch(previous, task.id, { done: task.done }));
			},
			toastMessage: WRITE_TOAST,
		});
	};

	/** The header and the list read the same rows, so an optimistic write or a
	 *  retained done view can never make the count lag behind the screen. */
	const total = countTasks(rows);
	const done = countDone(rows);
	const visible = visibleTaskGroups(rows);
	const lastRowId = visible.flatMap((group) => group.tasks).at(-1)?.id;

	return (
		<div
			data-testid="today-tasks-card"
			className={`${styles.tasksCard} ${styles.glass} flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden px-7 pt-6 pb-3`}
		>
			<div className="flex shrink-0 items-end justify-between gap-3">
				<div className="min-w-0">
					<div
						data-testid="tasks-kicker"
						className="text-[12px] font-semibold uppercase tracking-[.1em] text-muted-foreground"
					>
						{taskHeading(date, today)}
					</div>
					<h2
						data-testid="tasks-date"
						className="mt-1.5 text-[36px] font-semibold leading-[1.1] tracking-[-0.02em]"
					>
						{formatLongDate(date)}
					</h2>
				</div>
				<div className="flex shrink-0 items-center gap-2 pb-1.5 tabular-nums">
					{synced === false && (
						<span data-testid="tasks-offline" className="text-[11px] text-muted-foreground">
							Offline
						</span>
					)}
					<span data-testid="tasks-count" className={`text-[13px] text-muted-foreground ${total === 0 ? "invisible" : ""}`}>
						{done} of {total}
					</span>
				</div>
			</div>

			<div className={`${styles.progress} mt-4 shrink-0 ${total === 0 ? "invisible" : ""}`} aria-hidden="true">
				<div className={styles.progressFill} style={{ width: total > 0 ? `${(done / total) * 100}%` : "0%" }} />
			</div>

			<div className="group mt-3 flex h-[48px] shrink-0 items-center gap-3 border-b border-border transition-colors focus-within:border-border-strong">
				<span aria-hidden="true" className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-[13px] leading-none text-muted-foreground transition-colors group-focus-within:border-foreground group-focus-within:text-foreground">
					+
				</span>
				<input
					data-testid="tasks-add-input"
					aria-label="Add a task"
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={add}
					placeholder="Add a task"
					className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-none"
				/>
				<kbd className={`${styles.enterHint} shrink-0 rounded border border-border px-1.5 py-0.5 font-ui text-[11px] text-muted-foreground ${draft.trim() ? "opacity-100" : "opacity-0"}`}>
					Enter
				</kbd>
			</div>

			<div className={`${styles.taskList} min-h-0 flex-1`}>
				{total === 0 ? (
					<p data-testid="tasks-empty" className="py-8 text-[15px] text-muted-foreground">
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
							<div className="mt-5 mb-0.5 flex h-[24px] items-center gap-2">
								<span
									aria-hidden="true"
									className="h-[7px] w-[7px] shrink-0 rounded-[2px]"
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
										// A held Space must toggle once. Repeat events
										// would otherwise issue a PATCH per frame and
										// leave the final state to whichever response
										// lands last. A confirming IME key is not a toggle.
										if (event.key !== " " || event.target !== event.currentTarget || event.repeat || event.nativeEvent?.isComposing) return;
										event.preventDefault();
										toggle(task, group.categoryId);
									}}
									className={`group -mx-2 flex h-[46px] items-center gap-3 rounded-md border-b border-border/60 px-2 transition-colors duration-150 ${task.id === lastRowId ? "last:border-b-0" : ""} hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}
								>
									<button
										type="button"
										role="checkbox"
										aria-checked={task.done}
										aria-label={`Toggle ${task.title}`}
										onClick={() => toggle(task, group.categoryId)}
										className={`${styles.check} flex h-[19px] w-[19px] shrink-0 cursor-pointer items-center justify-center rounded-full border text-background focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${task.done ? "border-foreground bg-foreground" : "border-border-strong group-hover:border-muted-foreground"}`}
									>
										{task.done ? (
											<svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.2 5 8.5l4.5-5" /></svg>
										) : null}
									</button>
									<span
										className={`${styles.taskTitle} min-w-0 flex-1 truncate text-[15px] ${task.done ? "line-through text-muted-foreground decoration-muted-foreground" : ""}`}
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
