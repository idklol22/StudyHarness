"use client";

/**
 * T74 — the right Today slot: two snap-scrolled pages of study widgets and
 * quieter "More" tiles. Every value comes from GET /api/today; a missing study
 * value renders `—` rather than an invented one. The Map tile points at /subjects.
 * Edit mode: badges, an inline picker, tile reorder/resize and per-page moves.
 * All pure layout decisions live in src/core/today/widget-layout.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import {
	formatCountdown,
	formatCount,
	formatDateTile,
	formatPercent,
	formatTimer,
	isSafePictureName,
	nameFromPictureWidgetId,
	pictureLabel,
	pictureSizeFromAspect,
	pictureWidgetId,
} from "@/src/core";
import {
	DEFAULT_WIDGET_LAYOUT,
	WIDGET_LAYOUT_STORAGE_KEY,
	WIDGET_PAGE_GUTTER,
	activeWidgetPages,
	readWidgetLayout,
	registerPictureWidgets,
	widgetAllowedSizes,
	widgetLayoutReducer,
	widgetMetas,
	widgetPageAfterDrag,
	widgetPageFromOffset,
	widgetScrollOffset,
	widgetSize,
	writeWidgetLayout,
	type PageId,
	type WidgetId,
	type WidgetLayoutAction,
	type WidgetLayoutState,
	type WidgetMeta,
	type WidgetSize,
} from "@/src/core/today/widget-layout";
import { MiniMap } from "./mini-map";
import { CloudsWidget } from "./widgets/clouds-widget";
import { DinoWidget } from "./widgets/dino-widget";
import { NotesWidget } from "./widgets/notes-widget";
import { PondWidget } from "./widgets/pond-widget";
import { RainWidget } from "./widgets/rain-widget";
import { SwirlWidget } from "./widgets/swirl-widget";
import { cssVar, parseCssColor, type Rgb } from "./widgets/shared";
import type { TodayWidgets } from "./types";
import styles from "./widget-rail.module.css";

/** CSS-module lookups are `string | undefined` under noUncheckedIndexedAccess. */
const DRAGGING = styles.dragging ?? "dragging";

const MAP_HREF = "/subjects";
const FOCUS_START = 1500;
const PAGES = ["Study", "More"] as const;
const PAGE_IDS: readonly PageId[] = ["study", "more"];
/** Safety net for browsers that never fire `scrollend` after a programmatic scroll. */
const PENDING_SCROLL_FALLBACK_MS = 600;
const clampPage = (value: number): 0 | 1 => {
	const next = Number.isFinite(value) ? Math.round(value) : 0;
	return Math.min(PAGES.length - 1, Math.max(0, next)) as 0 | 1;
};

const GHOST =
	"flex h-[24px] w-[24px] items-center justify-center rounded-md text-muted-foreground cursor-pointer hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const TILE =
	`${styles.tile} p-4 min-w-0 min-h-0 flex flex-col gap-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`;
const LABEL = "truncate text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground";
const VALUE = "truncate text-[24px] font-semibold leading-none";
const MUTED = "text-muted-foreground";

/** A finished focus timer starts a fresh session; a paused one resumes. */
export function focusStartSeconds(seconds: number): number {
	return seconds > 0 ? seconds : FOCUS_START;
}

/** Edit-mode thresholds: a long press, a tile drag and the corner resize. */
const LONG_PRESS_MS = 550;
const LONG_PRESS_MOVE = 3;
const DRAG_THRESHOLD = 6;
const RESIZE_COL_SPLIT = 1.3;
const RESIZE_WIDE_MAX_ROWS = 1.45;
const RESIZE_BIG_MAX_ROWS = 2.7;
const GRID_GAP = 8;

const SIZE_LABEL: Record<WidgetSize, string> = { sq: "1×1", wide: "2×1", big: "2×2" };
const SIZE_ORDER: readonly WidgetSize[] = ["sq", "wide", "big"];
const TILE_CLASS: Partial<Record<WidgetId, string>> = {
	map: "p-0",
	date: "items-center justify-center",
	pond: "p-0",
	swirl: "p-0",
	clouds: "p-0",
	dino: "p-0",
	notes: "p-0",
	rain: "p-0",
};

type Drag = { x: number; y: number; left: number; page: 0 | 1; armed: boolean; pointerId: number };
type LongPress = { pointerId: number; x: number; y: number; timer: number; fired: boolean };
type TileDrag = { id: WidgetId; page: PageId; x: number; y: number; pointerId: number; armed: boolean };
type DropTarget = { kind: "tile"; id: WidgetId; page: PageId } | { kind: "page"; page: PageId };
type ResizeDrag = {
	id: WidgetId;
	pointerId: number;
	gridLeft: number;
	col: number;
	tileTop: number;
	allowed: readonly WidgetSize[];
	fallback: WidgetSize;
	element: HTMLElement | null;
};

function isGestureTarget(target: EventTarget | null, selector: string): boolean {
	return target instanceof Element && typeof target.closest === "function" && !!target.closest(selector);
}

/** Nearest allowed size, rounding down when a widget cannot use the raw size. */
function clampAllowedSize(size: WidgetSize, allowed: readonly WidgetSize[], fallback: WidgetSize): WidgetSize {
	if (allowed.includes(size)) return size;
	const index = SIZE_ORDER.indexOf(size);
	for (let i = index; i >= 0; i -= 1) {
		const candidate = SIZE_ORDER[i];
		if (candidate && allowed.includes(candidate)) return candidate;
	}
	return allowed[0] ?? fallback;
}

