"use client";

/**
 * T125 — the endless horizontal strip. It measures the viewport for the
 * `--strip-width` unit, lays out columns (with up to three stacked windows),
 * and owns every pointer gesture: background pan, title-bar drag/drop,
 * trackpad scrolling and split-height dragging.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type {
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
	WheelEvent as ReactWheelEvent,
} from "react";
import type { DndGeometry, Library, Rect, Subject } from "@/src/core";
import {
	COLUMN_FRACTIONS,
	columnsInRow,
	COLUMN_MIN_WIDTH,
	DEFAULT_GROUP_HEIGHT,
	FALLBACK_STRIP_WIDTH,
	GROUP_MIN_HEIGHT,
	GRID_ROW_MIN_HEIGHT,
	columnTileIds,
	fillStripWidths,
	resizeGroupHeights,
	rowIdOfColumn,
	rowsOf,
	scrollLeftForDrag,
	stackBelowPreviousAction,
	widthFromFreePointer,
	widthFromLeftPointer,
	widthFromPointer,
	type Column,
	type DragSource,
	type GridRow,
	type OpenTileOptions,
	type PaneAnchor,
	type PaneRect,
	type PaneScale,
	type ShortcutId,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import { kindIcon, TileWindow } from "./tile-window.tsx";
import { DragFeedback } from "./drag-feedback.tsx";
import { useWorkspaceDrag, type WorkspaceDrag } from "./use-workspace-drag.tsx";
import styles from "./study-space.module.css";

/**
 * @deprecated T153 — the live drag state belongs to `useWorkspaceDrag` now.
 * The shell prop is retained so embedders (and existing tests) keep compiling;
 * it is no longer read to paint a ghost or marker.
 */
export interface TileDragging {
	id: string;
	title: string;
	width: number;
	x: number;
	y: number;
	target: unknown;
}

export type DragDescriptor = TileDragging;

export interface TileStripProps {
	state: StudySpaceState;
	onDispatch: (action: StudySpaceAction) => void;
	library: Library;
	pendingColumnId: string | null;
	dragging: DragDescriptor | null;
	onDraggingChange: (value: DragDescriptor | null) => void;
	onFocusColumn: (columnId: string) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	/** Optional measured visible strip width. When omitted the strip measures
	 *  itself from `clientWidth` (falling back to 1200). Tests inject this seam
	 *  because linkedom reports `clientWidth === 0`. */
	stripWidth?: number;
	/** T158 — the window ⋯ menu runs gallery shortcuts on this tile. */
	onRunShortcut?: (id: ShortcutId) => void;
	/** FIX C — the focused pane's view-only scale/anchor and measured box.
	 *  The matching window is lifted into this box without moving any store
	 *  data; every other tile keeps its normal strip position. */
	pane?: { tileId: string; scale: PaneScale; anchor: PaneAnchor; rect: PaneRect } | null;
}

interface PanGesture { x: number; scrollLeft: number }
/** T154 — the divider trades pixels between the two groups it separates;
 *  heights are persisted (or seeded from the measured DOM) on pointerdown. */
interface SplitGesture {
	columnId: string;
	pointerId: number;
	rect: Rect;
	startY: number;
	index: number;
	heights: number[];
}
/** T140 — exact-pixel column resize: remember both adjacent start widths so
 * the divider trades pixels and neither side drops below the 240px floor. */
interface ColumnResizeGesture {
	columnId: string;
	pointerId: number;
	startX: number;
	startPx: number;
	/** Which edge was grabbed; the neighbour is to the right for a right-edge
	 *  drag and to the left for a left-edge drag. */
	side: "left" | "right";
	/** The column on the dragged side of the handle, or null at the strip end. */
	neighbourId: string | null;
	neighbourStartPx: number;
}

/** Arrow keys on a stacked-window divider trade 10px per press — fine enough
 * to nudge a window, coarse enough to reach any height in a few presses. */
