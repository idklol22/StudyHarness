"use client";

/**
 * T125 — the endless horizontal strip. It measures the viewport for the
 * `--strip-width` unit, lays out columns (with up to three stacked windows),
 * and owns every pointer gesture: background pan, title-bar drag/drop,
 * trackpad scrolling and split-height dragging.
 *
 * T139 — floating tiles render in fixed-position shells above the strip;
 * drag, resize and edge-snap live here so the pure store stays DOM-free.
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
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	GROUP_MIN_HEIGHT,
	STUDY_SPACE_FLOAT_KEY,
	columnTileIds,
	fillStripWidths,
	floatingDecision,
	floatingTabIds,
	resizeFloatFrame,
	resizeGroupHeights,
	rowIdOfColumn,
	rowsOf,
	scrollLeftForDrag,
	stackBelowPreviousAction,
	widthFromLeftPointer,
	widthFromPointer,
	type Column,
	type DragSource,
	type GridRow,
	type FloatRect,
	type FloatEdge as CoreFloatEdge,
	type FloatingTile,
	type OpenTileOptions,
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

const DRAG_THRESHOLD = 5;
/** Arrow keys on a stacked-window divider trade 10px per press — fine enough
 * to nudge a window, coarse enough to reach any height in a few presses. */
const SPLIT_KEY_STEP = 10;

export type FloatEdge = "top" | null;
const hasPointerCapture = (target: EventTarget | null, pointerId: number): boolean =>
	Boolean(target && typeof (target as Element).hasPointerCapture === "function"
		&& (target as Element).hasPointerCapture(pointerId));

interface FloatGesture {
	pointerId: number;
	startX: number;
	startY: number;
	frame: FloatRect;
	started: boolean;
}
interface ResizeGesture {
	pointerId: number;
	startX: number;
	startY: number;
	/** Resize is always measured from the frame the store last committed, so a
	 * clamp (floor or viewport) can never make render and store diverge. */
	frame: FloatRect;
	/** Last clamped frame, persisted with setFloatFrame on pointerup. */
	latest: FloatRect;
	edge: CoreFloatEdge;
}

/** One floating tile: fixed shell, pointer drag with a 5px threshold,
 * bottom-right resize grip, edge snap on drop, double-click to re-dock. */
