"use client";

/**
 * T74 — the right Today slot: two snap-scrolled pages of study widgets and
 * quieter "More" tiles. Every value comes from GET /api/today; a missing study
 * value renders `—` rather than an invented one. The focus timer is the only
 * local data state and never leaves this component. The current page is the
 * only persisted bit; T75 extends the same stored layout with an editor.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { formatCountdown, formatCount, formatDateTile, formatPercent, formatTimer } from "@/src/core";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_LAYOUT_STORAGE_KEY,
	WIDGET_PAGE_GUTTER,
	readWidgetLayout,
	widgetPageAfterDrag,
	widgetPageFromOffset,
	widgetScrollOffset,
	writeWidgetLayout,
	type WidgetLayoutState,
} from "@/src/core/today/widget-layout";
import { MiniMap } from "./mini-map";
import type { TodayWidgets } from "./types";
import styles from "./widget-rail.module.css";

/** CSS-module lookups are `string | undefined` under noUncheckedIndexedAccess. */
const DRAGGING = styles.dragging ?? "dragging";

const MAP_HREF = "/?view=map";
const FOCUS_START = 1500;
const PAGES = ["Study", "More"] as const;
/** Safety net for browsers that never fire `scrollend` after a programmatic scroll. */
const PENDING_SCROLL_FALLBACK_MS = 600;
const clampPage = (value: number): 0 | 1 => {
	const next = Number.isFinite(value) ? Math.round(value) : 0;
	return Math.min(PAGES.length - 1, Math.max(0, next)) as 0 | 1;
};

const GHOST =
	"flex h-[24px] w-[24px] items-center justify-center rounded-md text-muted-foreground cursor-pointer hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const TILE =
	"border border-border rounded-xl bg-card p-3.5 min-w-0 min-h-0 flex flex-col gap-1 hover:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const LABEL = "truncate text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground";
const VALUE = "truncate text-[24px] font-semibold leading-none";
const MUTED = "text-muted-foreground";