const SPLIT_KEY_STEP = 10;
/** Same step for the vertical column separators (keyboard equivalent of the
 *  exact-pixel pointer resize). */
const COLUMN_KEY_STEP = 10;

const hasPointerCapture = (target: EventTarget | null, pointerId: number): boolean =>
	Boolean(target && typeof (target as Element).hasPointerCapture === "function"
		&& (target as Element).hasPointerCapture(pointerId));

function rectOf(element: Element): Rect {
	const r = element.getBoundingClientRect();
	return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

const EMPTY_RECT: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

/**
 * T153 — `DndGeometry` measured from the live DOM. Every column, group, tab
 * bar and tab carries a `data-dnd-*` hook so the pure resolver never sees the
 * DOM itself. Called on drag start and whenever the strip scrolls.
 */
function measureColumns(strip: HTMLElement): DndGeometry["columns"] {
	return Array.from(strip.querySelectorAll<HTMLElement>("[data-dnd-column]")).map((element, fallbackIndex) => {
		const groups = Array.from(element.querySelectorAll<HTMLElement>("[data-dnd-group]")).map((group) => {
			const bar = group.querySelector<HTMLElement>("[data-dnd-tabbar]")
				?? group.querySelector<HTMLElement>("[data-dnd-titlebar]")
				?? group;
			return {
				id: group.dataset.groupId ?? "",
				rect: rectOf(group),
				tabBar: rectOf(bar),
				tabs: Array.from(group.querySelectorAll<HTMLElement>("[data-dnd-tab]")).map((tab) => ({
					id: tab.dataset.tabId ?? "",
					rect: rectOf(tab),
				})),
			};
		});
		return {
			id: element.dataset.columnId ?? `col-${fallbackIndex}`,
			index: Number(element.dataset.dndColumnIndex ?? fallbackIndex),
			rect: rectOf(element),
			groups,
		};
	});
}

function measureDndGeometry(root: HTMLElement | null): DndGeometry {
	if (!root) return { strip: EMPTY_RECT, columns: [] };
	// T156 — measure every row strip so a release over another row can land
	// there. Legacy single strips (no nested `[data-dnd-strip]`) keep the flat
	// geometry shape and behave exactly as before.
	const strips = Array.from(root.querySelectorAll<HTMLElement>("[data-dnd-strip]"));
	if (!strips.length) return { strip: rectOf(root), columns: measureColumns(root) };
	const rows = strips.map((strip) => ({
		id: strip.dataset.rowId ?? "row-1",
		strip: rectOf(strip),
		columns: measureColumns(strip),
	}));
	return { strip: rectOf(root), columns: rows[0]!.columns, rows };
}

interface RowStripProps extends TileStripProps {
	row: GridRow;
	first: boolean;
	/** The one drag system lives at grid level so a drop can cross rows. */
	dnd: WorkspaceDrag;
	/** The first row's strip is shared with the shell for width measurement. */
	stripRef?: React.RefObject<HTMLElement | null>;
}

/** One row: a horizontally scrolling strip of columns, with its own pan,
 *  wheel, resize and split gestures. Row-local state never leaks to siblings. */
function RowStrip({
	state, onDispatch, library, onSetState, stripWidth: measuredWidth, onRunShortcut, pane,
	row, first, dnd, stripRef: stripRefProp,
}: RowStripProps) {
	const [internalWidth, setInternalWidth] = useState(FALLBACK_STRIP_WIDTH);
	// A supplied width is the test seam (and lets the shell share one measure);
	// otherwise the strip measures its own visible client width below.
	const stripWidth = typeof measuredWidth === "number" && Number.isFinite(measuredWidth)
		? measuredWidth
		: internalWidth;
	const ownStripRef = useRef<HTMLElement | null>(null);
	const stripRef = stripRefProp ?? ownStripRef;
	const pan = useRef<PanGesture | null>(null);
	const splitGesture = useRef<SplitGesture | null>(null);
	const columnResize = useRef<ColumnResizeGesture | null>(null);
	const [panning, setPanning] = useState(false);

	const beginTabDrag = (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => {
		const column = state.columns.find((candidate) => columnTileIds(candidate).includes(tabId));
		const group = column?.groups.find((candidate) => candidate.tabIds.includes(tabId));
		if (!group) return;
		onDispatch({ type: "focus", id: tabId });
		dnd.begin({ kind: "tab", tabId, fromGroupId: group.id }, event);
	};
	const beginWindowDrag = (event: ReactPointerEvent<HTMLDivElement>, groupId: string, id: string) => {
		onDispatch({ type: "focus", id });
		dnd.begin({ kind: "window", groupId }, event);
	};

	// `--strip-width` is the visible width of the strip, not of its scroll content.
	useEffect(() => {
		const element = stripRef.current;
		if (!element) return;
		const update = () => {
			const cs = getComputedStyle(element);
			const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
			setInternalWidth(element.clientWidth ? element.clientWidth - pad : FALLBACK_STRIP_WIDTH);
		};
		update();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const subjectOf = useCallback((subjectId: string): Subject | undefined =>
		library.subjects.find((subject) => subject.id === subjectId), [library.subjects]);

	const openFromRenderer = useCallback((ref: TileRef, opts?: OpenTileOptions) => {
		if (opts?.stackOn) {
			// A stack is a real vertical window (T154), never a tab join. The
			// edge is explicit so the reducer never falls back to a legacy path.
			onDispatch({ type: "stackWindow", id: ref.id, ontoId: opts.stackOn, edge: "bottom" });
			return;
		}
		const columnId = typeof opts?.column === "number" ? state.columns[opts.column]?.id : undefined;
		onDispatch({ type: "open", tile: ref, opts: { columnId, focus: opts?.focus } });
	}, [onDispatch, state.columns]);

	/* ---- Empty-space drag-to-pan ---- */
	const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement;
		if (target.closest("[data-column-id]")) return;
		pan.current = { x: event.clientX, scrollLeft: event.currentTarget.scrollLeft };
		setPanning(true);
	};

	const onStripPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const active = pan.current;
		if (!active || !(event.buttons & 1)) {
			if (pan.current && !(event.buttons & 1)) { pan.current = null; setPanning(false); }
			return;
		}
		const element = stripRef.current;
		if (!element) return;
		const max = Math.max(0, element.scrollWidth - element.clientWidth);
		element.scrollLeft = scrollLeftForDrag(active.scrollLeft, active.x, event.clientX, max);
	};

	const endPan = () => {
		if (!pan.current) return;
		pan.current = null;
		setPanning(false);
	};

	/* ---- Trackpad two-finger horizontal scroll: this row only ---- */
	const onWheel = (event: ReactWheelEvent<HTMLElement>) => {
		const dx = Number.isFinite(event.deltaX) ? event.deltaX : 0;
		const dy = Number.isFinite(event.deltaY) ? event.deltaY : 0;
		const horizontal = event.shiftKey ? (dy || dx) : dx;
		if (!event.shiftKey && Math.abs(dx) <= Math.abs(dy)) return; // vertical: native grid scroll
		const target = event.target as HTMLElement | null;
		const scroller = target?.closest?.("[data-tile-scroll]") as HTMLElement | null;
		if (scroller) {
			const canScrollX = scroller.scrollWidth > scroller.clientWidth + 1;
			const canScrollY = scroller.scrollHeight > scroller.clientHeight + 1;
			// Shift+wheel is ALWAYS a horizontal pan, even over a tall PDF or a
			// wide table: skip only when the tile itself can scroll sideways.
			const wantsY = event.shiftKey ? false : Math.abs(dy) >= Math.abs(dx);
			if ((wantsY && canScrollY) || (!wantsY && canScrollX)) return;
		}
		const element = stripRef.current;
		if (!element) return;
		event.preventDefault();
		const max = Math.max(0, element.scrollWidth - element.clientWidth);
		element.scrollLeft = scrollLeftForDrag(element.scrollLeft, event.clientX, event.clientX - horizontal, max);
	};

	/* ---- Stacked-window divider: pointer drag + arrow keys (T154) ---- */
	/** Persisted heights win; otherwise seed from the two rendered slots and
	 *  finally from the default height, so a gesture always trades real pixels. */
	const splitHeights = (element: HTMLElement, column: Column): number[] => {
		if (column.heights && column.heights.length === column.groups.length) return [...column.heights];
		const slots = Array.from(element.closest<HTMLElement>("[data-column-id]")
			?.querySelectorAll<HTMLElement>("[data-dnd-group]") ?? []);
		const measured = slots.map((slot) => Math.max(GROUP_MIN_HEIGHT, Math.round(slot.getBoundingClientRect().height)));
		return measured.length === column.groups.length ? measured : column.groups.map(() => DEFAULT_GROUP_HEIGHT);
	};

	const onSplitPointerDown = (
		event: ReactPointerEvent<HTMLDivElement>, column: Column, groupIndex: number,
	) => {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const parent = event.currentTarget.parentElement?.closest<HTMLElement>("[data-column-id]");
		// Capture only after a real column ancestor is found: a detached divider
		// must never leave pointer capture behind.
		if (!parent) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const index = groupIndex - 1; // the divider separates groups[index] and groups[index + 1]
		splitGesture.current = {
			columnId: column.id, pointerId: event.pointerId, rect: rectOf(parent),
			startY: event.clientY, index, heights: splitHeights(event.currentTarget, column),
		};
	};

	const onSplitPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = splitGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		event.stopPropagation();
		const start = gesture.heights[gesture.index] ?? GROUP_MIN_HEIGHT;
		const upper = start + (event.clientY - gesture.startY);
		const heights = resizeGroupHeights(gesture.heights, gesture.index, upper);
		onDispatch({ type: "setGroupHeights", columnId: gesture.columnId, heights });
	};

	const onSplitPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!splitGesture.current) return;
		splitGesture.current = null;
		event.stopPropagation();
		if (hasPointerCapture(event.currentTarget, event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
	};

	/** ArrowUp/ArrowDown on the separator do exactly what a pointer drag does:
	 *  trade a few pixels between its two neighbours without breaking the floor. */
	const onSplitKeyDown = (
		event: ReactKeyboardEvent<HTMLDivElement>, column: Column, groupIndex: number,
	) => {
		if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
		event.preventDefault();
		event.stopPropagation();
		const index = groupIndex - 1;
		const heights = splitHeights(event.currentTarget, column);
		const upper = (heights[index] ?? GROUP_MIN_HEIGHT)
			+ (event.key === "ArrowUp" ? -SPLIT_KEY_STEP : SPLIT_KEY_STEP);
		onDispatch({ type: "setGroupHeights", columnId: column.id, heights: resizeGroupHeights(heights, index, upper) });
	};

	/* ---- Column exact-pixel resize handles (left and right edges) ---- */
	/** Current pixel width of a column: persisted px, else its rendered box. */
	const columnStartPx = (column: Column, section: HTMLElement | null): number => {
		if (typeof column.pxWidth === "number" && Number.isFinite(column.pxWidth)) return column.pxWidth;
		const measured = section ? rectOf(section).width : 0;
		if (Number.isFinite(measured) && measured > 0) return measured;
		return Math.max(COLUMN_MIN_WIDTH, (stripWidth + 12) * COLUMN_FRACTIONS[column.width] - 12);
	};

	const onColumnResizeDown = (
		event: ReactPointerEvent<HTMLDivElement>, column: Column, index: number, side: "left" | "right",
	) => {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		const section = event.currentTarget.closest<HTMLElement>("[data-column-id]");
		const neighbourIndex = side === "left" ? index - 1 : index + 1;
		const neighbour = columns[neighbourIndex];
		const neighbourSection = neighbour
			? section?.parentElement?.querySelector<HTMLElement>(`[data-column-id="${neighbour.id}"]`)
			: null;
		columnResize.current = {
			columnId: column.id, pointerId: event.pointerId, side,
			startX: event.clientX, startPx: columnStartPx(column, section),
			neighbourId: neighbour?.id ?? null,
			neighbourStartPx: neighbour ? columnStartPx(neighbour, neighbourSection ?? null) : 0,
		};
	};

	const onColumnResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = columnResize.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		event.stopPropagation();
		if (gesture.side === "right") {
			if (!gesture.neighbourId) {
				// FIX QRESIZE — the last column has no partner: it follows the
				// pointer with only the 240px floor, instead of pair-trade maths
				// with a fabricated 0-width neighbour (which snapped the width).
				onDispatch({
					type: "setColumnPxWidth", columnId: gesture.columnId,
					width: widthFromFreePointer(gesture.startPx, gesture.startX, event.clientX),
				});
				return;
			}
			const { width, neighbourWidth } = widthFromPointer(
				gesture.startPx, gesture.startX, event.clientX, gesture.neighbourStartPx,
			);
			onDispatch({ type: "setColumnPxWidth", columnId: gesture.columnId, width });
			onDispatch({ type: "setColumnPxWidth", columnId: gesture.neighbourId, width: neighbourWidth });
			return;
		}
		if (gesture.neighbourId) {
			// The left neighbour gives or takes the pixels, both floored at 240.
			const { width, leftNeighbourWidth } = widthFromLeftPointer(
				gesture.startPx, gesture.startX, event.clientX, gesture.neighbourStartPx,
			);
			onDispatch({ type: "setColumnPxWidth", columnId: gesture.columnId, width });
			onDispatch({ type: "setColumnPxWidth", columnId: gesture.neighbourId, width: leftNeighbourWidth });
		} else {
			// The first column has no neighbour to trade with: only the floor
			// applies, so dragging left widens it and lets the strip scroll.
			onDispatch({
				type: "setColumnPxWidth", columnId: gesture.columnId,
				width: widthFromFreePointer(gesture.startPx, event.clientX, gesture.startX),
			});
		}
	};

	const onColumnResizeUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!columnResize.current) return;
		columnResize.current = null;
		event.stopPropagation();
		if (hasPointerCapture(event.currentTarget, event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	};

	const columns = columnsInRow(state, row.id);
	// The shell's contract: any tile in the map means columns are rendered,
	// even a genuinely empty root column (T140 resize seam).
	const hasTiles = Object.keys(state.tiles).length > 0;
	// 02-T141 — the resolved widths are the single source of truth for CSS:
	// they fill this row's strip exactly (or scroll at the 240px floor).
	const filledWidths = fillStripWidths(columns, stripWidth, 12);

	/** ArrowLeft/Right on a column separator nudge its width by 10px. The
	 *  reducer clamps at the 240px floor, so this matches the pointer gesture
	 *  without needing to trade pixels with a neighbour. */
	const onColumnResizeKeyDown = (
		event: ReactKeyboardEvent<HTMLDivElement>, column: Column, index: number, side: "left" | "right",
	) => {
		const grow = side === "right" ? "ArrowRight" : "ArrowLeft";
		const shrink = side === "right" ? "ArrowLeft" : "ArrowRight";
		if (event.key !== grow && event.key !== shrink) return;
		event.preventDefault();
		event.stopPropagation();
		const current = typeof column.pxWidth === "number" && Number.isFinite(column.pxWidth)
			? column.pxWidth : (filledWidths[index] ?? COLUMN_MIN_WIDTH);
		onDispatch({ type: "setColumnPxWidth", columnId: column.id, width: current + (event.key === grow ? COLUMN_KEY_STEP : -COLUMN_KEY_STEP) });
	};

	const columnNow = (column: Column, index: number): number => Math.round(
		typeof column.pxWidth === "number" && Number.isFinite(column.pxWidth)
			? column.pxWidth : (filledWidths[index] ?? COLUMN_MIN_WIDTH),
	);

	// With up to three stacked groups at 240px each the content is taller than
	// a ~280px grid row. The strip owns that overflow vertically (see `.strip`),
	// so every window stays reachable while horizontal paging still works here.
	const verticalScroll = columns.some((column) => column.groups.length > 1
		&& (column.heights?.reduce((sum, height) => sum + height, 0)
			?? column.groups.length * GROUP_MIN_HEIGHT) > GRID_ROW_MIN_HEIGHT);

	return (
		<main
			ref={stripRef}
			className={`${styles.strip} ${panning ? styles.stripPanning : ""}`}
			data-testid={first ? "study-strip" : `study-strip-${row.id}`}
			data-row-id={row.id}
			data-strip-width={stripWidth}
			data-vertical-scroll={verticalScroll ? "true" : undefined}
			data-dnd-strip
			onScroll={dnd.remeasure}
			onPointerDown={onBackgroundPointerDown}
			onPointerMove={onStripPointerMove}
			onPointerUp={endPan}
			onPointerCancel={endPan}
			onWheel={onWheel}
		>
			{!hasTiles ? (
				<div className={styles.emptyStrip}>Open a file from the left to start your workspace.</div>
			) : (
				columns.map((column, index) => {
					const groups = column.groups;
					const flex = `0 0 ${filledWidths[index] ?? COLUMN_MIN_WIDTH}px`;
					return (
						<section
							key={column.id}
							className={styles.column}
							data-column-id={column.id}
							data-dnd-column
							data-dnd-column-index={index}
							// fillStripWidths is authoritative: a dragged pxWidth is kept
							// exactly; only preset widths fill the visible strip.
							style={{ flex }}
						>
							{groups.map((group, groupIndex) => {
								const activeTile = group.tabIds.includes(group.activeTabId)
									? state.tiles[group.activeTabId]
									: state.tiles[group.tabIds[0]!];
								const tabTiles = group.tabIds.map((id) => state.tiles[id]).filter((tile): tile is TileRef => Boolean(tile));
								// FIX C — the pane lifts the FOCUSED tab, even when a
								// sibling tab was last active. Only the view changes.
								const paneHere = Boolean(pane && group.tabIds.includes(pane.tileId));
								const paneTile = paneHere && pane ? state.tiles[pane.tileId] : undefined;
								const shownTile = paneTile ?? activeTile;
								const shownTabs = paneTile ? [paneTile] : tabTiles;
								const shownActiveTabId = paneTile && pane ? pane.tileId : group.activeTabId;
								const stacked = groups.length > 1;
								const heights = column.heights && column.heights.length === groups.length
									? column.heights : undefined;
								const slotStyle = heights
									? { flex: `${heights[groupIndex] ?? GROUP_MIN_HEIGHT} 1 0px`, minHeight: GROUP_MIN_HEIGHT }
									: stacked && groupIndex === 0
										? {
											flex: `0 0 calc((100% - ${(groups.length - 1) * 10}px) * ${column.split})`,
											minHeight: GROUP_MIN_HEIGHT,
										}
										: { flex: 1, ...(stacked ? { minHeight: GROUP_MIN_HEIGHT } : {}) };
								// A lifted pane leaves the flex flow: its position is purely
								// visual, so no stored width/height changes.
								const slotStyleResolved: React.CSSProperties = paneHere && pane
									? {
										...slotStyle,
										position: "fixed",
										left: pane.rect.left,
										top: pane.rect.top,
										width: pane.rect.width,
										height: pane.rect.height,
										flex: "none",
										minHeight: 0,
										zIndex: 20,
									}
									: slotStyle;
								// The divider sits BETWEEN slots, never inside the lower
								// one: its 6px hit area cannot eat into a window's 240px.
								const upperHeight = heights?.[groupIndex - 1] ?? DEFAULT_GROUP_HEIGHT;
								const lowerHeight = heights?.[groupIndex] ?? DEFAULT_GROUP_HEIGHT;
								return (
									<Fragment key={group.id}>
										{groupIndex > 0 && (
											<div className={styles.splitDivider}
												role="separator"
												aria-orientation="horizontal"
												aria-label="Resize stacked groups"
												aria-valuemin={GROUP_MIN_HEIGHT}
												aria-valuemax={upperHeight + lowerHeight}
												aria-valuenow={upperHeight}
												tabIndex={0}
												data-testid={groupIndex === 1
													? `split-${column.id}` : `split-${column.id}-${groupIndex}`}
												data-split-column={column.id}
												onPointerDown={(event) => onSplitPointerDown(event, column, groupIndex)}
												onPointerMove={onSplitPointerMove}
												onPointerUp={onSplitPointerUp}
												onPointerCancel={onSplitPointerUp}
												onKeyDown={(event) => onSplitKeyDown(event, column, groupIndex)} />
										)}
										<div className={`${styles.tileSlot} ${paneHere && pane ? styles.paneSlot : ""}`}
											data-dnd-group
											data-group-id={group.id}
											data-dnd-group-index={groupIndex}
											data-pane-scale={paneHere && pane ? pane.scale : undefined}
											data-pane-anchor={paneHere && pane ? pane.anchor : undefined}
											style={slotStyleResolved}>
											{shownTile && (
												<TileWindow
												key={shownTile.id}
												tile={shownTile}
												focused={state.focusedTileId === shownTile.id}
												subject={subjectOf(shownTile.subjectId)}
												library={library}
												tabs={shownTabs}
												activeTabId={shownActiveTabId}
												groupId={group.id}
												onSetActiveTab={(tabId) => onDispatch({ type: "setActiveTab", groupId: group.id, tabId })}
												/* T153 — one pointer drag for docked tabs and windows. */
												onWorkspaceTabDown={beginTabDrag}
												onWorkspaceWindowDown={(event) => beginWindowDrag(event, group.id, shownTile.id)}
												/* The shell owns drag-and-drop; disable the legacy HTML5 path. */
												nativeDrag={false}
												onFocus={() => onDispatch({ type: "focus", id: shownTile.id })}
												onClose={() => onDispatch({ type: "close", id: shownTile.id })}
												onCloseTab={(tabId) => onDispatch({ type: "close", id: tabId })}
												onCycleWidth={() => onDispatch({ type: "cycleWidth", columnId: column.id })}
												onMoveNewColumn={() => onDispatch({ type: "splitTab", id: shownTile.id })}
												onStackPrevious={() => {
													// Same "previous window in reading order" rule as
													// ws-stack: a real vertical split, never a tab join.
													const action = stackBelowPreviousAction(state, shownTile.id);
													if (action) onDispatch(action);
												}}
												onRunShortcut={onRunShortcut}
												onSetState={onSetState}
												onOpenTile={openFromRenderer}
											/>
										)}
									</div>
									</Fragment>
								);
							})}
							<div
								className={`${styles.columnResizeHandle} ${styles.columnResizeHandleLeft}`}
								data-testid={`column-resize-left-${column.id}`}
								data-resize-side="left"
								role="separator"
								aria-orientation="vertical"
								aria-label={`Resize column ${column.id} from its left edge`}
								aria-valuemin={COLUMN_MIN_WIDTH}
								aria-valuenow={columnNow(column, index)}
								tabIndex={0}
								onPointerDown={(event) => onColumnResizeDown(event, column, index, "left")}
								onPointerMove={onColumnResizeMove}
								onPointerUp={onColumnResizeUp}
								onPointerCancel={onColumnResizeUp}
								onKeyDown={(event) => onColumnResizeKeyDown(event, column, index, "left")}
							/>
							<div
								className={styles.columnResizeHandle}
								data-testid={`column-resize-${column.id}`}
								data-resize-side="right"
								role="separator"
								aria-orientation="vertical"
								aria-label={`Resize column ${column.id}`}
								aria-valuemin={COLUMN_MIN_WIDTH}
								aria-valuenow={columnNow(column, index)}
								tabIndex={0}
								onPointerDown={(event) => onColumnResizeDown(event, column, index, "right")}
								onPointerMove={onColumnResizeMove}
								onPointerUp={onColumnResizeUp}
								onPointerCancel={onColumnResizeUp}
								onKeyDown={(event) => onColumnResizeKeyDown(event, column, index, "right")}
							/>
						</section>
					);
				})
			)}
		</main>
	);
}