/** The pointer-to-tile-size rule: one column is square, two decide rows. */
function sizeFromResize(x: number, y: number, resize: ResizeDrag): WidgetSize {
	if (!Number.isFinite(resize.col) || resize.col <= 0) return resize.fallback;
	const cols = x - resize.gridLeft > RESIZE_COL_SPLIT * resize.col ? 2 : 1;
	const rows = (y - resize.tileTop) / resize.col;
	const raw: WidgetSize = cols === 1
		? "sq"
		: rows < RESIZE_WIDE_MAX_ROWS
			? "wide"
			: rows < RESIZE_BIG_MAX_ROWS
				? "big"
				: "big";
	return clampAllowedSize(raw, resize.allowed, resize.fallback);
}

function releasePointerCapture(resize: ResizeDrag): void {
	const element = resize.element;
	if (!element || typeof element.releasePointerCapture !== "function") return;
	try {
		if (typeof element.hasPointerCapture !== "function" || element.hasPointerCapture(resize.pointerId)) {
			element.releasePointerCapture(resize.pointerId);
		}
	} catch {
		// A stale capture must never stop the editor from committing.
	}
}

function dropTargetFromElement(element: Element | null): DropTarget | null {
	if (!element || typeof element.closest !== "function") return null;
	const dot = element.closest("[data-widget-page-dot]");
	if (dot) return { kind: "page", page: dot.getAttribute("data-widget-page-dot") === "1" ? "more" : "study" };
	const tile = element.closest("[data-widget-id]");
	if (tile) {
		return {
			kind: "tile",
			id: tile.getAttribute("data-widget-id") as WidgetId,
			page: (tile.getAttribute("data-widget-page") as PageId) ?? "study",
		};
	}
	const section = element.closest("[data-widget-page]");
	if (section) return { kind: "page", page: (section.getAttribute("data-widget-page") as PageId) ?? "study" };
	return null;
}

/**
 * The ghost must not intercept its own drop; read the element underneath it.
 * A headless DOM may have no `elementFromPoint`, so the event target is a fallback.
 */
function dropTargetFromPoint(x: number, y: number, target?: EventTarget | null): DropTarget | null {
	const underneath = typeof document !== "undefined" && typeof document.elementFromPoint === "function"
		? document.elementFromPoint(x, y)
		: null;
	return dropTargetFromElement(underneath) ?? dropTargetFromElement(target instanceof Element ? target : null);
}

/* T118 — picture tiles served from <data>/widgets. */
const PICTURE_TINT_PREFIX = "lh.widget.picTint.";
const PICTURE_BG_FALLBACK: Rgb = [5, 5, 5];
const PICTURE_FG_FALLBACK: Rgb = [242, 242, 242];

/** SVG ids cannot contain spaces, dots or path punctuation from file names.
 *  The FNV-1a suffix hashes the full name so `a b.png` and `a-b.png`, which
 *  share the same sanitised stem, still get distinct filter ids. */
function pictureFilterId(name: string): string {
	let hash = 2166136261;
	for (let i = 0; i < name.length; i += 1) {
		hash = Math.imul(hash ^ name.charCodeAt(i), 16777619);
	}
	const suffix = (hash >>> 0).toString(36);
	return `lh-pic-${name.replace(/[^a-zA-Z0-9_-]/g, "-")}-${suffix}`;
}

/** Read the two theme stops for the duotone filter, with numeric fallbacks. */
function pictureColors(): { bg: Rgb; fg: Rgb } {
	return {
		bg: parseCssColor(cssVar("--background", ""), PICTURE_BG_FALLBACK),
		fg: parseCssColor(cssVar("--foreground", ""), PICTURE_FG_FALLBACK),
	};
}