type Drag = { x: number; y: number; left: number; page: 0 | 1; armed: boolean; pointerId: number };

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
	const [page, setPage] = useState<0 | 1>(0);
	/** Authoritative page for the callbacks below (which must not re-subscribe on every render). */
	const pageRef = useRef(page);
	/** Non-null while a programmatic smooth scroll is in flight: the page it is heading to. */
	const pendingRef = useRef<number | null>(null);
	/** Timeout that finalises a pending scroll on browsers without `scrollend`. */
	const pendingTimeoutRef = useRef<number | null>(null);
	/** Last observed scroller width, so the observer only reacts to real width changes. */
	const widthRef = useRef(0);
	/** A mouse drag in progress; armed only once it passes the 8px/axis threshold. */
	const dragRef = useRef<Drag | null>(null);
	/** True only for the click that follows an armed drag, which must not reach a tile. */
	const swallowClickRef = useRef(false);
	/** The persisted page is restored once; the first render must not overwrite it. */
	const firstPersistRef = useRef(true);

	/** Move the scroller to a page. "auto" suppresses the stylesheet's smooth scroll. */
	const scrollToPage = useCallback((target: number, smooth: boolean): void => {
		const element = scroller.current;
		if (!element) return;
		const left = widgetScrollOffset(target, element.clientWidth, WIDGET_PAGE_GUTTER);
		if (smooth && typeof element.scrollTo === "function") {
			element.scrollTo({ left, behavior: "smooth" });
			return;
		}
		const previous = element.style.scrollBehavior;
		element.style.scrollBehavior = "auto";
		element.scrollLeft = left;
		element.style.scrollBehavior = previous;
	}, []);

	/** Apply whatever page the scroller is showing right now. */
	const applyDerivedPage = useCallback((): void => {
		const element = scroller.current;
		if (!element) return;
		const derived = clampPage(widgetPageFromOffset(element.scrollLeft, element.clientWidth, PAGES.length, WIDGET_PAGE_GUTTER));
		if (derived !== pageRef.current) {
			pageRef.current = derived;
			setPage(derived);
		}
	}, []);

	/** Drop the pending programmatic target and its safety timer. */
	const clearPending = useCallback((): void => {
		pendingRef.current = null;
		if (pendingTimeoutRef.current !== null) {
			window.clearTimeout(pendingTimeoutRef.current);
			pendingTimeoutRef.current = null;
		}
	}, []);

	/** The definitive end of any scroll: user input overrides a pending target. */
	const finishScroll = useCallback((): void => {
		clearPending();
		applyDerivedPage();
	}, [applyDerivedPage, clearPending]);

	/** Re-derive the page from the live scroll position, but not mid-animation. */
	const syncFromScroll = useCallback((): void => {
		const element = scroller.current;
		if (!element) return;
		const derived = clampPage(widgetPageFromOffset(element.scrollLeft, element.clientWidth, PAGES.length, WIDGET_PAGE_GUTTER));
		if (pendingRef.current !== null) {
			// Ignore the in-between smooth-scroll frames so the name, dots and arrows
			// cannot flash back to the previous page; a swipe still wins at scrollend.
			if (derived !== pendingRef.current) return;
			clearPending();
		}
		applyDerivedPage();
	}, [applyDerivedPage, clearPending]);

	const goTo = useCallback((next: number): void => {
		const target = clampPage(next);
		clearPending(); // a new command supersedes any scroll still in flight
		if (target !== pageRef.current) {
			pendingRef.current = target;
			// Browsers without `scrollend` still settle here when a swipe takes over.
			pendingTimeoutRef.current = window.setTimeout(finishScroll, PENDING_SCROLL_FALLBACK_MS);
		}
		pageRef.current = target;
		setPage(target);
		scrollToPage(target, true);
	}, [clearPending, finishScroll, scrollToPage]);

	const clearDrag = useCallback((swallowClick: boolean): void => {
		dragRef.current = null;
		scroller.current?.classList.remove(DRAGGING);
		if (swallowClick) {
			swallowClickRef.current = true;
			// `click` is dispatched after `pointerup` but before a 0ms timer.
			window.setTimeout(() => { swallowClickRef.current = false; }, 0);
		}
	}, []);

	/** Finish an armed drag: release capture, restore the tiles and snap. */
	const finishDrag = useCallback((pointerId: number, clientX?: number): void => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== pointerId) return;
		const element = scroller.current;
		if (element?.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
		const armed = drag.armed;
		clearDrag(armed);
		if (!armed || !element) return;
		// With a clientX, flip from the press point; otherwise snap to the page already shown.
		const target = clientX === undefined
			? widgetPageFromOffset(element.scrollLeft, element.clientWidth, PAGES.length, WIDGET_PAGE_GUTTER)
			: widgetPageAfterDrag(drag.page, clientX - drag.x);
		goTo(target);
	}, [clearDrag, goTo]);

	/** An interrupted drag (blur, pointercancel) lands on the page already shown. */
	const snapToCurrent = useCallback((): void => {
		const drag = dragRef.current;
		if (drag) finishDrag(drag.pointerId);
	}, [finishDrag]);

	// Restore the persisted page before the observer can reinterpret a stale
	// pixel offset, and land it instantly rather than animating on every load.
	useEffect(() => {
		let restored: 0 | 1 = 0;
		try {
			if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
				restored = readWidgetLayout(window.localStorage.getItem(WIDGET_LAYOUT_STORAGE_KEY)).page;
			}
		} catch {
			restored = 0;
		}
		pageRef.current = restored;
		setPage(restored);
		const element = scroller.current;
		if (element) {
			widthRef.current = element.clientWidth;
			scrollToPage(restored, false);
		}
	}, [scrollToPage]);

	// T74 persists only the page; T75 writes the rest of this same state.
	useEffect(() => {
		if (firstPersistRef.current) {
			firstPersistRef.current = false;
			return;
		}
		try {
			if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
			const state: WidgetLayoutState = { ...DEFAULT_WIDGET_LAYOUT, page };
			window.localStorage.setItem(WIDGET_LAYOUT_STORAGE_KEY, writeWidgetLayout(state));
		} catch {
			// Corrupt or unavailable storage must never blank the rail.
		}
	}, [page]);

	// Keep the *page*, not the pixel offset, when the rail is resized. Reapply
	// page*(clientWidth+gutter) with smooth scrolling suppressed so a wider rail
	// cannot resolve the old scrollLeft to page 1 while the header still says "More".
	useEffect(() => {
		const element = scroller.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		widthRef.current = element.clientWidth;
		const observer = new ResizeObserver(() => {
			const width = element.clientWidth;
			if (!width || width === widthRef.current) return;
			widthRef.current = width;
			clearPending(); // the correction lands instantly at the target
			scrollToPage(pageRef.current, false);
			syncFromScroll();
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [clearPending, scrollToPage, syncFromScroll]);

	// `scrollend` is the definitive end of a programmatic or user scroll: it
	// always clears the pending target and applies the final derived page, so a
	// swipe can take over from a dot/arrow/keyboard animation.
	useEffect(() => {
		const element = scroller.current;
		if (!element) return;
		element.addEventListener("scrollend", finishScroll);
		return () => element.removeEventListener("scrollend", finishScroll);
	}, [finishScroll]);

	// Pointer capture normally delivers pointerup to the scroller even when the
	// mouse is released elsewhere; these window listeners cover browsers that
	// drop the capture, so a drag can never stay armed and snap-less.
	useEffect(() => {
		const finishUp = (event: PointerEvent): void => {
			const drag = dragRef.current;
			if (drag && drag.pointerId === event.pointerId) finishDrag(drag.pointerId, event.clientX);
		};
		const finishCancel = (event: PointerEvent): void => {
			const drag = dragRef.current;
			if (drag && drag.pointerId === event.pointerId) finishDrag(drag.pointerId);
		};
		window.addEventListener("pointerup", finishUp);
		window.addEventListener("pointercancel", finishCancel);
		return () => {
			window.removeEventListener("pointerup", finishUp);
			window.removeEventListener("pointercancel", finishCancel);
		};
	}, [finishDrag]);

	useEffect(() => {
		window.addEventListener("blur", snapToCurrent);
		return () => window.removeEventListener("blur", snapToCurrent);
	}, [snapToCurrent]);

	useEffect(() => () => {
		if (pendingTimeoutRef.current !== null) window.clearTimeout(pendingTimeoutRef.current);
	}, []);

	const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		const element = scroller.current;
		// Stale state from a pointer released off the rail must not leave snapping
		// disabled, pointer-events suppressed or a grabbing cursor behind.
		if (element) {
			element.classList.remove(DRAGGING);
			const stale = dragRef.current;
			if (stale && element.hasPointerCapture(stale.pointerId)) element.releasePointerCapture(stale.pointerId);
			dragRef.current = null;
		}
		// Touch/trackpad keep their native snap-scroll; this is a mouse-only drag.
		if (event.pointerType !== "mouse" || event.button !== 0) return;
		const target = event.target;
		if (target instanceof Element && target.closest("input,textarea,button,a,select,[data-widget-badge]")) return;
		if (!element) return;
		swallowClickRef.current = false;
		try {
			// Capture keeps subsequent moves and the final pointerup on the scroller
			// even when the mouse is released over the header or another card.
			element.setPointerCapture(event.pointerId);
		} catch {
			// If capture is unavailable the window fallback still ends the drag.
		}
		dragRef.current = {
			x: event.clientX,
			y: event.clientY,
			left: element.scrollLeft,
			page: pageRef.current,
			armed: false,
			pointerId: event.pointerId,
		};
	};

	const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		const element = scroller.current;
		if (!drag || drag.pointerId !== event.pointerId || !element || !(event.buttons & 1)) return;
		const dx = event.clientX - drag.x;
		const dy = event.clientY - drag.y;
		if (!drag.armed) {
			if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return;
			drag.armed = true;
			element.classList.add(DRAGGING);
		}
		event.preventDefault();
		element.scrollLeft = drag.left - dx;
	};

	const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
		finishDrag(event.pointerId, event.clientX);
	};

	const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
		finishDrag(event.pointerId);
	};

	const onClickCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
		if (!swallowClickRef.current) return;
		swallowClickRef.current = false;
		event.preventDefault();
		event.stopPropagation();
	};

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
		const target = event.target;
		if (target instanceof Element && target.closest("input,textarea,select,[contenteditable='true']")) return;
		event.preventDefault();
		goTo(pageRef.current + (event.key === "ArrowRight" ? 1 : -1));
	};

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
				<div data-testid="widget-page-dots" className="flex flex-1 items-center justify-center gap-1.5">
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
				tabIndex={0}
				aria-label="Widget pages"
				onScroll={syncFromScroll}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerCancel}
				onClickCapture={onClickCapture}
				onKeyDown={onKeyDown}
				className={`${styles.railScroller} w-full min-w-0 flex-1 min-h-0`}
			>
				<section data-testid="widget-page-study" aria-label="Study widgets" className={`${styles.page} h-full`}>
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

				<section data-testid="widget-page-more" aria-label="More widgets" className={`${styles.page} h-full`}>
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
