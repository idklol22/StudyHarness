"use client";

/**
 * T63 — the Today shell. Owns the date and the one GET /api/today request;
 * T64/T65/T66 fill the three empty slots without changing this grid or the
 * header. A failed refetch keeps the last good data, so a task the learner
 * just edited is never blanked by a later response.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { SearchIcon } from "lucide-react";
import { SidebarToggle } from "@/components/sidebar";
import { openSearchPalette } from "@/components/search-palette";
import { countDone, countTasks, insertTaskView, localDateISO, replaceTaskView } from "@/src/core";
import { todayLayout } from "@/src/core/today/layout";
import { readSnapshot, writeSnapshot } from "@/src/lib/snapshot-cache";
import { CalendarCard } from "./calendar-card";
import { NewChatDialog } from "./new-chat-dialog";
import { TasksCard } from "./tasks-card";
import { WidgetRail } from "./widget-rail";
import type { TodayResponse, TodayTaskView } from "./types";
import styles from "./today.module.css";

type FetchState = {
	data: TodayResponse | null;
	loading: boolean;
	error: string | null;
};

export function TodayScreen({
	initialConfigured,
	rendering = true,
}: {
	initialConfigured: boolean;
	/** Same resolved graph setting the map branch passes to Home. */
	rendering?: boolean;
}) {
	/** One stable real today, captured at mount. Never read it from the API:
	 *  GET /api/today echoes the requested date, so after navigation that
	 *  echoed date would move the cream "today" circle and make the header's
	 *  Today button a no-op. */
	const [today] = useState(() => localDateISO());
	const [date, setDate] = useState(today);
	/** A click selects immediately; until one happens, the requested date
	 *  (the date the API echoes) is selected. */
	const [pickedDate, setPickedDate] = useState<string | null>(null);
	const [reloadKey, setReloadKey] = useState(0);
	/** Snapshot-first: the last good response for this date paints on the
	 * first frame of the prerendered shell; the fetch below only refreshes. */
	const [state, setState] = useState<FetchState>(() => {
		const cached = readSnapshot<TodayResponse>(`today:${today}`);
		return cached ? { data: cached, loading: false, error: null } : { data: null, loading: true, error: null };
	});
	/** Monotonic request id: an aborted fetch can still resolve (a mocked or
	 *  non-cancellable transport), so a late response must not overwrite the
	 *  newest date's data. */
	const requestRef = useRef(0);
	const [newChatOpen, setNewChatOpen] = useState(false);
	/** T70 — the grid, not the viewport, owns the column widths. 1160 is the
	 *  pre-measure three-column default; the effect replaces it on first paint. */
	const gridRef = useRef<HTMLElement>(null);
	const [layout, setLayout] = useState(() => todayLayout(1160));
	const selected = pickedDate ?? date;
	/** Only data for the *requested* date may paint. On a date change the
	 *  response is still in flight, so the calendar renders a data-free skeleton
	 *  for the new month and the other slots wait — no stale month or tasks. */
	const dataForDate = state.data && state.data.date === date ? state.data : null;
	const awaitingDate = !dataForDate && !state.error;
	const skeletonMonth = {
		year: Number(date.slice(0, 4)),
		month: Number(date.slice(5, 7)),
		marks: {},
		counts: {},
	};
	const onSelect = useCallback((next: string) => {
		// The API echoes the *requested* date. Keeping the previous response on
		// screen while the new one loads would paint last month's calendar and
		// tasks under the new heading. A failed load still keeps the last good
		// data for the *same* date; a date change is a new view, not a refetch.
		if (next !== date) {
			const cached = readSnapshot<TodayResponse>(`today:${next}`);
			setState({ data: cached, loading: !cached, error: null });
		}
		setPickedDate(next);
		setDate(next);
	}, [date]);

	/** T65's quiet-refetch seam: writes merge into `data` themselves, then
	 *  call this — loading never clears what is already on screen. */
	const refresh = useCallback(() => setReloadKey((key) => key + 1), []);

	/** T65 write callbacks: the card has already merged its optimistic view,
	 *  so here we fold the server task into the API data and revalidate once. */
	const onAdded = useCallback((task: TodayTaskView) => {
		setState((previous) => (previous.data ? {
			...previous,
			data: {
				...previous.data,
				groups: insertTaskView(previous.data.groups, task),
			},
		} : previous));
		refresh();
	}, [refresh]);

	const onPatched = useCallback((task: TodayTaskView) => {
		setState((previous) => (previous.data ? {
			...previous,
			data: {
				...previous.data,
				groups: replaceTaskView(previous.data.groups, task.id, task),
			},
		} : previous));
		refresh();
	}, [refresh]);

	useEffect(() => {
		const controller = new AbortController();
		const requestId = ++requestRef.current;
		let live = true;
		setState((previous) => ({ ...previous, loading: true, error: null }));
		fetch(`/api/today?date=${encodeURIComponent(date)}`, { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error(`Today request failed (${response.status}).`);
				return (await response.json()) as TodayResponse;
			})
			.then((data) => {
				writeSnapshot(`today:${date}`, data);
				if (live && requestId === requestRef.current) setState({ data, loading: false, error: null });
			})
			.catch((error: unknown) => {
				if (!live || requestId !== requestRef.current) return;
				setState((previous) => ({
					...previous,
					loading: false,
					error: error instanceof Error ? error.message : "Could not load Today.",
				}));
			});
		return () => { live = false; controller.abort(); };
	}, [date, reloadKey]);

	/** Measure the content box (clientWidth minus the 20px padding on each
	 *  side). A sidebar toggle or an Electron resize changes clientWidth, so
	 *  the observer keeps the rail in step with the main column. */
	useEffect(() => {
		const grid = gridRef.current;
		if (!grid) return;
		let lastWidth: number | null = null;
		const measure = () => {
			const width = grid.clientWidth - 24;
			if (Object.is(width, lastWidth)) return;
			lastWidth = width;
			setLayout(todayLayout(width));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(grid);
		return () => observer.disconnect();
	}, []);

	const onSearch = () => {
		openSearchPalette();
	};

	return (
		<div className={`${styles.dim} flex h-dvh min-h-0 flex-col`}>
			<header
				data-testid="today-header"
				className="flex h-[58px] shrink-0 items-center gap-2.5 px-3 pt-2"
			>
				<SidebarToggle />
				<span className="shrink-0 px-2 text-[19px] font-semibold tracking-tight">Today</span>
				<button
					type="button"
					data-testid="today-search"
					aria-label="Search"
					onClick={onSearch}
					className={`${styles.glass} flex h-[40px] min-w-0 flex-1 items-center gap-2.5 !rounded-full px-5 text-left cursor-pointer transition-shadow hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)]`}
				>
					<SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1 truncate text-[14px] text-muted-foreground">
						Search, or ask about your material
					</span>
					<kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 font-ui text-[11px] text-muted-foreground">
						Ctrl K
					</kbd>
				</button>
				<button
					type="button"
					data-testid="today-new-chat"
					onClick={() => setNewChatOpen(true)}
					className="h-[40px] shrink-0 rounded-full bg-foreground px-5 text-[13px] font-semibold text-background cursor-pointer transition-opacity hover:opacity-90"
				>
					New chat
				</button>
			</header>

			<main
				ref={gridRef}
				data-layout={layout.mode}
				className={styles.grid}
				style={{ "--today-columns": layout.gridTemplateColumns, "--today-rail": `${layout.railWidth}px`, "--today-gap": `${layout.gap}px` } as React.CSSProperties}
			>
				<section className={`${styles.calendar} ${styles.rise}`} data-testid="today-calendar-slot" aria-busy={awaitingDate}>
					{dataForDate || !state.error ? (
						<>
							<CalendarCard
								month={dataForDate?.month ?? skeletonMonth}
								comingUp={dataForDate?.comingUp ?? []}
								selected={selected}
								today={today}
								onSelect={onSelect}
							/>
							{awaitingDate && <p role="status" className="sr-only">Loading…</p>}
						</>
					) : (
						<p role="alert" className="text-[13px] text-muted-foreground">{state.error}</p>
					)}
				</section>
				<section className={`${styles.tasks} ${styles.rise}`} style={{ "--rise-delay": "50ms" } as React.CSSProperties} data-testid="today-tasks-slot" aria-busy={awaitingDate}>
					{dataForDate ? (
						<TasksCard
							date={date}
							today={today}
							groups={dataForDate.groups}
							synced={dataForDate.synced}
							total={countTasks(dataForDate.groups)}
							done={countDone(dataForDate.groups)}
							onAdded={onAdded}
							onPatched={onPatched}
						/>
					) : state.error ? (
						<p role="alert" className="text-[13px] text-muted-foreground">{state.error}</p>
					) : (
						<p role="status" className="text-[13px] text-muted-foreground">Loading…</p>
					)}
				</section>
				<section className={`${styles.rail} ${styles.rise} ${layout.railBelow ? styles.railBelow : ""}`} style={{ "--rise-delay": "100ms" } as React.CSSProperties} data-testid="today-rail-slot" aria-busy={awaitingDate}>
					{dataForDate ? (
						<WidgetRail date={date} widgets={dataForDate.widgets} width={layout.railWidth} />
					) : state.error ? (
						<p role="alert" className="text-[13px] text-muted-foreground">{state.error}</p>
					) : (
						<p role="status" className="text-[13px] text-muted-foreground">Loading…</p>
					)}
				</section>
			</main>

			<NewChatDialog
				initialConfigured={initialConfigured}
				rendering={rendering}
				open={newChatOpen}
				onClose={() => setNewChatOpen(false)}
			/>
		</div>
	);
}
