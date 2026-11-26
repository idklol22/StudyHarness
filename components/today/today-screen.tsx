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
import { openModelPicker } from "@/components/setup-cta";
import { countDone, countTasks, insertTaskView, localDateISO, replaceTaskView } from "@/src/core";
import { todayLayout } from "@/src/core/today/layout";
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
	const [state, setState] = useState<FetchState>({ data: null, loading: true, error: null });
	const [newChatOpen, setNewChatOpen] = useState(false);
	/** T70 — the grid, not the viewport, owns the column widths. 1160 is the
	 *  pre-measure three-column default; the effect replaces it on first paint. */
	const gridRef = useRef<HTMLElement>(null);
	const [layout, setLayout] = useState(() => todayLayout(1160));
	const selected = pickedDate ?? date;
	const onSelect = useCallback((next: string) => {
		setPickedDate(next);
		setDate(next);
	}, []);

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
		let live = true;
		setState((previous) => ({ ...previous, loading: true, error: null }));
		fetch(`/api/today?date=${encodeURIComponent(date)}`, { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error(`Today request failed (${response.status}).`);
				return (await response.json()) as TodayResponse;
			})
			.then((data) => {
				if (live) setState({ data, loading: false, error: null });
			})
			.catch((error: unknown) => {
				if (!live) return;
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
			const width = grid.clientWidth - 64;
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
		openModelPicker();
		// The picker's fuzzy field already focuses itself on mount; nudge it
		// after the event's React commit so the click lands in the same place
		// as the unchanged global Ctrl+K path.
		window.setTimeout(() => {
			document.querySelector<HTMLInputElement>('[data-testid="model-search"]')?.focus();
		}, 0);
	};

	return (
		<div className="flex h-dvh min-h-0 flex-col">
			<header
				data-testid="today-header"
				className="flex h-[60px] shrink-0 items-center gap-3 border-b border-border px-5"
			>
				<SidebarToggle />
				<span className="shrink-0 text-[20px] font-semibold">Today</span>
				<button
					type="button"
					data-testid="today-search"
					aria-label="Search"
					onClick={onSearch}
					className="flex h-[38px] min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-card px-3 text-left cursor-pointer"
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
					className="h-[34px] shrink-0 rounded-md border border-foreground bg-foreground px-4 text-[13px] font-semibold text-background cursor-pointer"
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
				<section className={`${styles.calendar} ${styles.rise}`} data-testid="today-calendar-slot">
					{state.data ? (
						<CalendarCard
							month={state.data.month}
							comingUp={state.data.comingUp}
							selected={selected}
							today={today}
							onSelect={onSelect}
						/>
					) : state.error ? (
						<p className="text-[13px] text-muted-foreground">{state.error}</p>
					) : (
						<p className="text-[13px] text-muted-foreground">Loading…</p>
					)}
				</section>
				<section className={`${styles.tasks} ${styles.rise}`} style={{ "--rise-delay": "50ms" } as React.CSSProperties} data-testid="today-tasks-slot">
					{state.data ? (
						<TasksCard
							date={date}
							today={today}
							groups={state.data.groups}
							synced={state.data.synced}
							total={countTasks(state.data.groups)}
							done={countDone(state.data.groups)}
							onAdded={onAdded}
							onPatched={onPatched}
						/>
					) : state.error ? (
						<p className="text-[13px] text-muted-foreground">{state.error}</p>
					) : (
						<p className="text-[13px] text-muted-foreground">Loading…</p>
					)}
				</section>
				<section className={`${styles.rail} ${styles.rise} ${layout.railBelow ? styles.railBelow : ""}`} style={{ "--rise-delay": "100ms" } as React.CSSProperties} data-testid="today-rail-slot">
					{state.data ? (
						<WidgetRail date={date} widgets={state.data.widgets} width={layout.railWidth} />
					) : state.error ? (
						<p className="text-[13px] text-muted-foreground">{state.error}</p>
					) : (
						<p className="text-[13px] text-muted-foreground">Loading…</p>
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
