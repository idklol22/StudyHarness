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
// 01-T169: the per-date device snapshot is stored in the shared, versioned
// cache (not a private localStorage prefix) so every screen invalidates on
// the same schema bump and writes are debounced in one place.
import { readSnapshot, writeSnapshot } from "@/src/lib/snapshot-cache";
import { CalendarCard } from "./calendar-card";
import { NewChatDialog } from "./new-chat-dialog";
import { TasksCard } from "./tasks-card";
import { WidgetRail } from "./widget-rail";
import type { TodayResponse, TodayTaskView } from "./types";
import styles from "./today.module.css";

type FetchState = {
	data: TodayResponse | null;
	error: string | null;
};

const snapshotKey = (date: string) => `today:${date}`;

/** Per-date snapshots live on the device (best effort) so a date change
 *  paints real data or a real empty state on the SAME frame — never a blank
 *  panel, a skeleton or a "Loading…" string. The shared cache is synchronous
 *  on read and storage-less on the server, so SSR and the first client frame
 *  stay identical. */
function readDateSnapshot(date: string): TodayResponse | null {
	try {
		const data = readSnapshot<TodayResponse>(snapshotKey(date));
		return data && data.date === date && Array.isArray(data.groups) && data.month && data.widgets ? data : null;
	} catch { return null; }
}

function writeDateSnapshot(data: TodayResponse): void {
	try {
		writeSnapshot(snapshotKey(data.date), data);
	} catch { /* storage full/disabled: the in-memory map still covers this session */ }
}

function emptySnapshot(date: string): TodayResponse {
	return {
		date,
		synced: false,
		groups: [],
		month: {
			year: Number(date.slice(0, 4)),
			month: Number(date.slice(5, 7)),
			marks: {},
			counts: {},
		},
		comingUp: [],
		widgets: {
			readiness: null,
			cardsDue: null,
			nextExam: null,
			continue: null,
			leastRead: null,
		},
	};
}

export function TodayScreen({
	initialConfigured,
	rendering = true,
	initialDate,
	initialData,
}: {
	initialConfigured: boolean;
	/** Same resolved graph setting the map branch passes to Home. */
	rendering?: boolean;
	/** Server-rendered date/data so the first frame is the real screen — no
	 *  loading state on the startup route (owner rule). Optional: the static
	 *  export seeds the same frame from the client snapshot instead. */
	initialDate?: string;
	initialData?: TodayResponse | null;
}) {
	/** One stable real today, captured at mount. Never read it from the API:
	 *  GET /api/today echoes the requested date, so after navigation that
	 *  echoed date would move the cream "today" circle and make the header's
	 *  Today button a no-op. */
	const [today] = useState(() => initialDate ?? localDateISO());
	const [date, setDate] = useState(today);
	/** A click selects immediately; until one happens, the requested date
	 *  (the date the API echoes) is selected. */
	const [pickedDate, setPickedDate] = useState<string | null>(null);
	const [reloadKey, setReloadKey] = useState(0);
	/** The server-rendered snapshot paints synchronously on first frame; the
	 *  effect below only refreshes it quietly in the background. */
	const [state, setState] = useState<FetchState>({ data: initialData ?? null, error: null });
	/** Every fetched date is cached in memory AND on the device. Switching
	 *  dates renders from here immediately; the quiet fetch updates in place. */
	const snapshots = useRef<Map<string, TodayResponse>>(
		new Map<string, TodayResponse>(initialData ? [[initialData.date, initialData]] : []),
	);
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
	/** Only data for the *requested* date may paint. A date change renders the
	 *  device snapshot for that date (or a real empty state) on the same frame;
	 *  the quiet fetch then replaces it in place. No stale month, no blank slot. */
	const dataForDate = state.data?.date === date
		? state.data
		: snapshots.current.get(date) ?? emptySnapshot(date);
	const onSelect = useCallback((next: string) => {
		if (next !== date) {
			const cached = snapshots.current.get(next) ?? readDateSnapshot(next) ?? emptySnapshot(next);
			snapshots.current.set(next, cached);
			setState({ data: cached, error: null });
		}
		setPickedDate(next);
		setDate(next);
	}, [date]);

	/** T65's quiet-refetch seam: writes merge into `data` themselves, then
	 *  call this — loading never clears what is already on screen. */
	const refresh = useCallback(() => setReloadKey((key) => key + 1), []);

	/** Hydrate the device snapshot for the current date quietly after mount —
	 *  never during render, so SSR and the first client frame stay identical. */
	useEffect(() => {
		if (snapshots.current.has(date)) return;
		const cached = readDateSnapshot(date);
		if (!cached) return;
		snapshots.current.set(date, cached);
		setState((previous) => previous.data ? previous : { ...previous, data: cached });
	}, [date]);

	/** Every state change (fetch, optimistic write, date switch) refreshes the
	 *  in-memory and device snapshots without ever blanking a panel. */
	useEffect(() => {
		const data = state.data;
		if (!data) return;
		snapshots.current.set(data.date, data);
		writeDateSnapshot(data);
	}, [state.data]);

	/** T65 write callbacks: the card has already merged its optimistic view,
	 *  so here we fold the server task into the API data and revalidate once. */
	// A write carries the date it was issued on. A response that lands after
	// the learner switched dates must never be folded into the NEW date's data
	// (and then persisted into that date's device snapshot).
	const onAdded = useCallback((task: TodayTaskView, writeDate: string) => {
		setState((previous) => (previous.data?.date === writeDate ? {
			...previous,
			data: {
				...previous.data,
				groups: insertTaskView(previous.data.groups, task),
			},
		} : previous));
		refresh();
	}, [refresh]);

	const onPatched = useCallback((task: TodayTaskView, writeDate: string) => {
		setState((previous) => (previous.data?.date === writeDate ? {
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
		// T176: no `loading` flag at all — the snapshot stays on screen while
		// the quiet revalidation runs.
		setState((previous) => ({ ...previous, error: null }));
		fetch(`/api/today?date=${encodeURIComponent(date)}`, { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error(`Today request failed (${response.status}).`);
				return (await response.json()) as TodayResponse;
			})
			.then((data) => {
				// Cache every date, even a response that loses the race: the next
				// visit to that date paints from here with no network wait.
				snapshots.current.set(data.date, data);
				writeDateSnapshot(data);
				if (live && requestId === requestRef.current) setState({ data, error: null });
			})
			.catch((error: unknown) => {
				if (!live || requestId !== requestRef.current) return;
				setState((previous) => ({
					...previous,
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
				<section className={`${styles.calendar} ${styles.rise}`} data-testid="today-calendar-slot">
					<CalendarCard
						month={dataForDate.month}
						comingUp={dataForDate.comingUp}
						selected={selected}
						today={today}
						onSelect={onSelect}
					/>
					{state.error && <p role="alert" className="pt-2 text-[13px] text-muted-foreground">{state.error}</p>}
				</section>
				<section className={`${styles.tasks} ${styles.rise}`} style={{ "--rise-delay": "50ms" } as React.CSSProperties} data-testid="today-tasks-slot">
					{/* An uncached date renders a real empty state ("Nothing
					 * planned." + the add row), never an empty slot. */}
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
				</section>
				<section className={`${styles.rail} ${styles.rise} ${layout.railBelow ? styles.railBelow : ""}`} style={{ "--rise-delay": "100ms" } as React.CSSProperties} data-testid="today-rail-slot">
					<WidgetRail date={date} widgets={dataForDate.widgets} width={layout.railWidth} />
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
