"use client";

/**
 * 02-T117 — "Rain · this week". Per-weekday rain intensity comes from the
 * existing `/api/today` month counts (never from `data/`); the canvas paints 46
 * drops over seven columns and the label row shows the real weekly total.
 * Lifecycle, observers and the single rAF loop are owned by the T116 hook.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { weekdayRainCounts } from "@/src/core";
import styles from "../widget-rail.module.css";
import { cssVar, parseCssColor, useAnimatedCanvas, type WidgetColors } from "./shared";

const REFRESH_MS = 300000; // five minutes while the tile is visible
const DROPS = 46;
const WEEKDAY_COLUMNS = 7;

type Day = { label: string; count: number; intensity: number };

/** Deterministic pseudo-random in [0,1): the painter stays pure for a given time. */
function hash(n: number): number {
	const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
	return x - Math.floor(x);
}

/** Extract just the local YYYY-MM-DD counts from a Today response. */
function readCounts(body: unknown): Record<string, number> | null {
	if (!body || typeof body !== "object") return null;
	const month = (body as { month?: unknown }).month;
	if (!month || typeof month !== "object") return null;
	const raw = (month as { counts?: unknown }).counts;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const clean: Record<string, number> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value === "number" && Number.isFinite(value) && value > 0) clean[key] = value;
	}
	return clean;
}

export function RainWidget({ date }: { date: string }) {
	const host = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const gust = useRef(0);
	/** The painter reads live data without re-subscribing the shared hook. */
	const state = useRef<{ days: Day[]; ready: boolean }>({ days: [], ready: false });
	const visible = useRef(typeof IntersectionObserver === "undefined");
	/** The five-minute refresh has no AbortController; keep a generation so a
	 *  response for a previously selected day cannot overwrite current data. */
	const dateRef = useRef(date);
	dateRef.current = date;
	const [counts, setCounts] = useState<Record<string, number> | null>(null);

	const days = useMemo(() => weekdayRainCounts(date, counts ?? {}), [date, counts]);
	const total = counts ? days.reduce((sum, day) => sum + day.count, 0) : null;
	state.current.days = days;
	state.current.ready = counts !== null;

	/** One loader, shared by mount, date changes and the five-minute refresh. */
	const load = useCallback(async (signal?: AbortSignal): Promise<void> => {
		try {
			const response = await fetch(`/api/today?date=${encodeURIComponent(date)}`, {
				signal,
				cache: "no-store",
			});
			if (!response.ok) return;
			const next = readCounts(await response.json());
			// A late response from the previous date must never replace this day's
			// counts; a failure still keeps the last good counts for the date.
			if (next && dateRef.current === date) setCounts(next);
		} catch {
			// Offline / aborted: keep the last good counts, or stay unknown.
		}
	}, [date]);
	const loadRef = useRef(load);
	loadRef.current = load;

	// Fetch once on mount and whenever the date changes.
	useEffect(() => {
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		void load(controller?.signal);
		return () => controller?.abort();
	}, [load]);

	// Refresh every five minutes only while the tile is on screen and the tab is live.
	useEffect(() => {
		const element = host.current;
		if (!element) return;
		let timer = 0;
		const clear = (): void => { if (timer) window.clearTimeout(timer); timer = 0; };
		const schedule = (): void => {
			clear();
			timer = window.setTimeout(() => {
				timer = 0;
				if (visible.current && !document.hidden) void loadRef.current();
				schedule();
			}, REFRESH_MS);
		};
		const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
			visible.current = !!entries[0]?.isIntersecting;
			if (visible.current) schedule(); else clear();
		});
		io?.observe(element);
		schedule();
		return () => { clear(); io?.disconnect(); };
	}, []);

	/** jsdom-safe fallback for the canvas palette, from the same T116 seam. */
	const fallbackFg = useMemo(
		() => parseCssColor(cssVar("--color-foreground", "#f2f2f2"), [242, 242, 242]),
		[],
	);

	const paint = useCallback((g: CanvasRenderingContext2D, w: number, h: number, t: number, colors: WidgetColors, energy: number): void => {
		const s = state.current;
		const fg = colors.fg.every(Number.isFinite) ? colors.fg : fallbackFg;
		if (w < 2 || h < 2) return;
		g.clearRect(0, 0, w, h);

		const colWidth = w / WEEKDAY_COLUMNS;
		const stroke = (alpha: number): string =>
			`rgba(${Math.round(fg[0])},${Math.round(fg[1])},${Math.round(fg[2])},${alpha.toFixed(3)})`;

		// Seven static columns, even with no data: a faint grid, never fake counts.
		g.strokeStyle = stroke(0.08);
		g.lineWidth = 1;
		for (let col = 0; col < WEEKDAY_COLUMNS; col += 1) {
			const x = (col + 0.5) * colWidth;
			g.beginPath();
			g.moveTo(x, 0);
			g.lineTo(x, h);
			g.stroke();
		}

		for (let i = 0; i < DROPS; i += 1) {
			const col = i % WEEKDAY_COLUMNS;
			const z = Math.max(0, Math.min(1, s.days[col]?.intensity ?? 0));
			if (!s.ready || z === 0) continue; // no data / no tasks here: no drops
			const seed = hash(i + 1);
			const x0 = (col + 0.12 + seed * 0.76) * colWidth;
			const speed = 0.11 + hash(i + 91) * 0.19 + z * 0.12;
			const y = ((hash(i + 17) + t * speed) % 1) * h;
			const gustShift = energy * Math.sin(t * 9 + i) * colWidth * 0.18;
			const len = Math.max(2, Math.min(10, h * (0.015 + 0.02 * z)));
			g.strokeStyle = stroke(0.12 + 0.30 * z);
			g.beginPath();
			g.moveTo(x0 + gustShift, y);
			g.lineTo(x0 + gustShift - len * 0.3, y + len);
			g.stroke();
			// Splash at the foot of the column.
			if (y > h - len * 1.5) {
				g.beginPath();
				g.moveTo(x0 + gustShift - len * 0.6, h - 1);
				g.lineTo(x0 + gustShift, h - len * 0.5);
				g.lineTo(x0 + gustShift + len * 0.6, h - 1);
				g.stroke();
			}
		}
		// A click gust is transient; decay it so the rain returns to its columns.
		gust.current = energy * 0.9;
	}, [fallbackFg]);

	const buffer = useAnimatedCanvas(host, canvas, {
		fps: 24,
		scale: 1,
		paint,
		energyRef: gust,
	});

	// Data changes repaint immediately; the hook owns every observer and rAF.
	useEffect(() => { buffer.requestFrame(); }, [days, buffer.requestFrame]);

	const onClick = (): void => {
		gust.current = 1;
		buffer.requestFrame();
	};

	return (
		<div
			ref={host}
			role="button"
			tabIndex={0}
			aria-label="Gust the rain"
			onClick={onClick}
			onKeyDown={(event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				onClick();
			}}
			className="absolute inset-0 min-w-0 min-h-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
		>
			<canvas ref={canvas} aria-hidden="true" className={`${styles.rainCanvas ?? ""} absolute inset-0 block size-full`} />
			<div className={`${styles.rainLabel ?? ""} pointer-events-none absolute left-3 right-3 top-3 flex flex-col gap-1`}>
				<span className="text-[11px] uppercase tracking-[.08em] text-muted-foreground">This week</span>
				<span className={`text-[24px] font-semibold leading-none ${total === null ? "text-muted-foreground" : ""}`}>
					{total === null ? "—" : total}
				</span>
			</div>
		</div>
	);
}