function FloatingWindow({
	tile, entry, tiles, columns, focused, subject, library, onDispatch, onSetState, onOpenTile, onDockTabOn, stripRef,
}: {
	tile: TileRef;
	entry: FloatingTile;
	tiles: Record<string, TileRef>;
	columns: readonly Column[];
	focused: boolean;
	subject?: Subject;
	library?: Library;
	onDispatch: (action: StudySpaceAction) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onDockTabOn: (draggedId: string, ontoId: string) => void;
	stripRef: React.RefObject<HTMLElement | null>;
}) {
	const initial = (): FloatRect => ({ x: entry.x, y: entry.y, width: entry.width, height: entry.height });
	const [frame, setFrame] = useState<FloatRect>(initial);
	const [preview, setPreview] = useState<FloatEdge>(null);
	const drag = useRef<FloatGesture | null>(null);
	const resize = useRef<ResizeGesture | null>(null);
	const shellRef = useRef<HTMLDivElement | null>(null);
	const tabIds = floatingTabIds(tile.id, entry);
	const tabTiles = tabIds.map((id) => tiles[id]).filter((candidate): candidate is TileRef => Boolean(candidate));
	const activeTabId = entry.activeTabId && tabIds.includes(entry.activeTabId) ? entry.activeTabId : tile.id;
	const floatTabOut = (id: string, point: { x: number; y: number }, start: { x: number; y: number }) => {
		const shell = shellRef.current?.getBoundingClientRect();
		onDispatch({
			type: "floatTab",
			id,
			rect: frameFromDrag({
				left: shell?.left ?? frame.x, top: shell?.top ?? frame.y,
				right: (shell?.left ?? frame.x) + (shell?.width ?? frame.width),
				bottom: (shell?.top ?? frame.y) + (shell?.height ?? frame.height),
				width: shell?.width ?? frame.width, height: shell?.height ?? frame.height,
			}, start, point),
		});
	};

	useEffect(() => {
		// A persisted (or keyboard-created) frame also clamps into a narrow
		// viewport, not just frames moved by a pointer gesture.
		const synced = clampFrame(initial());
		setFrame((current) => current.x === synced.x && current.y === synced.y
			&& current.width === synced.width && current.height === synced.height
			? current : synced);
	}, [entry.x, entry.y, entry.width, entry.height]);

	const clampFrame = (next: FloatRect): FloatRect => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function"
			|| !window.matchMedia("(max-width: 719px)").matches) return next;
		// A frame larger than the viewport must shrink first; clamping only the
		// origin would leave its right/bottom edge off-screen. Keep the 240px
		// floor, then pin the (now smaller) frame inside the viewport.
		const width = Math.max(FLOATING_MIN_WIDTH, Math.min(next.width, window.innerWidth));
		const height = Math.max(FLOATING_MIN_HEIGHT, Math.min(next.height, window.innerHeight));
		return {
			...next,
			width,
			height,
			x: Math.max(0, Math.min(next.x, Math.max(0, window.innerWidth - width))),
			y: Math.max(0, Math.min(next.y, Math.max(0, window.innerHeight - height))),
		};
	};

	const onTitleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		onDispatch({ type: "focus", id: tile.id });
		onDispatch({ type: "raiseFloat", id: tile.id });
		drag.current = {
			pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
			frame: { ...frame }, started: false,
		};
	};
	const stripView = () => {
		const strip = stripRef.current;
		if (!strip) return null;
		const rect = rectOf(strip);
		return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
	};
	const decide = (gesture: FloatGesture, event: ReactPointerEvent<HTMLDivElement>) => {
		const view = stripView();
		if (!view) return { kind: "none" as const };
		return floatingDecision({
			id: tile.id,
			start: { x: gesture.startX, y: gesture.startY },
			point: { x: event.clientX, y: event.clientY },
			started: gesture.started,
			threshold: DRAG_THRESHOLD,
			buttons: event.buttons || 1,
			shiftKey: event.shiftKey,
		}, view, { wasDocked: false });
	};

	const onTitleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = drag.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		const distance = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
		if (!gesture.started && distance <= DRAG_THRESHOLD) return;
		gesture.started = true;
		const next = clampFrame({
			...gesture.frame,
			x: gesture.frame.x + (event.clientX - gesture.startX),
			y: gesture.frame.y + (event.clientY - gesture.startY),
		});
		setFrame(next);
		// One pointer path: the pure decision only previews a TOP snap.
		setPreview(decide(gesture, event).kind === "dock" ? "top" : null);
	};
	const dockTo = (event: ReactPointerEvent<HTMLDivElement>) => {
		const first = columns[0];
		const columnId = entry.originColumnId ?? first?.id;
		const index = 0; // a top snap docks at the head of the origin column
		if (!columnId) return;
		onDispatch({ type: "dockTile", id: tile.id, columnId, index });
		if (hasPointerCapture(event.currentTarget, event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	};
	const onTitleUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = drag.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		drag.current = null;
		if (gesture.started) {
			const decision = decide(gesture, event);
			if (decision.kind === "dock") dockTo(event);
			else onDispatch({ type: "setFloatFrame", id: tile.id, ...frame });
		}
		setPreview(null);
		if (hasPointerCapture(event.currentTarget, event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	};

	const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>, edge: CoreFloatEdge) => {
		if (event.button !== 0) return;
		event.preventDefault();
		// Keep stopPropagation so the shell does not start a drag/snap, but
		// focus and raise explicitly: a background window must come forward
		// when one of its resize grips is grabbed.
		event.stopPropagation();
		onDispatch({ type: "focus", id: tile.id });
		onDispatch({ type: "raiseFloat", id: tile.id });
		event.currentTarget.setPointerCapture(event.pointerId);
		resize.current = {
			pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
			frame: { ...frame }, latest: { ...frame }, edge,
		};
	};
	const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = resize.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		event.stopPropagation();
		const totalDx = event.clientX - gesture.startX;
		const totalDy = event.clientY - gesture.startY;
		// One clamped frame from the pointerdown snapshot is both rendered and
		// persisted, so a clamp (floor or narrow viewport) cannot make the two
		// diverge and cause the sync effect to snap the window back.
		const next = clampFrame(resizeFloatFrame(gesture.frame, gesture.edge, totalDx, totalDy));
		gesture.latest = next;
		setFrame(next);
		onDispatch({ type: "resizeFloat", id: tile.id, edge: gesture.edge, dx: totalDx, dy: totalDy, frame: next });
	};
	const onResizeUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = resize.current;
		if (!gesture) return;
		resize.current = null;
		event.stopPropagation();
		onDispatch({ type: "setFloatFrame", id: tile.id, ...gesture.latest });
		if (hasPointerCapture(event.currentTarget, event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	};

	return (
		<div
			ref={shellRef}
			className={styles.floatingShell}
			style={{
				left: frame.x, top: frame.y, width: frame.width, height: frame.height,
				zIndex: 40 + entry.z,
			}}
			data-testid={`floating-${tile.id}`}
			data-tile-id={tile.id}
			data-floating-tile={STUDY_SPACE_FLOAT_KEY}
			onPointerDown={() => {
				onDispatch({ type: "focus", id: tile.id });
				onDispatch({ type: "raiseFloat", id: tile.id });
			}}
		>
			<TileWindow
				tile={tile}
				focused={focused}
				subject={subject}
				library={library}
				tabs={tabTiles}
				activeTabId={activeTabId}
				groupId={entry.groupId}
				onSetActiveTab={(tabId) => onDispatch({ type: "setActiveTab", groupId: entry.groupId ?? tile.id, tabId })}
				onCloseTab={(tabId) => onDispatch({ type: "close", id: tabId })}
				onTabFloat={floatTabOut}
				onTabDockOn={onDockTabOn}
				onFocus={() => onDispatch({ type: "focus", id: activeTabId })}
				onClose={() => onDispatch({ type: "close", id: activeTabId })}
				onCycleWidth={() => undefined}
				onMoveNewColumn={() => undefined}
				onStackPrevious={() => undefined}
				onSetState={onSetState}
				onOpenTile={onOpenTile}
				onTitlePointerDown={onTitleDown}
				onTitlePointerMove={onTitleMove}
				onTitlePointerUp={onTitleUp}
				floating
				onDock={() => {
					const columnId = entry.originColumnId ?? columns[0]?.id;
					if (columnId) onDispatch({ type: "dockTile", id: tile.id, columnId, index: 0 });
				}}
				onResizePointerDown={onResizeDown}
				onResizePointerMove={onResizeMove}
				onResizePointerUp={onResizeUp}
			/>
			{preview === "top" && (
				<div className={styles.floatSnapPreview} style={{ left: 0, top: 0, width: "100vw", height: 2 }} aria-hidden="true" />
			)}
		</div>
	);
}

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

const rectFromFrame = (frame: FloatRect): Rect => ({
	left: frame.x, top: frame.y,
	right: frame.x + frame.width, bottom: frame.y + frame.height,
	width: frame.width, height: frame.height,
});

/** A docked window's frame follows the pointer with its original grab offset. */
function frameFromDrag(rect: Rect, start: { x: number; y: number }, point: { x: number; y: number }): FloatRect {
	return {
		x: Math.max(0, Math.round(rect.left + point.x - start.x)),
		y: Math.max(0, Math.round(rect.top + point.y - start.y)),
		width: Math.max(FLOATING_MIN_WIDTH, Number.isFinite(rect.width) ? rect.width : 480),
		height: Math.max(FLOATING_MIN_HEIGHT, Number.isFinite(rect.height) ? rect.height : 320),
	};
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
	state, onDispatch, library, onSetState, stripWidth: measuredWidth,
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

	/** Dropping a tab onto another group's (or float's) tab bar: a floating
	 *  source docks with `ontoId`; a docked source simply joins that group. */
	const onDockTabOn = useCallback((draggedId: string, ontoId: string) => {
		if (!draggedId || !ontoId || draggedId === ontoId) return;
		// A tab carried by a multi-tab float docks with the float's map key.
		const floatKey = Object.entries(state.floating)
			.find(([key, entry]) => key === draggedId || floatingTabIds(key, entry).includes(draggedId))?.[0];
		if (floatKey) onDispatch({ type: "dockTile", id: floatKey, ontoId, activeTabId: draggedId });
		else onDispatch({ type: "joinTab", id: draggedId, ontoId });
	}, [onDispatch, state.floating]);

	/** The measured DOM frame of a docked tile, for the Float button. */
	const tileFrame = (id: string): FloatRect | undefined => {
		const strip = stripRef.current;
		const element = strip && [...strip.querySelectorAll<HTMLElement>("[data-tile-id]")]
			.find((candidate) => candidate.dataset.tileId === id);
		if (!element) return undefined;
		const rect = rectOf(element);
		return {
			x: rect.left, y: rect.top,
			width: Math.max(FLOATING_MIN_WIDTH, rect.width),
			height: Math.max(FLOATING_MIN_HEIGHT, rect.height),
		};
	};

	/* ---- Empty-space drag-to-pan ---- */
	const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement;
		if (target.closest("[data-column-id], [data-floating-tile]")) return;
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
			const { width, neighbourWidth } = widthFromPointer(
				gesture.startPx, gesture.startX, event.clientX, gesture.neighbourStartPx,
			);
			onDispatch({ type: "setColumnPxWidth", columnId: gesture.columnId, width });
			if (gesture.neighbourId) {
				onDispatch({ type: "setColumnPxWidth", columnId: gesture.neighbourId, width: neighbourWidth });
			}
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
			const origin = Number.isFinite(gesture.startX) ? gesture.startX : 0;
			const pointer = Number.isFinite(event.clientX) ? event.clientX : origin;
			const start = Number.isFinite(gesture.startPx) ? gesture.startPx : COLUMN_MIN_WIDTH;
			onDispatch({
				type: "setColumnPxWidth", columnId: gesture.columnId,
				width: Math.max(COLUMN_MIN_WIDTH, start - (pointer - origin)),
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

	return (
		<main
			ref={stripRef}
			className={`${styles.strip} ${panning ? styles.stripPanning : ""}`}
			data-testid={first ? "study-strip" : `study-strip-${row.id}`}
			data-row-id={row.id}
			data-dnd-strip
			style={{ "--strip-width": `${stripWidth}px` } as React.CSSProperties}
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
							// fillStripWidths is authoritative: it reconciles the persisted
							// pxWidth targets with "always fill the visible strip".
							style={{ flex }}
						>
							{groups.map((group, groupIndex) => {
								const activeTile = group.tabIds.includes(group.activeTabId)
									? state.tiles[group.activeTabId]
									: state.tiles[group.tabIds[0]!];
								const tabTiles = group.tabIds.map((id) => state.tiles[id]).filter((tile): tile is TileRef => Boolean(tile));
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
										<div className={styles.tileSlot}
											data-dnd-group
											data-group-id={group.id}
											data-dnd-group-index={groupIndex}
											style={slotStyle}>
											{activeTile && (
												<TileWindow
												tile={activeTile}
												focused={state.focusedTileId === activeTile.id}
												subject={subjectOf(activeTile.subjectId)}
												library={library}
												tabs={tabTiles}
												activeTabId={group.activeTabId}
												groupId={group.id}
												onSetActiveTab={(tabId) => onDispatch({ type: "setActiveTab", groupId: group.id, tabId })}
												/* T153 — one pointer drag for docked tabs and windows. */
												onWorkspaceTabDown={beginTabDrag}
												onWorkspaceWindowDown={(event) => beginWindowDrag(event, group.id, activeTile.id)}
												nativeDrag={false}
												onFloat={() => {
													onDispatch({ type: "floatTab", id: activeTile.id, ...(tileFrame(activeTile.id) ? { rect: tileFrame(activeTile.id)! } : {}) });
												}}
												onFocus={() => onDispatch({ type: "focus", id: activeTile.id })}
												onClose={() => onDispatch({ type: "close", id: activeTile.id })}
												onCloseTab={(tabId) => onDispatch({ type: "close", id: tabId })}
												onCycleWidth={() => onDispatch({ type: "cycleWidth", columnId: column.id })}
												onMoveNewColumn={() => onDispatch({ type: "splitTab", id: activeTile.id })}
												onStackPrevious={() => {
													// Same "previous window in reading order" rule as
													// ws-stack: a real vertical split, never a tab join.
													const action = stackBelowPreviousAction(state, activeTile.id);
													if (action) onDispatch(action);
												}}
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
								onPointerDown={(event) => onColumnResizeDown(event, column, index, "left")}
								onPointerMove={onColumnResizeMove}
								onPointerUp={onColumnResizeUp}
								onPointerCancel={onColumnResizeUp}
							/>
							<div
								className={styles.columnResizeHandle}
								data-testid={`column-resize-${column.id}`}
								data-resize-side="right"
								role="separator"
								aria-orientation="vertical"
								aria-label={`Resize column ${column.id}`}
								onPointerDown={(event) => onColumnResizeDown(event, column, index, "right")}
								onPointerMove={onColumnResizeMove}
								onPointerUp={onColumnResizeUp}
								onPointerCancel={onColumnResizeUp}
							/>
						</section>
					);
				})
			)}
		</main>
	);
}

/** T156 — a workflow is a 2D grid: vertically stacked rows, each an
 *  independently scrolling strip of columns. Floats and the drag ghost live at
 *  grid level so they can be seen above every row. */
export function TileStrip(props: TileStripProps) {
	const { state, onDispatch, library, onSetState } = props;
	const gridRef = useRef<HTMLDivElement | null>(null);
	const firstStripRef = useRef<HTMLElement | null>(null);
	const rows = rowsOf(state);

	/** The one drag system for docked tabs and windows, measuring ALL rows. */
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

	const subjectOf = useCallback((subjectId: string): Subject | undefined =>
		library.subjects.find((subject) => subject.id === subjectId), [library.subjects]);

	const openFromRenderer = useCallback((ref: TileRef, opts?: OpenTileOptions) => {
		if (opts?.stackOn) {
			onDispatch({ type: "stackWindow", id: ref.id, ontoId: opts.stackOn, edge: "bottom" });
			return;
		}
		const columnId = typeof opts?.column === "number" ? state.columns[opts.column]?.id : undefined;
		onDispatch({ type: "open", tile: ref, opts: { columnId, focus: opts?.focus } });
	}, [onDispatch, state.columns]);

	const onDockTabOn = useCallback((draggedId: string, ontoId: string) => {
		if (!draggedId || !ontoId || draggedId === ontoId) return;
		const floatKey = Object.entries(state.floating)
			.find(([key, entry]) => key === draggedId || floatingTabIds(key, entry).includes(draggedId))?.[0];
		if (floatKey) onDispatch({ type: "dockTile", id: floatKey, ontoId, activeTabId: draggedId });
		else onDispatch({ type: "joinTab", id: draggedId, ontoId });
	}, [onDispatch, state.floating]);

	const tileFrame = (id: string): FloatRect | undefined => {
		const element = gridRef.current && [...gridRef.current.querySelectorAll<HTMLElement>("[data-tile-id]")]
			.find((candidate) => candidate.dataset.tileId === id);
		if (!element) return undefined;
		const rect = rectOf(element);
		return {
			x: rect.left, y: rect.top,
			width: Math.max(FLOATING_MIN_WIDTH, rect.width),
			height: Math.max(FLOATING_MIN_HEIGHT, rect.height),
		};
	};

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
						/>
						<button
							type="button"
							className={styles.removeRowButton}
							aria-label={`Remove row ${index + 1}`}
							title={`Remove row ${index + 1}`}
							disabled={rows.length === 1 || hasTiles}
							onClick={() => onDispatch({ type: "removeRow", rowId: row.id })}
						>
							×
						</button>
					</div>
				);
			})}

			{/* Floats are fixed-position and outside every column; rendered once
			    at grid level so they float above all rows. */}
			{Object.entries(state.floating).map(([id, entry]) => {
				const tile = state.tiles[id];
				if (!tile) return null;
				return (
					<FloatingWindow
						key={id}
						tile={tile}
						entry={entry}
						tiles={state.tiles}
						columns={state.columns}
						onDockTabOn={onDockTabOn}
						focused={state.focusedTileId === id}
						subject={subjectOf(tile.subjectId)}
						library={library}
						onDispatch={onDispatch}
						onSetState={onSetState}
						onOpenTile={openFromRenderer}
						stripRef={firstStripRef}
					/>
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
