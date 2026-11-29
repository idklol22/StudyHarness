"use client";

/**
 * T64 — the left Today slot: a Monday-first month grid and the Coming up list.
 * All data comes from GET /api/today; this component never mutates it and has
 * no loading/error state of its own (TodayScreen owns the fetch).
 */

import { buildCalendarCells, firstDayOfAdjacentMonth, monthTitle } from "@/src/core";
import type { TodayComingUp, TodayMarkKind, TodayMonth } from "./types";
import styles from "./today.module.css";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
const MONTH_SHORT = [
	"JAN", "FEB", "MAR", "APR", "MAY", "JUN",
	"JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
] as const;

/** Theme tokens only — never a literal colour. */
const DOT_COLOR: Record<TodayMarkKind, string> = {
	task: "var(--color-foreground)",
	deadline: "var(--color-warning)",
	exam: "var(--color-error)",
};

const GHOST_BUTTON =
	"flex h-[24px] w-[24px] items-center justify-center rounded-md text-muted-foreground cursor-pointer hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function CalendarCard({
	month,
	comingUp,
	selected,
	today,
	onSelect,
}: {
	month: TodayMonth;
	comingUp: TodayComingUp[];
	selected: string;
	today: string;
	onSelect: (date: string) => void;
}) {
	const cells = buildCalendarCells(month, today);
	/** Tasks per day for the heatmap shade. An older cached response without
	 *  counts still shades a day that carries a task mark as one. */
	const counts = month.counts;
	const levelOf = (date: string, kinds: readonly TodayMarkKind[]): number => {
		const n = counts?.[date] ?? (kinds.includes("task") ? 1 : 0);
		return n <= 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 5 ? 3 : 4;
	};

	return (
		<div
			data-testid="today-calendar-card"
			className={`${styles.card} ${styles.glass} w-[354px] max-w-full flex flex-col min-h-0 px-4 pt-4 pb-3`}
		>
			<div className="flex h-[28px] items-center justify-between gap-2 px-0.5">
				<span data-testid="calendar-month-title" className="text-[17px] font-semibold tracking-tight">
					{monthTitle(month)}
				</span>
				<div className="flex items-center gap-1">
					<button
						type="button"
						aria-label="Today"
						onClick={() => onSelect(today)}
						className="rounded-md px-2 py-1 text-[12px] text-muted-foreground cursor-pointer hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					>
						Today
					</button>
					<button
						type="button"
						aria-label="Previous month"
						onClick={() => onSelect(firstDayOfAdjacentMonth(selected, -1))}
						className={GHOST_BUTTON}
					>
						‹
					</button>
					<button
						type="button"
						aria-label="Next month"
						onClick={() => onSelect(firstDayOfAdjacentMonth(selected, 1))}
						className={GHOST_BUTTON}
					>
						›
					</button>
				</div>
			</div>

			<div data-testid="calendar-weekdays" className={`${styles.weekdays} mt-2 mb-1`}>
				{WEEKDAYS.map((label) => (
					<span
						key={label}
						className="text-[11px] uppercase tracking-[.08em] text-faint text-center"
					>
						{label}
					</span>
				))}
			</div>

			<div data-testid="calendar-grid" className={`${styles.calendarGrid} !gap-[4px]`}>
				{cells.map((cell) => {
					const isSelected = cell.date === selected;
					const level = cell.inMonth ? levelOf(cell.date, cell.kinds) : 0;
					const flags = cell.kinds.filter((kind) => kind !== "task");
					const planned = counts?.[cell.date] ?? 0;
					// The visual cues (cream circle, ring, dots, heat shade) need a
					// text equivalent for screen readers.
					const description = [
						cell.date,
						cell.isToday ? "today" : null,
						isSelected ? "selected" : null,
						planned > 0 ? `${planned} planned` : null,
						...flags,
					].filter(Boolean).join(", ");
					return (
						<button
							key={cell.date}
							type="button"
							data-date={cell.date}
							data-testid={`calendar-cell-${cell.date}`}
							aria-label={description}
							aria-pressed={isSelected}
							onClick={() => onSelect(cell.date)}
							data-level={level}
							data-out={cell.inMonth ? undefined : "true"}
							title={counts?.[cell.date] ? `${counts[cell.date]} planned` : undefined}
							className={`${styles.day} relative flex h-[42px] items-center justify-center rounded-[9px] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${cell.inMonth ? "" : "text-faint"}`}
						>
							<span
								className={`flex h-[26px] w-[26px] items-center justify-center rounded-full text-[13px] tabular-nums ${cell.isToday ? "bg-foreground text-background font-semibold" : isSelected ? "font-semibold" : ""}`}
							>
								{cell.day}
							</span>
							{flags.length > 0 && (
								<span className="absolute right-[5px] top-[5px] flex gap-[3px]">
									{flags.map((kind) => (
										<span
											key={kind}
											data-kind={kind}
											className="h-[5px] w-[5px] rounded-full"
											style={{ backgroundColor: DOT_COLOR[kind] }}
										/>
									))}
								</span>
							)}
						</button>
					);
				})}
			</div>

			<div data-testid="coming-up" className={`${styles.comingUp} mt-5 border-t border-border/60 pt-4 px-0.5`}>
				<span className="mb-2 text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground">
					COMING UP
				</span>
				{comingUp.length === 0 ? (
					<p className="py-2 text-[14px] text-muted-foreground">Nothing in the next two weeks.</p>
				) : (
					comingUp.map((row) => (
						<button
							key={`${row.date}-${row.title}`}
							type="button"
							data-date={row.date}
							data-testid="coming-up-row"
							onClick={() => onSelect(row.date)}
							className="group -mx-2 flex min-h-[46px] items-center gap-3 rounded-md px-2 text-left cursor-pointer transition-colors duration-150 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						>
							<span className="flex w-[40px] shrink-0 items-baseline gap-1 tabular-nums">
								<span className="text-[15px] font-semibold text-foreground">
									{Number(row.date.slice(8, 10))}
								</span>
								<span className="text-[10px] uppercase tracking-[.08em] text-faint">
									{MONTH_SHORT[Number(row.date.slice(5, 7)) - 1] ?? ""}
								</span>
							</span>
							<span className={`min-w-0 flex-1 truncate text-[14px] ${row.kind === "exam" ? "font-semibold" : ""}`}>{row.title}</span>
						</button>
					))
				)}
			</div>
		</div>
	);
}
