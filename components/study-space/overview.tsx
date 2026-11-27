"use client";

/**
 * 04-T126 — the Exposé-style overview of the whole horizontal strip.
 *
 * The overlay is a pure projection of StudySpaceState: one column card per
 * column, laid out by the DOM-free `overviewBoxes`, scaled by `overviewScale`.
 * Every gesture ends in a reducer action (never a direct state write); the
 * drop semantics live in the pure core so the strip and the overlay agree.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, CSSProperties } from "react";
import {
	COLUMN_FRACTIONS,
	overviewBoxes,
	overviewScale,
	overviewTarget,
	studySpaceOverviewDropAction,
	type Column,
	type OverviewColumnBox,
	type OverviewDrop,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import styles from "./study-space.module.css";

export interface OverviewProps {
	state: StudySpaceState;
	onDispatch: (action: StudySpaceAction) => void;
	/** The strip pane; the strip itself is queried from it for scroll-into-view. */
	stripPaneRef: React.RefObject<HTMLElement | null>;
}

interface CardGesture {
	id: string;
	kind: "tile" | "column";
	title: string;
	pointerId: number;
	startX: number;
	startY: number;
	started: boolean;
}

interface Marker {
	kind: "edge" | "tile";
	x: number;
	y: number;
	w: number;
	h: number;
}

const DRAG_THRESHOLD = 5;
const GAP = 12;
const MIN_CARD_WIDTH = 120;
const FALLBACK_TILE_WIDTH = 480;
const FALLBACK_TILE_HEIGHT = 400;

const finite = (value: number, fallback: number): number =>
	Number.isFinite(value) && value > 0 ? value : fallback;

/** Resolve the live strip element from its pane without touching TileStrip. */
function resolveStrip(pane: HTMLElement | null): HTMLElement | null {
	return pane?.querySelector<HTMLElement>('[data-testid="study-strip"]') ?? null;
}

/** Effective unscaled card width, identical to `overviewBoxes`. */
function cardWidth(column: Column | undefined, tileWidth: number): number {
	const fraction = column ? COLUMN_FRACTIONS[column.width] : 1;
	return Math.max(MIN_CARD_WIDTH, tileWidth * fraction);
}

/**
 * Marker coordinates live in the SAME unscaled content plane as the cards:
 * the marker is a sibling inside the scaled `overviewContent` element.
 */
/** Bottom of a column card, from the last tile (empty columns still have a stub). */
function boxHeight(box: OverviewColumnBox): number {
	const last = box.tiles[box.tiles.length - 1];
	return last ? last.y + last.h : 90;
}

function markerFor(drop: OverviewDrop, boxes: readonly OverviewColumnBox[]): Marker | null {
	if (!boxes.length) return null;
	if (drop.type === "column-edge") {
		const last = boxes[boxes.length - 1]!;
		const x = drop.index >= boxes.length
			? last.x + last.w
			: boxes[Math.max(0, drop.index)]!.x;
		return { kind: "edge", x, y: 0, w: 2, h: boxHeight(last) };
	}
	if (drop.type === "tile") {
		const box = boxes.find((candidate) => candidate.columnId === drop.columnId);
		const tile = box?.tiles.find((candidate) => candidate.tileId === drop.tileId);
		if (!box || !tile) return null;
		return {
			kind: "tile",
			x: box.x,
			y: drop.edge === "before" ? tile.y : tile.y + tile.h,
			w: box.w,
			h: 1,
		};
	}
	return null;
}

/** Horizontal-only scroll: the strip stays scrollable at the 0.25 scale floor. */
function scrollFocusedIntoView(strip: HTMLElement | null, id: string): void {
	if (!strip) return;
	const element = [...strip.querySelectorAll<HTMLElement>("[data-tile-id]")]
		.find((candidate) => candidate.dataset.tileId === id);
	if (!element) return;
	const stripRect = strip.getBoundingClientRect();
	const tileRect = element.getBoundingClientRect();
	if (tileRect.left < stripRect.left) {
		strip.scrollLeft = Math.max(0, strip.scrollLeft - (stripRect.left - tileRect.left));
	} else if (tileRect.right > stripRect.right) {
		const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
		strip.scrollLeft = Math.min(max, strip.scrollLeft + (tileRect.right - stripRect.right));
	}
}