/** T156 — a workflow is a 2D grid: vertically stacked rows, each an
 *  independently scrolling strip of columns. The drag ghost lives at grid
 *  level so it can be seen above every row. */
export function TileStrip(props: TileStripProps) {
	const { state, onDispatch } = props;
	const gridRef = useRef<HTMLDivElement | null>(null);
	const firstStripRef = useRef<HTMLElement | null>(null);
	const rows = rowsOf(state);

	/** The one drag system for docked tabs, measuring ALL rows. */
	const dnd = useWorkspaceDrag({
		measure: () => measureDndGeometry(gridRef.current),
		dispatch: (action) => onDispatch(action as unknown as StudySpaceAction),
	});

	const dndSource = dnd.drag.source;
	const sourceTab = dndSource?.kind === "tab" ? state.tiles[dndSource.tabId] : undefined;
	const sourceGroup = dndSource?.kind === "window"
		? state.columns.flatMap((column) => column.groups).find((group) => group.id === dndSource.groupId)
		: undefined;
	const sourceWindowTab = sourceGroup
		? state.tiles[sourceGroup.tabIds.includes(sourceGroup.activeTabId)
			? sourceGroup.activeTabId
			: sourceGroup.tabIds[0]!]
		: undefined;
	const sourceIconTile = sourceTab ?? sourceWindowTab;
	const SourceIcon = sourceIconTile ? kindIcon(sourceIconTile.kind) : undefined;

	return (
		<div ref={gridRef} className={styles.grid} data-testid="study-grid">
			{rows.map((row, index) => {
				const hasTiles = columnsInRow(state, row.id).some((column) => columnTileIds(column).length > 0);
				return (
					<div key={row.id} className={styles.gridRow} data-row-id={row.id}>
						<RowStrip
							{...props}
							row={row}
							first={index === 0}
							dnd={dnd}
							stripRef={index === 0 ? firstStripRef : undefined}
							// Only the first row shares the shell's measured width
							// (used by the Overview). Every other row measures its
							// OWN strip instead of inheriting row 0's 280px squeeze.
							stripWidth={index === 0 ? props.stripWidth : undefined}
						/>
						{rows.length > 1 && !hasTiles && (
							<button
								type="button"
								className={styles.removeRowButton}
								aria-label={`Remove row ${index + 1}`}
								title={`Remove row ${index + 1}`}
								onClick={() => onDispatch({ type: "removeRow", rowId: row.id })}
							>
								×
							</button>
						)}
					</div>
				);
			})}
			<DragFeedback
				drag={dnd.drag}
				title={sourceIconTile?.title ?? ""}
				icon={SourceIcon ? <SourceIcon size={14} /> : undefined}
				tabCount={sourceGroup?.tabIds.length ?? 0}
			/>
		</div>
	);
}