function PictureTile({ name, label, editing, onAspect }: {
	name: string;
	label: string;
	editing: boolean;
	onAspect: (name: string, w: number, h: number) => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	const aspectRef = useRef(onAspect);
	aspectRef.current = onAspect;
	const [src, setSrc] = useState<string | null>(null);
	const [broken, setBroken] = useState(false);
	const [tint, setTint] = useState<boolean>(() => {
		try {
			return typeof window !== "undefined" && typeof window.localStorage !== "undefined"
				&& window.localStorage.getItem(PICTURE_TINT_PREFIX + name) === "1";
		} catch {
			return false;
		}
	});
	const [colors, setColors] = useState(pictureColors);

	const url = `/api/today/widget-pictures/${encodeURIComponent(name)}`;
	// The src is assigned only once the tile becomes visible: a GIF off-page is
	// never fetched. Afterwards the observer stops watching this tile.
	useEffect(() => {
		setSrc(null);
		setBroken(false);
		const element = host.current;
		if (!element) return;
		if (typeof IntersectionObserver === "undefined") {
			setSrc(url);
			return;
		}
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => entry.isIntersecting)) {
				setSrc(url);
				observer.disconnect();
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [url]);

	// Theme changes swap the token values on <html>; re-read both stops so the
	// duotone follows the active theme without a page reload.
	useEffect(() => {
		if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(() => setColors(pictureColors()));
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
		return () => observer.disconnect();
	}, []);

	const toggleTint = (): void => {
		setTint((current) => {
			const next = !current;
			try {
				window.localStorage.setItem(PICTURE_TINT_PREFIX + name, next ? "1" : "0");
			} catch {
				// Private browsing / denied storage never blocks the toggle.
			}
			return next;
		});
	};

	const filterId = pictureFilterId(name);
	const tableValues = `${colors.bg[0] / 255} ${colors.fg[0] / 255}`;
	return (
		<div ref={host} className={styles.picture ?? ""}>
			{src && !broken ? (
				<img
					src={src}
					alt=""
					loading="lazy"
					className={styles.pictureImg ?? ""}
					style={tint ? { filter: `url(#${filterId})` } : undefined}
					onError={() => setBroken(true)}
					onLoad={(event) => {
						const img = event.currentTarget;
						if (img.naturalWidth > 0 && img.naturalHeight > 0) {
							aspectRef.current(name, img.naturalWidth, img.naturalHeight);
						}
					}}
				/>
			) : (
				<span className={styles.pictureFallback ?? ""}>—</span>
			)}
			<span className={styles.pictureLabel ?? ""}>{label}</span>
			{!editing && (
				<button
					type="button"
					className={`${styles.badge ?? ""} ${styles.tintButton ?? ""}`}
					aria-label={`Tint ${name} to theme`}
					aria-pressed={tint}
					onClick={toggleTint}
				>
					{tint ? "◐" : "◑"}
				</button>
			)}
			{tint && (
				<svg aria-hidden="true" width={0} height={0}>
					<filter id={filterId}>
						<feColorMatrix
							type="matrix"
							values="0.3 0.59 0.11 0 0  0.3 0.59 0.11 0 0  0.3 0.59 0.11 0 0  0 0 0 1 0"
						/>
						<feComponentTransfer>
							<feFuncR type="table" tableValues={tableValues} />
							<feFuncG type="table" tableValues={tableValues} />
							<feFuncB type="table" tableValues={tableValues} />
						</feComponentTransfer>
					</filter>
				</svg>
			)}
		</div>
	);
}

function FocusTile() {
	const [seconds, setSeconds] = useState(FOCUS_START);
	const [running, setRunning] = useState(false);
	const deadlineRef = useRef(0);

	// Poll a wall-clock deadline instead of counting ticks: background tabs
	// throttle intervals, and tick-counting drifted the timer badly.
	useEffect(() => {
		if (!running) return;
		const tick = (): void => setSeconds(Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000)));
		tick();
		// T166: the tile shows seconds only. One render per displayed second,
		// aligned to the wall clock, instead of four renders per second.
		let id = window.setTimeout(() => {
			tick();
			id = window.setInterval(tick, 1000);
		}, 1000 - (Date.now() % 1000));
		return () => { window.clearTimeout(id); window.clearInterval(id); };
	}, [running]);

	useEffect(() => {
		if (running && seconds === 0) setRunning(false);
	}, [running, seconds]);

	return (
		<div className="min-w-0 min-h-0 flex flex-col gap-1">
			<span className={LABEL}>Focus</span>
			<span data-testid="focus-timer" role="timer" aria-live="off" className="text-[28px] font-semibold leading-none tabular-nums">
				{formatTimer(seconds)}
			</span>
			<div className="mt-auto flex items-center gap-2">
				<button
					type="button"
					data-testid="focus-toggle"
					aria-label={running ? "Pause focus timer" : "Start focus timer"}
					onClick={() => {
						if (running) { setRunning(false); return; }
						// At 00:00 Start is a fresh session, not a dead button.
						const remaining = focusStartSeconds(seconds);
						if (remaining !== seconds) setSeconds(remaining);
						deadlineRef.current = Date.now() + remaining * 1000;
						setRunning(true);
					}}
					className={`${GHOST} w-auto min-w-[24px] px-1 text-[10px] font-semibold`}
				>
					{running ? "Pause" : "Start"}
				</button>
				<button
					type="button"
					data-testid="focus-reset"
					onClick={() => { setRunning(false); deadlineRef.current = 0; setSeconds(FOCUS_START); }}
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
	const [layout, setLayout] = useState<WidgetLayoutState>(() => ({
		page: DEFAULT_WIDGET_LAYOUT.page,
		pages: {
			study: [...DEFAULT_WIDGET_LAYOUT.pages.study],
			more: [...DEFAULT_WIDGET_LAYOUT.pages.more],
		},
		hidden: [...DEFAULT_WIDGET_LAYOUT.hidden],
		sizes: { ...DEFAULT_WIDGET_LAYOUT.sizes },
	}));
	const page = layout.page;
	/** Authoritative page for the callbacks below (which must not re-subscribe on every render). */
	const pageRef = useRef(page);
	const layoutRef = useRef(layout);
	layoutRef.current = layout;
	const [editing, setEditing] = useState(false);
	const editingRef = useRef(false);
	editingRef.current = editing;
	const [pickerPage, setPickerPage] = useState<PageId | null>(null);
	const pickerRef = useRef<HTMLDivElement | null>(null);
	const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);
	/** One close path so focus always returns to the trigger that opened it. */
	const closePicker = useCallback(() => {
		setPickerPage(null);
		pickerTriggerRef.current?.focus();
	}, []);
	const [previewSizes, setPreviewSizes] = useState<Partial<Record<WidgetId, WidgetSize>>>({});
	const [ghost, setGhost] = useState<{ id: WidgetId; x: number; y: number } | null>(null);
	const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
	/** Non-null while a programmatic smooth scroll is in flight: the page it is heading to. */
	const pendingRef = useRef<number | null>(null);
	/** Timeout that finalises a pending scroll on browsers without `scrollend`. */
	const pendingTimeoutRef = useRef<number | null>(null);
	/** Last observed scroller width, so the observer only reacts to real width changes. */
	const widthRef = useRef(0);
	/** A mouse page-drag in progress; armed only once it passes the 8px/axis threshold. */
	const dragRef = useRef<Drag | null>(null);
	/** True only for the click that follows an armed drag, which must not reach a tile. */
	const swallowClickRef = useRef(false);
	/** The persisted state is restored once; the first render must not overwrite it. */
	const firstPersistRef = useRef(true);
	const longPressRef = useRef<LongPress | null>(null);
	const tileDragRef = useRef<TileDrag | null>(null);
	const resizeRef = useRef<ResizeDrag | null>(null);
	/** Blocks the click synthesized by a pointer resize from the keyboard handler. */
	const resizeClickGuardRef = useRef(false);

	const activePages = useMemo(() => activeWidgetPages(layout, editing), [layout, editing]);
	const sizesForRender: Partial<Record<WidgetId, WidgetSize>> = { ...layout.sizes, ...previewSizes };

	const dispatch = useCallback((action: WidgetLayoutAction): void => {
		setLayout((current) => widgetLayoutReducer(current, action));
	}, []);

	const swallowClick = useCallback((): void => {
		swallowClickRef.current = true;
		// `click` is dispatched after `pointerup` but before a 0ms timer.
		window.setTimeout(() => { swallowClickRef.current = false; }, 0);
	}, []);

	/** A pointer resize is committed on pointerup; its trailing click must not
	    also cycle the size through the grip's keyboard activation handler. */
	const swallowResizeClick = useCallback((): void => {
		resizeClickGuardRef.current = true;
		window.setTimeout(() => { resizeClickGuardRef.current = false; }, 0);
	}, []);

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

	/** Persist the page only; scrolling itself never changes the layout order. */
	const commitPage = useCallback((next: number): void => {
		const target = clampPage(next);
		pageRef.current = target;
		dispatch({ type: "setPage", page: target });
	}, [dispatch]);

	const pageAllowed = useCallback((target: number): boolean => {
		const active = activeWidgetPages(layoutRef.current, editingRef.current);
		const allowed = active.length > 0 ? active : PAGE_IDS;
		return allowed.includes(target === 0 ? "study" : "more");
	}, []);

	/** Apply whatever page the scroller is showing right now. */
	const applyDerivedPage = useCallback((): void => {
		const element = scroller.current;
		if (!element) return;
		const derived = clampPage(widgetPageFromOffset(element.scrollLeft, element.clientWidth, PAGES.length, WIDGET_PAGE_GUTTER));
		if (derived !== pageRef.current) commitPage(derived);
	}, [commitPage]);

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

	/** Set the page and land the scroller there; hidden pages cannot be selected. */
	const setPageState = useCallback((target: number, smooth = true): void => {
		const next = clampPage(target);
		if (!pageAllowed(next)) return;
		commitPage(next);
		scrollToPage(next, smooth);
	}, [commitPage, pageAllowed, scrollToPage]);

	const goTo = useCallback((next: number): void => {
		const target = clampPage(next);
		if (!pageAllowed(target)) return;
		if (target !== pageRef.current) closePicker();
		clearPending(); // a new command supersedes any scroll still in flight
		if (target !== pageRef.current) {
			pendingRef.current = target;
			// Browsers without `scrollend` still settle here when a swipe takes over.
			pendingTimeoutRef.current = window.setTimeout(finishScroll, PENDING_SCROLL_FALLBACK_MS);
		}
		pageRef.current = target;
		commitPage(target);
		scrollToPage(target, true);
	}, [clearPending, closePicker, commitPage, finishScroll, pageAllowed, scrollToPage]);

	const clearDrag = useCallback((swallow: boolean): void => {
		dragRef.current = null;
		scroller.current?.classList.remove(DRAGGING);
		if (swallow) swallowClick();
	}, [swallowClick]);

	/** Finish an armed page drag: release capture, restore the tiles and snap. */
	const finishDrag = useCallback((pointerId: number, clientX?: number): void => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== pointerId) return;
		const element = scroller.current;
		if (element?.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
		const armed = drag.armed;
		clearDrag(armed);
		if (!armed || !element) return;
		// With a clientX, flip from the press point; otherwise snap to the page already shown.
		const target = clientX === undefined
			? widgetPageFromOffset(element.scrollLeft, element.clientWidth, PAGES.length, WIDGET_PAGE_GUTTER)
			: widgetPageAfterDrag(drag.page, clientX - drag.x);
		goTo(target);
	}, [clearDrag, goTo]);

	/** An interrupted page drag (blur, pointercancel) lands on the page already shown. */
	const snapToCurrent = useCallback((): void => {
		const drag = dragRef.current;
		if (drag) finishDrag(drag.pointerId);
	}, [finishDrag]);

	const cancelLongPress = useCallback((swallow: boolean): boolean => {
		const press = longPressRef.current;
		if (!press) return false;
		if (press.timer) window.clearTimeout(press.timer);
		longPressRef.current = null;
		if (swallow && press.fired) swallowClick();
		return press.fired;
	}, [swallowClick]);

	const enterEdit = useCallback((): void => {
		// A long-press timer armed before this transition must not fire afterwards
		// and re-enter edit mode. A press that already fired is kept until pointerup
		// so its trailing click (e.g. on the map link) is still swallowed.
		const press = longPressRef.current;
		if (press && !press.fired) {
			if (press.timer) window.clearTimeout(press.timer);
			longPressRef.current = null;
		}
		setPickerPage(null);
		editingRef.current = true;
		setEditing(true);
	}, []);

	const exitEdit = useCallback((): void => {
		// Leaving edit mode drops any pending long press entirely; there is no
		// click left to swallow once the editor is gone.
		const press = longPressRef.current;
		if (press) {
			if (press.timer) window.clearTimeout(press.timer);
			longPressRef.current = null;
		}
		setPickerPage(null);
		tileDragRef.current = null;
		resizeRef.current = null;
		setPreviewSizes({});
		setGhost(null);
		setDropTarget(null);
		editingRef.current = false;
		setEditing(false);
	}, []);

	const cancelTileDrag = useCallback((): void => {
		tileDragRef.current = null;
		setGhost(null);
		setDropTarget(null);
	}, []);

	const clearPreview = useCallback((id: WidgetId): void => {
		setPreviewSizes((previous) => {
			if (!(id in previous)) return previous;
			const next = { ...previous };
			delete next[id];
			return next;
		});
	}, []);

	// Restore the whole persisted layout before the observer can reinterpret a
	// stale pixel offset, and land it instantly rather than animating on every load.
	useEffect(() => {
		let restored: WidgetLayoutState = {
			page: DEFAULT_WIDGET_LAYOUT.page,
			pages: {
				study: [...DEFAULT_WIDGET_LAYOUT.pages.study],
				more: [...DEFAULT_WIDGET_LAYOUT.pages.more],
			},
			hidden: [...DEFAULT_WIDGET_LAYOUT.hidden],
			sizes: { ...DEFAULT_WIDGET_LAYOUT.sizes },
		};
		try {
			if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
				restored = readWidgetLayout(window.localStorage.getItem(WIDGET_LAYOUT_STORAGE_KEY));
			}
		} catch {
			// Denied storage still leaves the in-memory layout usable.
		}
		layoutRef.current = restored;
		setLayout(restored);
		pageRef.current = restored.page;
		const element = scroller.current;
		if (element) {
			widthRef.current = element.clientWidth;
			scrollToPage(restored.page, false);
		}
	}, [scrollToPage]);

	// Every reducer change is persisted: pages, hidden ids and sizes together.
	useEffect(() => {
		if (firstPersistRef.current) {
			firstPersistRef.current = false;
			return;
		}
		try {
			if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
			window.localStorage.setItem(WIDGET_LAYOUT_STORAGE_KEY, writeWidgetLayout(layout));
		} catch {
			// Corrupt or unavailable storage must never blank the rail.
		}
	}, [layout]);

	// T118 — one list request on mount. Registering the metas makes pictures
	// appear in Edit → Add on More; canonicalLayout then keeps each id exactly
	// once, hiding the new ones without touching any persisted choice. A failed
	// or empty fetch is indistinguishable: simply no picture tiles.
	useEffect(() => {
		let alive = true;
		const load = async (): Promise<void> => {
			try {
				if (typeof fetch !== "function") return;
				const response = await fetch("/api/today/widget-pictures", { cache: "no-store" });
				if (!response.ok) return;
				const body = await response.json() as { pictures?: unknown };
				if (!alive || !Array.isArray(body.pictures)) return;
				const names = body.pictures.filter((name): name is string => typeof name === "string" && isSafePictureName(name));
				const metas: WidgetMeta[] = names.map((name) => ({
					id: pictureWidgetId(name) as WidgetId,
					label: pictureLabel(name),
					preview: "Picture: " + name,
					allowedSizes: ["sq", "wide", "big"],
					defaultSize: "sq",
					defaultPage: "more",
					testId: "widget-pic:" + name,
				}));
				registerPictureWidgets(metas);
				// Canonicalise through a no-op action so newly registered ids are
				// added to hidden, while old stored layouts keep their pic choices.
				setLayout((current) => widgetLayoutReducer(current, { type: "setPage", page: current.page }));
			} catch {
				// Never surface a fetch/parse failure as an error tile.
			}
		};
		void load();
		return () => { alive = false; };
	}, []);

	/**
	 * The image's natural aspect is the first-load size hint. An explicit
	 * stored size always wins; otherwise the aspect overrides the sq default.
	 */
	const onPictureAspect = useCallback((name: string, w: number, h: number): void => {
		const id = pictureWidgetId(name) as WidgetId;
		const size = pictureSizeFromAspect(w, h);
		const meta = widgetMetas().find((entry) => entry.id === id);
		if (meta && meta.defaultSize !== size) registerPictureWidgets([{ ...meta, defaultSize: size }]);
		setLayout((current) => {
			// An explicit stored size always wins. Otherwise write the hint as a
			// CONCRETE size: reading it back from the just-mutated registry
			// would make `widgetSize` already equal `size` and return `current`,
			// so React would bail out and the tile would stay square until an
			// unrelated re-render.
			if (current.sizes[id] !== undefined) return current;
			return widgetLayoutReducer(current, { type: "resize", id, size });
		});
	}, []);

	// A page emptied by the editor is hidden outside edit mode; clamp to the
	// last visible page and persist that choice through the same reducer.
	useEffect(() => {
		const visible = activePages.length > 0 ? activePages : PAGE_IDS;
		const current: PageId = page === 0 ? "study" : "more";
		if (!visible.includes(current)) {
			const last = visible[visible.length - 1] ?? "study";
			setPageState(last === "study" ? 0 : 1, false);
		}
	}, [activePages, page, setPageState]);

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
	// drop the capture, and drive long press, tile reorder and corner resize.
	useEffect(() => {
		const onMove = (event: PointerEvent): void => {
			const press = longPressRef.current;
			if (press && press.pointerId === event.pointerId &&
				Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_MOVE) {
				cancelLongPress(false);
			}
			const resize = resizeRef.current;
			if (resize && resize.pointerId === event.pointerId &&
				(typeof event.buttons !== "number" || (event.buttons & 1) !== 0)) {
				const next = sizeFromResize(event.clientX, event.clientY, resize);
				setPreviewSizes((previous) => previous[resize.id] === next ? previous : { ...previous, [resize.id]: next });
			}
			const tile = tileDragRef.current;
			if (!tile || tile.pointerId !== event.pointerId) return;
			if (typeof event.buttons === "number" && (event.buttons & 1) === 0) return;
			if (!tile.armed && Math.hypot(event.clientX - tile.x, event.clientY - tile.y) <= DRAG_THRESHOLD) return;
			tile.armed = true;
			setGhost({ id: tile.id, x: event.clientX, y: event.clientY });
			setDropTarget(dropTargetFromPoint(event.clientX, event.clientY, event.target));
		};
		const onUp = (event: PointerEvent): void => {
			cancelLongPress(true);
			const resize = resizeRef.current;
			if (resize && resize.pointerId === event.pointerId) {
				const size = sizeFromResize(event.clientX, event.clientY, resize);
				resizeRef.current = null;
				releasePointerCapture(resize);
				clearPreview(resize.id);
				dispatch({ type: "resize", id: resize.id, size });
				swallowClick();
				swallowResizeClick();
			}
			const tile = tileDragRef.current;
			if (tile && tile.pointerId === event.pointerId) {
				tileDragRef.current = null;
				const target = dropTargetFromPoint(event.clientX, event.clientY, event.target);
				if (tile.armed && target) {
					if (target.kind === "tile") {
						if (target.id !== tile.id) dispatch({ type: "reorder", id: tile.id, page: target.page, before: target.id });
					} else {
						dispatch({ type: "movePage", id: tile.id, page: target.page });
					}
					swallowClick();
				}
				setGhost(null);
				setDropTarget(null);
			}
			const pager = dragRef.current;
			if (pager && pager.pointerId === event.pointerId) finishDrag(pager.pointerId, event.clientX);
		};
		const onCancel = (event: PointerEvent): void => {
			cancelLongPress(false);
			const resize = resizeRef.current;
			if (resize && resize.pointerId === event.pointerId) {
				resizeRef.current = null;
				releasePointerCapture(resize);
				clearPreview(resize.id);
			}
			if (tileDragRef.current?.pointerId === event.pointerId) cancelTileDrag();
			const pager = dragRef.current;
			if (pager && pager.pointerId === event.pointerId) finishDrag(pager.pointerId);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
		};
	}, [cancelLongPress, cancelTileDrag, clearPreview, dispatch, finishDrag, swallowClick, swallowResizeClick]);

	useEffect(() => {
		window.addEventListener("blur", snapToCurrent);
		return () => window.removeEventListener("blur", snapToCurrent);
	}, [snapToCurrent]);

	// Esc layering: cancel a drag, then close the picker, then leave edit mode.
	useEffect(() => {
		if (!editing && !pickerPage) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			// A surfaced layer owns this Escape first; never act on the same key.
			if (tileDragRef.current) { event.preventDefault(); cancelTileDrag(); return; }
			const resize = resizeRef.current;
			if (resize) {
				event.preventDefault();
				resizeRef.current = null;
				releasePointerCapture(resize);
				clearPreview(resize.id);
				return;
			}
			if (pickerPage) { event.preventDefault(); event.stopPropagation(); closePicker(); return; }
			exitEdit();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [cancelTileDrag, clearPreview, closePicker, editing, exitEdit, pickerPage]);

	// The picker is a dialog: a pointer press anywhere outside it closes it.
	useEffect(() => {
		if (!pickerPage) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (target && pickerRef.current?.contains(target)) return;
			if (target && pickerTriggerRef.current?.contains(target)) return;
			closePicker();
		};
		window.addEventListener("pointerdown", onPointerDown, true);
		return () => window.removeEventListener("pointerdown", onPointerDown, true);
	}, [closePicker, pickerPage]);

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
			if (stale && element.hasPointerCapture?.(stale.pointerId)) element.releasePointerCapture(stale.pointerId);
			dragRef.current = null;
		}
		// Edit mode belongs to tile reorder / resize, not to page swiping.
		if (editingRef.current) return;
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

	const onTilePointerDown = (event: React.PointerEvent<HTMLDivElement>, id: WidgetId, tilePage: PageId): void => {
		if (editingRef.current) {
			if (event.button !== 0) return;
			if (isGestureTarget(event.target, "button,input,textarea,select,[data-widget-badge],[data-widget-add]")) return;
			tileDragRef.current = {
				id,
				page: tilePage,
				x: event.clientX,
				y: event.clientY,
				pointerId: event.pointerId,
				armed: false,
			};
			return;
		}
		if (event.button !== 0) return;
		if (isGestureTarget(event.target, "button,input,textarea,select,[data-widget-badge]")) return;
		cancelLongPress(false);
		const timer = window.setTimeout(() => {
			const press = longPressRef.current;
			if (!press) return;
			// Keep the record so the following click can be swallowed: a long
			// press on the map or flashcards link must not navigate away.
			press.fired = true;
			press.timer = 0;
			enterEdit();
		}, LONG_PRESS_MS);
		longPressRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, timer, fired: false };
	};

	const onTileContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
		event.preventDefault();
		cancelLongPress(false);
		if (editingRef.current) return;
		if (isGestureTarget(event.target, "button,input,textarea,select")) return;
		enterEdit();
	};

	const onResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>, id: WidgetId): void => {
		// Only a primary-button press starts a resize. Other buttons keep the
		// normal tile / context-menu behaviour, so return before preventing them.
		if (event.button !== 0 || (typeof event.isPrimary === "boolean" && !event.isPrimary)) return;
		event.preventDefault();
		event.stopPropagation();
		cancelLongPress(false);
		cancelTileDrag();
		const tile = event.currentTarget.closest<HTMLElement>("[data-widget-id]");
		const grid = event.currentTarget.closest<HTMLElement>("[data-widget-grid]");
		if (!tile || !grid || typeof grid.getBoundingClientRect !== "function" || typeof tile.getBoundingClientRect !== "function") return;
		const gridRect = grid.getBoundingClientRect();
		const tileRect = tile.getBoundingClientRect();
		const meta = widgetMetas().find((entry) => entry.id === id);
		const resize: ResizeDrag = {
			id,
			pointerId: event.pointerId,
			gridLeft: gridRect.left,
			col: (gridRect.width - GRID_GAP) / 2,
			tileTop: tileRect.top,
			allowed: meta?.allowedSizes ?? ["sq"],
			fallback: widgetSize(id, layoutRef.current.sizes),
			element: event.currentTarget,
		};
		resizeRef.current = resize;
		setPreviewSizes((previous) => ({ ...previous, [id]: sizeFromResize(event.clientX, event.clientY, resize) }));
		try {
			if (typeof event.currentTarget.setPointerCapture === "function") event.currentTarget.setPointerCapture(event.pointerId);
		} catch {
			// The window listeners still deliver the final pointerup.
		}
	};

	const pickWidget = (id: WidgetId): void => {
		if (!pickerPage) return;
		dispatch({ type: "toggle", id, page: pickerPage });
		closePicker();
		setPageState(pickerPage === "more" ? 1 : 0, false);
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

	/** Registry ids map to the eight existing tile bodies; ids stay their own keys. */
	const renderBody = (id: WidgetId): React.ReactNode => {
		switch (id) {
			case "readiness":
				return (
					<>
						<span className={LABEL}>Readiness</span>
						<span className={`${VALUE} ${widgets.readiness == null ? MUTED : ""}`}>
							{formatPercent(widgets.readiness)}
						</span>
						{widgets.readiness != null && (
							<div className="mt-auto h-1.5 w-full rounded bg-accent">
								<div className="h-full rounded bg-foreground" style={{ width: `${widgets.readiness}%` }} />
							</div>
						)}
					</>
				);
			case "flashcards":
				return widgets.cardsDue === null
					? <div className="min-w-0 min-h-0 flex flex-col gap-1">{flashcards}</div>
					: (
						<a href={widgets.reviewHref ?? MAP_HREF} className="min-w-0 min-h-0 flex flex-col gap-1">
							{flashcards}
						</a>
					);
			case "nextExam":
				return (
					<>
						<span className={LABEL}>Next exam</span>
						<span className={`${VALUE} ${exam == null ? MUTED : ""}`}>{formatCountdown(exam?.days ?? null)}</span>
						{exam && <span className="mt-auto truncate text-[12px]">{exam.title}</span>}
						{exam && <span className={`truncate text-[11px] ${MUTED}`}>{exam.date}</span>}
					</>
				);
			case "map":
				return (
					<a href={MAP_HREF} aria-label="Open study map" className="absolute inset-0 min-w-0 min-h-0">
						<MiniMap />
						<span className={`${LABEL} pointer-events-none absolute left-3.5 top-3.5`}>Map</span>
						<span className={`${GHOST} pointer-events-none absolute right-2 top-2`} aria-hidden="true">
							↗
						</span>
					</a>
				);
			case "continue":
				return (
					<>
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
					</>
				);
			case "leastRead":
				return (
					<>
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
					</>
				);
			case "date":
				return (
					<>
						<span className={LABEL}>{dateParts.weekday}</span>
						<span className="text-[44px] font-semibold leading-none">{dateParts.day}</span>
						<span className={`text-[12px] ${MUTED}`}>{dateParts.month}</span>
					</>
				);
			case "focus":
				return <FocusTile />;
			case "pond":
				return <PondWidget date={date} />;
			case "swirl":
				return <SwirlWidget />;
			case "clouds":
				return <CloudsWidget />;
			case "dino":
				return <DinoWidget />;
			case "notes":
				return <NotesWidget />;
			case "rain":
				return <RainWidget date={date} />;
			default: {
				const name = nameFromPictureWidgetId(id);
				return name === null ? null : <PictureTile name={name} label={pictureLabel(name)} editing={editing} onAspect={onPictureAspect} />;
			}
		}
	};

	const renderTile = (id: WidgetId, tilePage: PageId): React.ReactNode => {
		// A persisted picture whose file was deleted keeps its id (readWidgetLayout
		// validates pic ids, not disk state) but is never registered by the fetch.
		// Synthesize a meta so the tile still renders its `—` fallback instead of
		// vanishing. Its label comes from the file name, never stored in the layout.
		const pictureName = nameFromPictureWidgetId(id);
		const fallbackMeta: WidgetMeta | undefined = pictureName !== null && isSafePictureName(pictureName)
			? {
				id,
				label: pictureLabel(pictureName),
				preview: "Picture: " + pictureName,
				allowedSizes: ["sq", "wide", "big"],
				defaultSize: "sq",
				defaultPage: "more",
				testId: "widget-pic:" + pictureName,
			}
			: undefined;
		const meta = widgetMetas().find((entry) => entry.id === id) ?? fallbackMeta;
		if (!meta) return null;
		const size = widgetSize(id, sizesForRender);
		const sizeClass = size === "wide" ? styles.tileWide : size === "big" ? styles.tileBig : "";
		const isDragging = ghost?.id === id;
		const isTarget = dropTarget?.kind === "tile" && dropTarget.id === id;
		const pictureClass = nameFromPictureWidgetId(id) === null ? "" : "p-0";
		return (
			<div
				key={id}
				data-widget-id={id}
				data-widget-page={tilePage}
				data-testid={meta.testId}
				className={`${TILE} ${pictureClass || (TILE_CLASS[id] ?? "")} ${id === "map" ? styles.mapTile : ""} ${sizeClass ?? ""} ${editing ? styles.editingTile ?? "" : ""} ${isDragging ? styles.draggingTile ?? "" : ""} ${isTarget ? styles.dropTarget ?? "" : ""}`}
				onPointerDown={(event) => onTilePointerDown(event, id, tilePage)}
				onPointerLeave={() => { if (!editingRef.current) cancelLongPress(false); }}
				onContextMenu={onTileContextMenu}
			>
				{renderBody(id)}
				{editing && (
					<>
						<button
							type="button"
							data-widget-badge="remove"
							aria-label={`Remove ${meta.label} widget`}
							title="Remove widget"
							className={`${styles.badge ?? ""} ${styles.badgeRemove ?? ""}`}
							onClick={() => dispatch({ type: "toggle", id, page: tilePage })}
						>×</button>
						<button
							type="button"
							data-widget-badge="size"
							aria-label={`Cycle ${meta.label} widget size`}
							title="Cycle size"
							className={`${styles.badge ?? ""} ${styles.badgeSize ?? ""}`}
							onClick={() => dispatch({ type: "cycleSize", id })}
						>
							{SIZE_LABEL[size]}
						</button>
						{/* Enter/Space activates a focused grip; the click after a
						    completed pointer resize is guarded so it cannot cycle twice. */}
						<button
							type="button"
							data-widget-badge="resize"
							aria-label={`Resize ${meta.label} widget`}
							title="Resize widget"
							className={`${styles.badge ?? ""} ${styles.badgeResize ?? ""}`}
							onPointerDown={(event) => onResizePointerDown(event, id)}
							onClick={() => { if (resizeClickGuardRef.current) return; dispatch({ type: "cycleSize", id }); }}
						/>
					</>
				)}
			</div>
		);
	};

	const hiddenWidgets = widgetMetas().filter((meta) => layout.hidden.includes(meta.id));

	return (
		<div
			data-testid="widget-rail"
			className="relative w-full min-w-0 flex flex-col gap-2 min-h-0"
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
							data-widget-page-dot={index}
							aria-label={`${name} page`}
							aria-current={page === index ? "page" : undefined}
							onClick={() => goTo(index)}
							className={`h-[6px] rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${page === index ? "w-[16px] bg-foreground" : "w-[6px] bg-border"} ${editing ? styles.dotHit ?? "" : ""} ${dropTarget?.kind === "page" && dropTarget.page === (index === 0 ? "study" : "more") ? styles.dotDropTarget ?? "" : ""}`}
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
					<button
						type="button"
						data-testid="widget-edit"
						aria-pressed={editing}
						aria-label={editing ? "Done editing widgets" : "Edit widgets"}
						title={editing ? "Done" : "Edit"}
						onClick={() => { if (editingRef.current) exitEdit(); else enterEdit(); }}
						className={`${GHOST} ${editing ? "bg-accent text-foreground" : ""}`}
					>
						<span aria-hidden="true">{editing ? "✓" : "✎"}</span>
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
				{PAGE_IDS.map((tilePage, index) => {
					const visible = activePages.includes(tilePage);
					return (
						<section
							key={tilePage}
							data-testid={`widget-page-${tilePage}`}
							data-widget-page={tilePage}
							data-widget-grid=""
							aria-label={index === 0 ? "Study widgets" : "More widgets"}
							hidden={!visible}
							className={`${styles.page ?? ""} h-full ${editing ? styles.editing ?? "" : ""} ${visible ? "" : styles.pageHidden ?? ""} ${dropTarget?.kind === "page" && dropTarget.page === tilePage ? styles.dropTarget ?? "" : ""}`}
						>
							{layout.pages[tilePage].map((id) => renderTile(id, tilePage))}
							{editing && (
								<button
									ref={pickerPage === tilePage ? pickerTriggerRef : undefined}
									type="button"
									data-testid={tilePage === "study" ? "widget-add-study" : "widget-add-more"}
									data-widget-add=""
									aria-haspopup="dialog"
									aria-expanded={pickerPage === tilePage}
									className={styles.addTile ?? ""}
									onClick={() => { cancelLongPress(false); setPickerPage(tilePage); }}
								>
									+ Add widget
								</button>
							)}
							{tilePage === "more" && (
								<div
									data-testid="widget-decorative"
									aria-hidden="true"
									className={`${styles.tileTall ?? ""} ${styles.decorative ?? ""} ${styles.tile} min-w-0 min-h-0 p-0`}
								/>
							)}
						</section>
					);
				})}
			</div>

			{pickerPage && (
				<div ref={pickerRef} data-testid="widget-picker" role="dialog" aria-modal="true" aria-label="Add a widget" className={styles.picker ?? ""}>
					<div className="flex items-center justify-between gap-2">
						<span className={LABEL}>Add widget</span>
						<button
							type="button"
							data-testid="widget-picker-close"
							autoFocus={hiddenWidgets.length === 0}
							aria-label="Close widget picker"
							className={`${GHOST} ${styles.pickerClose ?? ""}`}
							onClick={closePicker}
						>
							×
						</button>
					</div>
					{hiddenWidgets.length === 0 ? (
						<p className="min-w-0 text-[11px] text-muted-foreground">Every widget is already on your rail.</p>
					) : (
						hiddenWidgets.map((meta, index) => (
							<button
								key={meta.id}
								type="button"
								autoFocus={index === 0}
								data-testid={`widget-pick-${meta.id}`}
								className={styles.pickerCard ?? ""}
								onClick={() => pickWidget(meta.id)}
							>
								<span className="truncate text-[12px] font-semibold">{meta.label}</span>
								<span className="truncate text-[10px] text-muted-foreground">{meta.preview}</span>
							</button>
						))
					)}
				</div>
			)}

			{ghost && (
				<div
					data-testid="widget-drag-ghost"
					className={styles.ghost ?? ""}
					style={{ left: `${ghost.x}px`, top: `${ghost.y}px` }}
				>
					{widgetMetas().find((meta) => meta.id === ghost.id)?.label ?? ""}
				</div>
			)}
		</div>
	);
}
