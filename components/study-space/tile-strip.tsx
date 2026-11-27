"use client";

/**
 * T125 — the endless horizontal strip. It measures the viewport for the
 * `--strip-width` unit, lays out columns (with at most two stacked tiles),
 * and owns every pointer gesture: background pan, title-bar drag/drop,
 * trackpad scrolling and split-height dragging.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import type { Library, Subject } from "@/src/core";
import {
	COLUMN_FRACTIONS,
	type Column,
	type DropTarget,
	type OpenTileOptions,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import { dropTargetFromPoint, scrollLeftForDrag, type ColumnBox, type Rect, type TileBox } from "@/src/core/study-space/geometry.ts";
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
}

interface PanGesture { x: number; scrollLeft: number }
interface TileGesture { id: string; pointerId: number; startX: number; startY: number; started: boolean; width: number; title: string }
interface SplitGesture { columnId: string; pointerId: number; rect: Rect }

const DRAG_THRESHOLD = 5;
const FALLBACK_STRIP_WIDTH = 1200;

function rectOf(element: Element): Rect {
	const r = element.getBoundingClientRect();
	return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

function targetStyle(rect: Rect, kind: "edge" | "stack" | "background"): React.CSSProperties {
	if (kind === "edge") {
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
	return {
		position: "fixed",
		left: rect.left,
		top: rect.top,
		width: Math.max(0, rect.width),
		height: Math.max(0, rect.height),
		border: "1px solid var(--color-accent)",
		background: "color-mix(in srgb, var(--color-accent) 12%, transparent)",
		borderRadius: 10,
		pointerEvents: "none",
		zIndex: 61,
	};
}

export function TileStrip({
	state, onDispatch, library, pendingColumnId, dragging, onDraggingChange, onFocusColumn, onSetState,
}: TileStripProps) {
	const librarySubjects = library.subjects;
	const stripRef = useRef<HTMLElement | null>(null);
	const pan = useRef<PanGesture | null>(null);
	const tileGesture = useRef<TileGesture | null>(null);
	const splitGesture = useRef<SplitGesture | null>(null);
	const [stripWidth, setStripWidth] = useState(FALLBACK_STRIP_WIDTH);
	const [panning, setPanning] = useState(false);

	// `--strip-width` is the visible width of the strip, not of its scroll content.
	useEffect(() => {
		const element = stripRef.current;
		if (!element) return;
		// Content width: clientWidth includes the strip's own horizontal padding.
		const update = () => {
			const cs = getComputedStyle(element);
			const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
			setStripWidth(element.clientWidth ? element.clientWidth - pad : FALLBACK_STRIP_WIDTH);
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

	/* ---- Trackpad two-finger horizontal scroll ---- */
	const onWheel = (event: ReactWheelEvent<HTMLElement>) => {
		if (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
		const element = stripRef.current;
		if (!element) return;
		const delta = event.deltaX || event.deltaY;
		element.scrollLeft += delta;
	};

	/* ---- Title-bar drag / drop ---- */
	const measure = () => {
		const strip = stripRef.current;
		if (!strip) return { columns: [] as ColumnBox[], tiles: [] as TileBox[] };
		const columns: ColumnBox[] = [];
		for (const element of strip.querySelectorAll<HTMLElement>("[data-column-id]")) {
			const id = element.dataset.columnId;
			if (!id) continue;
			columns.push({ id, tileIds: [], rect: rectOf(element) });
		}
		const tiles: TileBox[] = [];
		for (const element of strip.querySelectorAll<HTMLElement>("[data-tile-id]")) {
			const id = element.dataset.tileId;
			if (!id) continue;
			const rect = rectOf(element);
			tiles.push({ id, rect });
			const column = columns.find((candidate) =>
				rect.left >= candidate.rect.left - 1 && rect.right <= candidate.rect.right + 1);
			column?.tileIds.push(id);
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
			id: tile.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
			started: false, width: rect.width, title: tile.title,
		};
		onDispatch({ type: "focus", id: tile.id });
	};

	const onTitlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const gesture = tileGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		const distance = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
		if (!gesture.started && distance <= DRAG_THRESHOLD) return;
		gesture.started = true;
		const { columns, tiles } = measure();
		const target = dropTargetFromPoint({ x: event.clientX, y: event.clientY }, columns, tiles);
		onDraggingChange({
			id: gesture.id, title: gesture.title, width: gesture.width,
			x: event.clientX + 12, y: event.clientY + 12, target,
		});
	};

	const onTitlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
		const gesture = tileGesture.current;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		tileGesture.current = null;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		const target = dragging?.target ?? null;
		if (gesture.started && target) {
			if (target.kind === "stack") onDispatch({ type: "stackTile", id: gesture.id, ontoId: target.tileId });
			else onDispatch({ type: "moveTile", id: gesture.id, toColumnId: target.columnId, newColumn: true });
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
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
	};

	const hasTiles = Object.keys(state.tiles).length > 0;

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
				state.columns.map((column) => {
					const tiles = column.tileIds.map((id) => state.tiles[id]).filter((tile): tile is TileRef => Boolean(tile));
					return (
						<section
							key={column.id}
							className={styles.column}
							data-column-id={column.id}
							// Fractions share the gaps: two 1/2 columns plus one 12px gap fill the strip exactly.
							style={{ flex: `0 0 calc((var(--strip-width) + 12px) * ${COLUMN_FRACTIONS[column.width]} - 12px)` }}
						>
							{tiles.length === 0 ? (
								<button
									type="button"
									className={`${styles.emptyColumn} ${pendingColumnId === column.id ? styles.emptyColumnActive : ""}`}
									onClick={() => onFocusColumn(column.id)}
								>
									Drop a file here
								</button>
							) : (
								tiles.map((tile, index) => (
									<div key={tile.id} className={styles.tileSlot}
										style={index === 0 && tiles.length > 1
											? { flex: `0 0 calc((100% - 10px) * ${column.split})` }
											: { flex: 1 }}>
										{index > 0 && (
											<div className={styles.splitDivider} role="separator" aria-orientation="horizontal"
												aria-label="Resize stacked tiles"
												data-testid={`split-${column.id}`}
												onPointerDown={(event) => onSplitPointerDown(event, column)}
												onPointerMove={onSplitPointerMove}
												onPointerUp={onSplitPointerUp}
												onPointerCancel={onSplitPointerUp} />
										)}
										<TileWindow
											tile={tile}
											focused={state.focusedTileId === tile.id}
											subject={subjectOf(tile.subjectId)}
											onFocus={() => onDispatch({ type: "focus", id: tile.id })}
											onClose={() => onDispatch({ type: "close", id: tile.id })}
											onCycleWidth={() => onDispatch({ type: "cycleWidth", columnId: column.id })}
											onMoveNewColumn={() => onDispatch({ type: "splitTile", id: tile.id })}
											onStackPrevious={() => {
												const previous = state.columns[state.columns.indexOf(column) - 1]?.tileIds.at(-1);
												if (previous) onDispatch({ type: "stackTile", id: tile.id, ontoId: previous });
											}}
											onSetState={onSetState}
											onOpenTile={openFromRenderer}
											onTitlePointerDown={onTitlePointerDown}
											onTitlePointerMove={onTitlePointerMove}
											onTitlePointerUp={onTitlePointerUp}
										/>
									</div>
								))
							)}
						</section>
					);
				})
			)}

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
