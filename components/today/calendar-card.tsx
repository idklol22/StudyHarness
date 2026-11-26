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

	return (
		<div
			data-testid="today-calendar-card"
			className={`${styles.card} w-[372px] max-w-full border border-border rounded-lg bg-card p-4 flex flex-col min-h-0`}
		>
			<div className="flex items-center justify-between gap-2">
				<span data-testid="calendar-month-title" className="text-[16px] font-semibold">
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

			<div data-testid="calendar-weekdays" className={`${styles.weekdays} mb-1`}>
				{WEEKDAYS.map((label) => (
					<span
						key={label}
						className="text-[11px] uppercase tracking-[.08em] text-muted-foreground text-center"
					>
						{label}
					</span>
				))}
			</div>

			<div data-testid="calendar-grid" className={styles.calendarGrid}>
				{cells.map((cell) => {
					const isSelected = cell.date === selected;
					return (
						<button
							key={cell.date}
							type="button"
							data-date={cell.date}
							data-testid={`calendar-cell-${cell.date}`}
							aria-label={cell.date}
							aria-pressed={isSelected}
							onClick={() => onSelect(cell.date)}
							className={`flex h-[50px] flex-col items-center justify-center gap-1 rounded-lg cursor-pointer hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${cell.inMonth ? "" : "text-muted-foreground"} ${isSelected ? "ring-1 ring-border-strong" : ""}`}
						>
							<span
								className={`flex h-[22px] w-[22px] items-center justify-center rounded-full text-[13px] ${cell.isToday ? "bg-foreground text-background" : ""}`}
							>
								{cell.day}
							</span>
							{cell.kinds.length > 0 && (
								<span className="flex gap-[2px]">
									{cell.kinds.map((kind) => (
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

			<div className="my-3 h-px bg-border" />

			<div data-testid="coming-up" className={styles.comingUp}>
				<span className="text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground">
					COMING UP
				</span>
				{comingUp.length === 0 ? (
					<p className="text-[13px] text-muted-foreground">Nothing coming up.</p>
				) : (
					comingUp.map((row) => (
						<button
							key={`${row.date}-${row.title}`}
							type="button"
							data-date={row.date}
							data-testid="coming-up-row"
							onClick={() => onSelect(row.date)}
							className="min-h-[50px] w-full flex items-center gap-3 rounded-md hover:bg-accent text-left cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						>
							<span className="flex w-[56px] shrink-0 flex-col text-center">
								<span className="text-[18px] font-semibold text-foreground">
									{Number(row.date.slice(8, 10))}
								</span>
								<span className="text-[10px] uppercase tracking-[.1em] text-muted-foreground">
									{MONTH_SHORT[Number(row.date.slice(5, 7)) - 1] ?? ""}
								</span>
							</span>
							<span className="min-w-0 flex-1 truncate text-[14px]">{row.title}</span>
						</button>
					))
				)}
			</div>
		</div>
	);
}