export function Overview({ state, onDispatch, stripPaneRef }: OverviewProps) {
	const surfaceRef = useRef<HTMLDivElement | null>(null);
	const gesture = useRef<CardGesture | null>(null);
	const [drag, setDrag] = useState<{ id: string; title: string; x: number; y: number } | null>(null);
	const [drop, setDrop] = useState<OverviewDrop>({ type: "empty" });
	const [viewportWidth, setViewportWidth] = useState(0);

	const measure = useCallback(() => {
		const strip = resolveStrip(stripPaneRef.current);
		if (strip) setViewportWidth(strip.clientWidth || 0);
	}, [stripPaneRef]);

	useEffect(() => {
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const strip = resolveStrip(stripPaneRef.current);
		if (!strip) return;
		const observer = new ResizeObserver(measure);
		observer.observe(strip);
		return () => observer.disconnect();
	}, [measure, stripPaneRef]);

	const tileWidth = FALLBACK_TILE_WIDTH;
	const tileHeight = finite(resolveStrip(stripPaneRef.current)?.clientHeight ?? 0, FALLBACK_TILE_HEIGHT);
	const boxes = useMemo(() => overviewBoxes(state, tileWidth, tileHeight, GAP), [state, tileHeight]);
	const scale = overviewScale(tileWidth, viewportWidth || tileWidth);
	const marker = drag ? markerFor(drop, boxes) : null;

	/** Convert a viewport point to unscaled overview content coordinates. */
	const contentPoint = useCallback((event: ReactPointerEvent): { x: number; y: number } => {
		const surface = surfaceRef.current;
		const rect = surface?.getBoundingClientRect();
		if (!rect) return { x: event.clientX, y: event.clientY };
		return {
			x: (event.clientX - rect.left + (surface?.scrollLeft ?? 0)) / (scale || 1),
			y: (event.clientY - rect.top) / (scale || 1),
		};
	}, [scale]);

	const zoomTo = useCallback((id: string) => {
		onDispatch({ type: "focus", id });
		onDispatch({ type: "setOverview", open: false });
		// Let React commit the focus change before re-measuring the strip.
		requestAnimationFrame(() => scrollFocusedIntoView(resolveStrip(stripPaneRef.current), id));
	}, [onDispatch, stripPaneRef]);

	const closeTile = useCallback((id: string) => {
		onDispatch({ type: "close", id });
	}, [onDispatch]);

	/* ---- Pointer gestures: 5px threshold, left button only ---- */
	const onCardPointerDown = (
		event: ReactPointerEvent<HTMLElement>,
		card: Pick<CardGesture, "id" | "kind" | "title">,
	) => {
		if (event.button !== 0 || !(event.buttons & 1)) return;
		const target = event.target as HTMLElement;
		if (target.closest("[data-overview-close]")) return;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		gesture.current = {
			...card, pointerId: event.pointerId, started: false,
			startX: event.clientX, startY: event.clientY,
		};
	};

	const onCardPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		const distance = Math.hypot(event.clientX - active.startX, event.clientY - active.startY);
		if (!active.started && distance <= DRAG_THRESHOLD) return;
		if (!(event.buttons & 1)) { onCardPointerUp(event); return; }
		active.started = true;
		const next = overviewTarget(contentPoint(event), boxes, GAP);
		setDrop(next);
		setDrag({ id: active.id, title: active.title, x: event.clientX + 12, y: event.clientY + 12 });
	};

	const onCardPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		gesture.current = null;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		if (active.started) {
			onDispatch(studySpaceOverviewDropAction(state, active.id, drop));
		} else if (active.kind === "tile") {
			// A click without a threshold focuses the tile and zooms back in.
			zoomTo(active.id);
		}
		setDrag(null);
		setDrop({ type: "empty" });
	};

	const focused = state.focusedTileId;
	const contentStyle: CSSProperties = {
		display: "flex",
		alignItems: "flex-start",
		gap: GAP,
		transform: `scale(${scale})`,
		transformOrigin: "top left",
		width: "max-content",
	};

	return (
		<div
			className={styles.overview}
			data-testid="study-overview"
			role="dialog"
			aria-label="Workspace overview"
			tabIndex={-1}
			onClick={(event) => {
				if (event.target === event.currentTarget || event.target === surfaceRef.current) {
					onDispatch({ type: "setOverview", open: false });
				}
			}}
		>
			<div ref={surfaceRef} className={styles.overviewSurface}>
				<div className={styles.overviewContent} style={contentStyle}>
					{boxes.map((box, index) => {
						const column = state.columns[index];
						if (!column) return null;
						const height = boxHeight(box);
						return (
							<div
								key={box.columnId}
								className={styles.overviewColumn}
								data-overview-column-id={box.columnId}
								style={{ width: box.w, height }}
								onPointerDown={(event) => onCardPointerDown(event, {
									id: box.columnId, kind: "column", title: `Column ${index + 1}`,
								})}
								onPointerMove={onCardPointerMove}
								onPointerUp={onCardPointerUp}
								onPointerCancel={onCardPointerUp}
							>
								<span className={styles.overviewColumnLabel}>Column {index + 1}</span>
								{box.tiles.map((tileBox) => {
									const tile: TileRef | undefined = state.tiles[tileBox.tileId];
									if (!tile) return null;
									return (
										<div
											key={tile.id}
											className={`${styles.overviewTile} ${focused === tile.id ? styles.overviewTileFocused : ""}`}
											data-overview-tile-id={tile.id}
											style={{ top: tileBox.y, height: tileBox.h, left: 0, width: cardWidth(column, tileWidth) }}
											onPointerDown={(event) => onCardPointerDown(event, {
												id: tile.id, kind: "tile", title: tile.title,
											})}
											onPointerMove={onCardPointerMove}
											onPointerUp={onCardPointerUp}
											onPointerCancel={onCardPointerUp}
										>
											<span className={styles.overviewTileTitle} title={tile.title}>{tile.title}</span>
											<button
												type="button"
												className={styles.overviewClose}
												data-overview-close={tile.id}
												aria-label={`Close ${tile.title}`}
												onPointerDown={(event) => event.stopPropagation()}
												onClick={(event) => { event.stopPropagation(); closeTile(tile.id); }}
											>
												×
											</button>
										</div>
									);
								})}
							</div>
						);
					})}
					{marker && (
						<div
							className={styles.overviewMarker}
							aria-hidden="true"
							style={{
								left: marker.x, top: marker.y,
								width: marker.kind === "edge" ? 2 : marker.w,
								height: marker.kind === "edge" ? marker.h : 1,
								background: marker.kind === "edge" ? "var(--color-ring)" : undefined,
							}}
						/>
					)}
				</div>
			</div>
			{drag && (
				<div className={styles.overviewGhost} style={{ left: drag.x, top: drag.y }} aria-hidden="true">
					{drag.title}
				</div>
			)}
		</div>
	);
}
