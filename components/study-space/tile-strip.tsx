"use client";

/**
 * T125 — the endless horizontal strip. It measures the viewport for the
 * `--strip-width` unit, lays out columns (with at most two stacked tiles),
 * and owns every pointer gesture: background pan, title-bar drag/drop,
 * trackpad scrolling and split-height dragging.
 *
 * T139 — floating tiles render in fixed-position shells above the strip;
 * drag, resize and edge-snap live here so the pure store stays DOM-free.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import type { Library, Subject } from "@/src/core";
import {
	COLUMN_FRACTIONS,
	COLUMN_MIN_WIDTH,
	FALLBACK_STRIP_WIDTH,
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	STUDY_SPACE_FLOAT_KEY,
	columnTileIds,
	fillStripWidths,
	floatingDecision,
	floatingTabIds,
	groupForTile,
	resizeFloatFrame,
	stackInsertIndex,
	widthFromLeftPointer,
	widthFromPointer,
	type Column,
	type DropTarget,
	type FloatRect,
	type FloatEdge as CoreFloatEdge,
	type FloatingTile,
	type OpenTileOptions,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import { dropTargetFromPoint, newColumnPlacement, scrollLeftForDrag, type ColumnBox, type Rect, type TabBox, type TileBox } from "@/src/core/study-space/geometry.ts";
import { TileWindow } from "./tile-window.tsx";
import styles from "./study-space.module.css";

/** The drag ghost/marker descriptor, owned by the shell but updated here. */
export interface TileDragging {
	id: string;
	title: string;
	width: number;
	x: number;
	y: number;
	target: DropTarget | null;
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
interface TileGesture {
	id: string;
	pointerId: number;
	/** Pointerdown/current points feed the pure `floatingDecision` helper. */
	start: { x: number; y: number };
	point: { x: number; y: number };
	buttons: number;
	shiftKey: boolean;
	threshold: number;
	started: boolean;
	/** Measured docked window rect, used for the new float's frame. */
	rect: FloatRect;
	title: string;
}
interface SplitGesture { columnId: string; pointerId: number; rect: Rect }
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

function targetStyle(rect: Rect, kind: "edge" | "stack" | "tab" | "background"): React.CSSProperties {
	if (kind === "edge" || kind === "tab") {
		return {
			position: "fixed",
			left: rect.left,
			top: rect.top,
			width: 2,
			height: Math.max(0, rect.height),
			background: "var(--color-accent)",
			pointerEvents: "none",
			zIndex: 61,
		};
	}
	if (kind === "stack") {
		return {
			position: "fixed",
			left: rect.left,
			top: rect.top,
			width: Math.max(0, rect.width),
			height: 1,
			background: "var(--color-accent)",
			pointerEvents: "none",
			zIndex: 61,
		};
	}
	// A plain background drop is a thin insertion line at the nearest column
	// edge — never a phantom empty column. Reuse the same 2px accent line as an
	// edge target (geometry.ts resolves the nearest edge into `marker`).
	return {
		position: "fixed",
		left: rect.left,
		top: rect.top,
		width: 2,
		height: Math.max(0, rect.height),
		background: "var(--color-accent)",
		pointerEvents: "none",
		zIndex: 61,
	};
}

export function TileStrip({
	state, onDispatch, library, pendingColumnId, dragging, onDraggingChange, onFocusColumn, onSetState,
	stripWidth: measuredWidth,
}: TileStripProps) {
	const [internalWidth, setInternalWidth] = useState(FALLBACK_STRIP_WIDTH);
	// A supplied width is the test seam (and lets the shell share one measure);
	// otherwise the strip measures its own visible client width below.
	const stripWidth = typeof measuredWidth === "number" && Number.isFinite(measuredWidth)
		? measuredWidth
		: internalWidth;
	const stripRef = useRef<HTMLElement | null>(null);
	const pan = useRef<PanGesture | null>(null);
	const tileGesture = useRef<TileGesture | null>(null);
	const tabGesture = useRef<{ id: string; pointerId: number } | null>(null);
	const splitGesture = useRef<SplitGesture | null>(null);
	const columnResize = useRef<ColumnResizeGesture | null>(null);
	const [panning, setPanning] = useState(false);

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
			onDispatch({ type: "stackTile", id: ref.id, ontoId: opts.stackOn });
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

	/* ---- Trackpad two-finger horizontal scroll ---- */
	const onWheel = (event: ReactWheelEvent<HTMLElement>) => {
		if (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
		const element = stripRef.current;
		if (!element) return;
		const delta = event.deltaX || event.deltaY;
		element.scrollLeft += delta;
	};

	/* ---- Title-bar drag / drop (docked tiles) ---- */
	const measure = () => {
		const strip = stripRef.current;
		if (!strip) return { columns: [] as ColumnBox[], tiles: [] as TileBox[] };
		const columns: ColumnBox[] = [];
		for (const element of strip.querySelectorAll<HTMLElement>("[data-column-id]")) {
			const id = element.dataset.columnId;
			if (!id) continue;
			columns.push({ id, rect: rectOf(element) });
		}
		// 03-T142 — collect tile ids through columnTileIds: only the active tab
		// of each group has a rendered tile element to measure. Each tile also
		// reports its tab strip so a drop on a tab is a reorder, not a new column.
		const tiles: TileBox[] = [];
		for (const element of strip.querySelectorAll<HTMLElement>("[data-tile-id]")) {
			const id = element.dataset.tileId;
			const groupId = element.dataset.groupId;
			if (!id || !groupId) continue;
			const tabBoxes: TabBox[] = [];
			for (const tab of element.querySelectorAll<HTMLElement>("[data-tab-id]")) {
				const tabId = tab.dataset.tabId;
				if (!tabId) continue;
				tabBoxes.push({ id: tabId, rect: rectOf(tab) });
			}
			tiles.push({ id, rect: rectOf(element), ...(tabBoxes.length ? { tabs: tabBoxes } : {}) });
		}
		return { columns, tiles };
	};

	const onTitlePointerDown = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
		const tile = state.tiles[id];
		if (!tile) return;
		if (event.button !== 0) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		const rect = rectOf(event.currentTarget.closest("[data-tile-id]") ?? event.currentTarget);
		tileGesture.current = {
			id: tile.id,
			pointerId: event.pointerId,
			start: { x: event.clientX, y: event.clientY },
			point: { x: event.clientX, y: event.clientY },
			buttons: event.buttons,
			shiftKey: event.shiftKey,
			threshold: DRAG_THRESHOLD,
			started: false,
			rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
			title: tile.title,
		};
		onDispatch({ type: "focus", id: tile.id });
	};

	const onTitlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const gesture = tileGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		gesture.point = { x: event.clientX, y: event.clientY };
		gesture.buttons = event.buttons;
		gesture.shiftKey = event.shiftKey;
		const distance = Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y);
		if (!gesture.started && distance <= DRAG_THRESHOLD) return;
		gesture.started = true;
		const { columns, tiles } = measure();
		const target = dropTargetFromPoint({ x: event.clientX, y: event.clientY }, columns, tiles);
		onDraggingChange({
			id: gesture.id, title: gesture.title, width: gesture.rect.width,
			x: event.clientX + 12, y: event.clientY + 12, target,
		});
	};

	const onTitlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
		const gesture = tileGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		tileGesture.current = null;
		if (hasPointerCapture(event.currentTarget, event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		const point = { x: event.clientX, y: event.clientY };
		const strip = stripRef.current;
		const stripRect = strip ? rectOf(strip) : null;
		const decision = stripRect
			? floatingDecision({
				id: gesture.id, start: gesture.start, point, started: gesture.started,
				threshold: DRAG_THRESHOLD, buttons: event.buttons || 1, shiftKey: event.shiftKey,
			}, {
				left: stripRect.left, top: stripRect.top, width: stripRect.width, height: stripRect.height,
			}, { wasDocked: true })
			: { kind: "none" as const };
		if (gesture.started && decision.kind === "float") {
			// The measured docked window keeps its grab offset; the ghost and
			// its insert-line marker disappear with the float.
			onDispatch({
				type: "floatTab",
				id: gesture.id,
				rect: frameFromDrag({
					left: gesture.rect.x, top: gesture.rect.y,
					right: gesture.rect.x + gesture.rect.width,
					bottom: gesture.rect.y + gesture.rect.height,
					width: gesture.rect.width, height: gesture.rect.height,
				}, gesture.start, point),
			});
			onDraggingChange(null);
			return;
		}
		if (gesture.started && decision.kind === "dock") {
			const columnId = decision.targetColumnId ?? state.columns[0]?.id;
			if (columnId) onDispatch({ type: "moveTile", id: gesture.id, toColumnId: columnId, index: 0 });
			onDraggingChange(null);
			return;
		}
		const target = dragging?.target ?? null;
		if (gesture.started && target) {
			if (target.kind === "stack") {
				// Drop on a tile's middle band: reorder into that group at the
				// slot immediately before/after the hovered tab. The index is
				// computed AFTER removing the source, so a source already ahead
				// of the target shifts one slot left.
				const at = stackInsertIndex(state, gesture.id, target.tileId, target.before);
				const home = at >= 0 ? groupForTile(state, target.tileId) : undefined;
				if (home) onDispatch({ type: "reorderTab", id: gesture.id, toGroupId: home.group.id, index: at });
				else onDispatch({ type: "joinTab", id: gesture.id, ontoId: target.tileId });
			} else {
				// A column edge or background drop inserts a NEW column. Use the
				// pure placement rule so it lands on-screen and fully visible.
				const strip = stripRef.current;
				const view = strip
					? { scrollLeft: strip.scrollLeft, width: strip.clientWidth, gap: 12 }
					: { scrollLeft: 0, width: stripWidth, gap: 12 };
				const placement = newColumnPlacement(state, view, target.columnId);
				// The reducer inserts the fresh column immediately right of
				// `toColumnId`, so the placement index maps to that anchor.
				const anchor = placement.index > 0 ? state.columns[placement.index - 1]?.id : undefined;
				onDispatch({ type: "moveTile", id: gesture.id, toColumnId: anchor ?? target.columnId, newColumn: true });
				// Reveal the new column after the store commits.
				if (strip) requestAnimationFrame(() => { strip.scrollLeft = placement.scrollLeft; });
			}
		}
		onDraggingChange(null);
	};

	/* ---- Tab-strip pointer drag (5px threshold) → reorderTab ---- */
	const tabDropAt = (event: ReactPointerEvent<HTMLElement>, id: string, width: number, title: string): DropTarget => {
		const { columns, tiles } = measure();
		const target = dropTargetFromPoint({ x: event.clientX, y: event.clientY }, columns, tiles);
		if (target?.kind === "tab" || target?.kind === "stack") {
			onDraggingChange({ id, title, width, x: event.clientX + 12, y: event.clientY + 12, target });
		} else {
			onDraggingChange({ id, title, width, x: event.clientX + 12, y: event.clientY + 12, target: null });
		}
		return target;
	};

	const onTabDragStart = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
		const tile = state.tiles[id];
		if (!tile) return;
		tabGesture.current = { id, pointerId: event.pointerId };
		const strip = event.currentTarget.closest<HTMLElement>("[data-tile-id]");
		tabDropAt(event, id, strip ? rectOf(strip).width : 120, tile.title);
	};

	const onTabDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = tabGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		tabDropAt(event, gesture.id, 120, state.tiles[gesture.id]?.title ?? "");
	};

	const onTabDragEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = tabGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		tabGesture.current = null;
		// Resolve at the drop point itself: the render-time `dragging` snapshot
		// can lag one pointermove behind under rapid gestures.
		const { columns, tiles } = measure();
		const target = dropTargetFromPoint({ x: event.clientX, y: event.clientY }, columns, tiles);
		if (target?.kind === "tab" || target?.kind === "stack") {
			const ontoId = target.kind === "tab" ? target.tabId : target.tileId;
			const home = groupForTile(state, ontoId);
			if (home) {
				const index = stackInsertIndex(state, gesture.id, ontoId, target.before);
				if (index >= 0) {
					onDispatch({ type: "reorderTab", id: gesture.id, toGroupId: home.group.id, index });
				}
			}
		}
		onDraggingChange(null);
	};

	/* ---- Split divider drag ---- */
	const onSplitPointerDown = (event: ReactPointerEvent<HTMLDivElement>, column: Column) => {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		const parent = event.currentTarget.parentElement;
		if (!parent) return;
		splitGesture.current = { columnId: column.id, pointerId: event.pointerId, rect: rectOf(parent) };
	};

	const onSplitPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const gesture = splitGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId || !(event.buttons & 1)) return;
		event.stopPropagation();
		const fraction = (event.clientY - gesture.rect.top) / Math.max(1, gesture.rect.height);
		onDispatch({ type: "setSplit", columnId: gesture.columnId, split: fraction });
	};

	const onSplitPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!splitGesture.current) return;
		splitGesture.current = null;
		event.stopPropagation();
		if (hasPointerCapture(event.currentTarget, event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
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
		const neighbour = state.columns[neighbourIndex];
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

	const hasTiles = Object.keys(state.tiles).length > 0;
	// 02-T141 — the resolved widths are the single source of truth for CSS:
	// they fill the measured strip exactly (or scroll at the 240px floor).
	const filledWidths = fillStripWidths(state.columns, stripWidth, 12);

	return (
		<main
			ref={stripRef}
			className={`${styles.strip} ${panning ? styles.stripPanning : ""}`}
			data-testid="study-strip"
			style={{ "--strip-width": `${stripWidth}px` } as React.CSSProperties}
			onPointerDown={onBackgroundPointerDown}
			onPointerMove={onStripPointerMove}
			onPointerUp={endPan}
			onPointerCancel={endPan}
			onWheel={onWheel}
		>
			{!hasTiles ? (
				<div className={styles.emptyStrip}>Open a file from the left to start your workspace.</div>
			) : (
				state.columns.map((column, index) => {
					const groups = column.groups;
					const flex = `0 0 ${filledWidths[index] ?? COLUMN_MIN_WIDTH}px`;
					return (
						<section
							key={column.id}
							className={styles.column}
							data-column-id={column.id}
							// fillStripWidths is authoritative: it reconciles the persisted
							// pxWidth targets with "always fill the visible strip".
							style={{ flex }}
						>
							{groups.map((group, groupIndex) => {
								const activeTile = group.tabIds.includes(group.activeTabId)
									? state.tiles[group.activeTabId]
									: state.tiles[group.tabIds[0]!];
								const tabTiles = group.tabIds.map((id) => state.tiles[id]).filter((tile): tile is TileRef => Boolean(tile));
								return (
									<div key={group.id} className={styles.tileSlot}
										style={groupIndex === 0 && groups.length > 1
											? { flex: `0 0 calc((100% - 10px) * ${column.split})` }
											: { flex: 1 }}>
										{groupIndex > 0 && (
											<div className={styles.splitDivider} role="separator" aria-orientation="horizontal"
												aria-label="Resize stacked groups"
												data-testid={`split-${column.id}`}
												onPointerDown={(event) => onSplitPointerDown(event, column)}
												onPointerMove={onSplitPointerMove}
												onPointerUp={onSplitPointerUp}
												onPointerCancel={onSplitPointerUp} />
										)}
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
												onTabDragStart={onTabDragStart}
												onTabDragMove={onTabDragMove}
												onTabDragEnd={onTabDragEnd}
												onReorderTab={(tabId, toIndex) => onDispatch({ type: "reorderTab", id: tabId, toGroupId: group.id, index: toIndex })}
												onFloat={() => {
													onDispatch({ type: "floatTab", id: activeTile.id, ...(tileFrame(activeTile.id) ? { rect: tileFrame(activeTile.id)! } : {}) });
												}}
												onTabFloat={(tabId, point, start) => {
													const frame = tileFrame(activeTile.id) ?? { x: 0, y: 0, width: 480, height: 320 };
													onDispatch({
														type: "floatTab", id: tabId,
														rect: frameFromDrag(rectFromFrame(frame), start, point),
													});
												}}
												onTabDockOn={onDockTabOn}
												onFocus={() => onDispatch({ type: "focus", id: activeTile.id })}
												onClose={() => onDispatch({ type: "close", id: activeTile.id })}
												onCloseTab={(tabId) => onDispatch({ type: "close", id: tabId })}
												onCycleWidth={() => onDispatch({ type: "cycleWidth", columnId: column.id })}
												onMoveNewColumn={() => onDispatch({ type: "splitTab", id: activeTile.id })}
												onStackPrevious={() => {
													const previous = state.columns[index - 1]?.groups.at(-1)?.activeTabId;
													if (previous) onDispatch({ type: "joinTab", id: activeTile.id, ontoId: previous });
												}}
												onSetState={onSetState}
												onOpenTile={openFromRenderer}
												onTitlePointerDown={onTitlePointerDown}
												onTitlePointerMove={onTitlePointerMove}
												onTitlePointerUp={onTitlePointerUp}
											/>
										)}
									</div>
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
						stripRef={stripRef}
					/>
				);
			})}

			{dragging && (
				<>
					<div className={styles.ghost} style={{ left: dragging.x, top: dragging.y, width: dragging.width }}>
						{dragging.title}
					</div>
					{dragging.target && (
						<div style={targetStyle(dragging.target.marker, dragging.target.kind)} aria-hidden="true" />
					)}
				</>
			)}
		</main>
	);
}
