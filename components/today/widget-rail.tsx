"use client";

/**
 * T66 — the right Today slot: two scroll-snapped pages of study widgets and
 * quieter "More" tiles. Every value comes from GET /api/today; a missing study
 * value renders `—` rather than an invented one. The focus timer is the only
 * local state and never leaves this component.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { formatCountdown, formatCount, formatDateTile, formatPercent, formatTimer } from "@/src/core";
import { MiniMap } from "./mini-map";
import type { TodayWidgets } from "./types";
import styles from "./today.module.css";

const MAP_HREF = "/?view=map";
const FOCUS_START = 1500;
const PAGES = ["Study", "More"] as const;
const clampPage = (value: number): number => Math.min(PAGES.length - 1, Math.max(0, Math.round(value)));

const GHOST =
	"flex h-[24px] w-[24px] items-center justify-center rounded-md text-muted-foreground cursor-pointer hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const TILE =
	"border border-border rounded-xl bg-card p-3.5 min-w-0 min-h-0 flex flex-col gap-1 hover:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const LABEL = "truncate text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground";
const VALUE = "truncate text-[24px] font-semibold leading-none";
const MUTED = "text-muted-foreground";

function FocusTile() {
	const [seconds, setSeconds] = useState(FOCUS_START);
	const [running, setRunning] = useState(false);

	// Exactly one interval while running; the second effect clears it at zero.
	useEffect(() => {
		if (!running) return;
		const id = window.setInterval(() => setSeconds((value) => Math.max(0, value - 1)), 1000);
		return () => window.clearInterval(id);
	}, [running]);

	useEffect(() => {
		if (running && seconds === 0) setRunning(false);
	}, [running, seconds]);

	return (
		<div data-testid="widget-focus" className={TILE}>
			<span className={LABEL}>Focus</span>
			<span data-testid="focus-timer" className="text-[28px] font-semibold leading-none tabular-nums">
				{formatTimer(seconds)}
			</span>
			<div className="mt-auto flex items-center gap-2">
				<button
					type="button"
					data-testid="focus-toggle"
					aria-label={running ? "Pause focus timer" : "Start focus timer"}
					onClick={() => setRunning((value) => !value)}
					className={`${GHOST} w-auto min-w-[24px] px-1 text-[10px] font-semibold`}
				>
					{running ? "Pause" : "Start"}
				</button>
				<button
					type="button"
					data-testid="focus-reset"
					onClick={() => { setRunning(false); setSeconds(FOCUS_START); }}
					className="text-[11px] text-muted-foreground cursor-pointer hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				>
					Reset
				</button>
			</div>
		</div>
	);
}

export function WidgetRail({ date, widgets, width }: { date: string; widgets: TodayWidgets; width: number }) {
	const scroller = useRef<HTMLDivElement>(null);
	const [page, setPage] = useState(0);
	/** Authoritative page for the callbacks below (which must not re-subscribe on every render). */
	const pageRef = useRef(page);
	/** Non-null while a programmatic smooth scroll is in flight: the page it is heading to. */
	const pendingRef = useRef<number | null>(null);
	/** Last observed scroller width, so the observer only reacts to real width changes. */
	const widthRef = useRef(0);

	/** Move the scroller to a page. "auto" suppresses the stylesheet's smooth scroll. */
	const scrollToPage = useCallback((target: number, smooth: boolean): void => {
		const element = scroller.current;
		if (!element) return;
		const left = target * (element.clientWidth || 1);
		if (smooth && typeof element.scrollTo === "function") {
			element.scrollTo({ left, behavior: "smooth" });
			return;
		}
		const previous = element.style.scrollBehavior;
		element.style.scrollBehavior = "auto";
		element.scrollLeft = left;
		element.style.scrollBehavior = previous;
	}, []);

	/** Re-derive the page from the live scroll position, but not mid-animation. */
	const syncFromScroll = useCallback((): void => {
		const element = scroller.current;
		if (!element) return;
		const width = element.clientWidth || 1;
		const derived = clampPage(element.scrollLeft / width);
		if (pendingRef.current !== null) {
			// Ignore the in-between smooth-scroll frames so the name, dots and arrows
			// cannot flash back to the previous page; a swipe overrides the target.
			if (derived !== pendingRef.current) return;
			pendingRef.current = null;
		}
		if (derived !== pageRef.current) {
			pageRef.current = derived;
			setPage(derived);
		}
	}, []);

	const goTo = (next: number): void => {
		const target = clampPage(next);
		// Clicking the current page starts no scroll, so it must not strand a pending target.
		if (target !== pageRef.current) pendingRef.current = target;
		pageRef.current = target;
		setPage(target);
		scrollToPage(target, true);
	};

	// Keep the *page*, not the pixel offset, when the rail is resized. Reapply
	// page*clientWidth with smooth scrolling suppressed so a wider rail cannot
	// resolve the old scrollLeft to page 1 while the header still says "More".
	useEffect(() => {
		const element = scroller.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		widthRef.current = element.clientWidth;
		const observer = new ResizeObserver(() => {
			const width = element.clientWidth;
			if (!width || width === widthRef.current) return;
			widthRef.current = width;
			pendingRef.current = null; // the correction lands instantly at the target
			scrollToPage(pageRef.current, false);
			syncFromScroll();
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [scrollToPage, syncFromScroll]);

	// `scrollend` is the definitive end of a programmatic or user scroll. Browsers
	// without it still settle through the target match in syncFromScroll.
	useEffect(() => {
		const element = scroller.current;
		if (!element) return;
		element.addEventListener("scrollend", syncFromScroll);
		return () => element.removeEventListener("scrollend", syncFromScroll);
	}, [syncFromScroll]);

	const dateParts = formatDateTile(date);
	const exam = widgets.nextExam;
	const continued = widgets.continue;
	const least = widgets.leastRead;
	const flashcards = (
		<>
			<span className={LABEL}>Flashcards</span>
			<span className={`${VALUE} ${widgets.cardsDue == null ? MUTED : ""}`}>{formatCount(widgets.cardsDue)}</span>
			<span className={`text-[11px] ${MUTED}`}>due</span>
		</>
	);

	return (
		<div
			data-testid="widget-rail"
			className="w-full min-w-0 flex flex-col gap-2 min-h-0"
			style={{ width: `${width}px`, maxWidth: "100%" }}
		>
			<div data-testid="widget-rail-header" className="h-[28px] flex items-center gap-1.5">
				<span className={`min-w-0 truncate text-[11px] font-semibold uppercase tracking-[.08em] ${MUTED}`}>
					{PAGES[page]}
				</span>
				<div data-testid="widget-page-dots" className="ml-auto flex shrink-0 items-center gap-1.5">
					{PAGES.map((name, index) => (
						<button
							key={name}
							type="button"
							data-testid={`widget-page-dot-${index}`}
							aria-label={`${name} page`}
							aria-current={page === index ? "page" : undefined}
							onClick={() => goTo(index)}
							className={`h-[6px] rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${page === index ? "w-[16px] bg-foreground" : "w-[6px] bg-border"}`}
						/>
					))}
				</div>
				<div className="flex shrink-0 items-center">
					<button type="button" data-testid="widget-prev-page" aria-label="Previous page" onClick={() => goTo(page - 1)} className={GHOST}>
						‹
					</button>
					<button type="button" data-testid="widget-next-page" aria-label="Next page" onClick={() => goTo(page + 1)} className={GHOST}>
						›
					</button>
				</div>
			</div>

			<div
				ref={scroller}
				data-testid="widget-scroller"
				onScroll={syncFromScroll}
				className={`${styles.railScroller} w-full min-w-0 flex-1 min-h-0 overflow-x-auto overscroll-x-contain`}
			>
				<section data-testid="widget-page-study" aria-label="Study widgets" className={`${styles.widgetPage} h-full`}>
					<div data-testid="widget-readiness" className={`${TILE} ${styles.tileWide}`}>
						<span className={LABEL}>Readiness</span>
						<span className={`${VALUE} ${widgets.readiness == null ? MUTED : ""}`}>
							{formatPercent(widgets.readiness)}
						</span>
						{widgets.readiness != null && (
							<div className="mt-auto h-1.5 w-full rounded bg-accent">
								<div className="h-full rounded bg-foreground" style={{ width: `${widgets.readiness}%` }} />
							</div>
						)}
					</div>

					{widgets.cardsDue === null ? (
						<div data-testid="widget-flashcards" className={TILE}>{flashcards}</div>
					) : (
						<a
							data-testid="widget-flashcards"
							href={widgets.reviewHref ?? MAP_HREF}
							className={TILE}
						>
							{flashcards}
						</a>
					)}

					<div data-testid="widget-exam" className={TILE}>
						<span className={LABEL}>Next exam</span>
						<span className={`${VALUE} ${exam == null ? MUTED : ""}`}>{formatCountdown(exam?.days ?? null)}</span>
						{exam && <span className="mt-auto truncate text-[12px]">{exam.title}</span>}
						{exam && <span className={`truncate text-[11px] ${MUTED}`}>{exam.date}</span>}
					</div>

					<a
						data-testid="widget-map"
						href={MAP_HREF}
						aria-label="Open study map"
						className={`${TILE} ${styles.tileBig} p-0`}
					>
						<MiniMap />
						<span className={`${LABEL} pointer-events-none absolute left-3.5 top-3.5`}>Map</span>
						<span className={`${GHOST} pointer-events-none absolute right-2 top-2`} aria-hidden="true">
							↗
						</span>
					</a>

					<div data-testid="widget-continue" className={`${TILE} ${styles.tileWide}`}>
						<span className={LABEL}>Continue</span>
						{continued ? (
							<a
								href={`/subjects/${encodeURIComponent(continued.subjectId)}/read/${encodeURIComponent(continued.fileId)}?page=${continued.page}`}
								className="min-w-0 truncate text-[15px] font-semibold hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
							>
								{continued.name}
							</a>
						) : (
							<span className={`text-[15px] font-semibold ${MUTED}`}>—</span>
						)}
						{continued && (
							<div className="mt-auto flex items-center gap-2">
								<span className={`shrink-0 text-[11px] ${MUTED}`}>
									p. {continued.page} / {continued.pages}
								</span>
								<div className="h-1.5 min-w-0 flex-1 rounded bg-accent">
									<div
										className="h-full rounded bg-foreground"
										style={{ width: `${Math.round((continued.page / Math.max(1, continued.pages)) * 100)}%` }}
									/>
								</div>
							</div>
						)}
					</div>
				</section>

				<section data-testid="widget-page-more" aria-label="More widgets" className={`${styles.widgetPage} h-full`}>
					<div data-testid="widget-least-read" className={`${TILE} ${styles.tileWide}`}>
						<span className={LABEL}>Least read</span>
						{least ? (
							<>
								<span className="truncate text-[15px] font-semibold">{least.subject}</span>
								<div className="mt-auto flex items-center gap-2">
									<span className={`shrink-0 text-[11px] ${MUTED}`}>
										{least.read} / {least.total}
									</span>
									<div className="h-1.5 min-w-0 flex-1 rounded bg-accent">
										<div
											className="h-full rounded bg-foreground"
											style={{ width: `${Math.round((least.read / Math.max(1, least.total)) * 100)}%` }}
										/>
									</div>
								</div>
							</>
						) : (
							<span className={`text-[15px] font-semibold ${MUTED}`}>—</span>
						)}
					</div>

					<div data-testid="widget-date" className={`${TILE} items-center justify-center`}>
						<span className={LABEL}>{dateParts.weekday}</span>
						<span className="text-[44px] font-semibold leading-none">{dateParts.day}</span>
						<span className={`text-[12px] ${MUTED}`}>{dateParts.month}</span>
					</div>

					<FocusTile />

					<div
						data-testid="widget-decorative"
						aria-hidden="true"
						className={`${styles.tileTall} ${styles.decorative} border border-border rounded-xl bg-card min-w-0 min-h-0 p-0`}
					/>
				</section>
			</div>
		</div>
	);
}
