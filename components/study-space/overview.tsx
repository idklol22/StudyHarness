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
	fillStripWidths,
	FALLBACK_STRIP_WIDTH,
	OVERVIEW_CARD_HEIGHT,
	OVERVIEW_ROW_GAP,
	rowsOf,
	floatingTabIds,
	overviewBoxes,
	overviewFloatBoxes,
	overviewScale,
	overviewTarget,
	studySpaceOverviewDropAction,
	type OverviewColumnBox,
	type OverviewDrop,
	type OverviewFloatBox,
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
	/** Authoritative visible strip width (test seam / shared shell measurement). */
	stripWidth?: number;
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
const FALLBACK_TILE_WIDTH = 480;
const FALLBACK_TILE_HEIGHT = 400;
/** Second-row float cards share these constants with `overviewFloatBoxes`. */
const FLOAT_CARD_WIDTH = 200;
const FLOAT_CARD_HEIGHT = 48;
const FLOAT_ROW_GAP = 28;
const FLOAT_ROW_HEIGHT = FLOAT_CARD_HEIGHT;

const finite = (value: number, fallback: number): number =>
	Number.isFinite(value) && value > 0 ? value : fallback;

/** The map key of the float carrying `id`, when the tile is floating. */
function floatKeyFor(state: StudySpaceState, id: string): string | null {
	if (state.floating[id]) return id;
	return Object.entries(state.floating)
		.find(([key, entry]) => floatingTabIds(key, entry).includes(id))?.[0] ?? null;
}

/** Any tab carried by a float counts as floating, not just the map key. */
function isFloatingTile(state: StudySpaceState, id: string): boolean {
	return floatKeyFor(state, id) !== null;
}

/** Resolve the live strip element from its pane without touching TileStrip. */
function resolveStrip(pane: HTMLElement | null): HTMLElement | null {
	return pane?.querySelector<HTMLElement>('[data-testid="study-strip"]') ?? null;
}

/**
 * Marker coordinates live in the SAME unscaled content plane as the cards:
 * the marker is a sibling inside the scaled `overviewContent` element.
 */
/** Bottom of a card, from its last tab; row bands offset `y` by row index. */
function boxHeight(box: OverviewColumnBox): number {
	const last = box.tiles[box.tiles.length - 1];
	return last ? last.y + last.h : OVERVIEW_CARD_HEIGHT;
}

function markerFor(drop: OverviewDrop, boxes: readonly OverviewColumnBox[]): Marker | null {
	if (!boxes.length) return null;
	if (drop.type === "column-edge") {
		const last = boxes[boxes.length - 1]!;
		const x = drop.index >= boxes.length
			? last.x + last.w
			: boxes[Math.max(0, drop.index)]!.x;
		const y = last.y ?? 0;
		return { kind: "edge", x, y, w: 2, h: Math.max(1, boxHeight(last) - y) };
	}
	if (drop.type === "tile") {
		const box = boxes.find((candidate) => candidate.columnId === drop.columnId);
		const tab = box?.tiles.find((candidate) => candidate.tileId === drop.tileId);
		if (!box || !tab) return null;
		return {
			kind: "tile",
			// A thin vertical line on the tab's leading/trailing edge.
			x: box.x + tab.x + (drop.edge === "after" ? tab.w : 0),
			y: tab.y,
			w: 2,
			h: tab.h,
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

export function Overview({ state, onDispatch, stripPaneRef, stripWidth: measuredWidth }: OverviewProps) {
	const surfaceRef = useRef<HTMLDivElement | null>(null);
	const gesture = useRef<CardGesture | null>(null);
	const [drag, setDrag] = useState<{ id: string; title: string; x: number; y: number } | null>(null);
	const [drop, setDrop] = useState<OverviewDrop>({ type: "empty" });
	const [internalWidth, setInternalWidth] = useState(FALLBACK_STRIP_WIDTH);
	// The shell measures once and shares it; standalone use measures here.
	const stripWidth = typeof measuredWidth === "number" && Number.isFinite(measuredWidth)
		? measuredWidth
		: internalWidth;

	const measure = useCallback(() => {
		const strip = resolveStrip(stripPaneRef.current);
		if (!strip) return;
		// Match TileStrip's own measurement: subtract horizontal padding so the
		// overview cards and the live strip use the same visible width.
		let pad = 0;
		if (typeof getComputedStyle === "function") {
			const cs = getComputedStyle(strip);
			pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
		}
		setInternalWidth(strip.clientWidth ? strip.clientWidth - pad : FALLBACK_STRIP_WIDTH);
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
	// 02-T141 — the strip's authoritative fill widths drive the overview cards,
	// so zoomed-out cards match the live strip pixel-for-pixel. Empty columns
	// are pruned by the store; filter any straggler so no empty card is drawn.
	const boxes = useMemo(() => {
		const widths = fillStripWidths(state.columns, stripWidth, GAP);
		return overviewBoxes(state, tileWidth, tileHeight, GAP, widths)
			.filter((box) => box.tiles.length > 0);
	}, [state, tileWidth, tileHeight, stripWidth]);
	// 04-T143 review — floating cards are real drop targets. Boxes are computed
	// by the same pure rule that positions them, so hit-testing needs no DOM
	// measurement and a drop joins the target float instead of a random column.
	const floatBoxes = useMemo(() => overviewFloatBoxes(
		state, boxes, FLOAT_CARD_WIDTH, FLOAT_CARD_HEIGHT, GAP, FLOAT_ROW_GAP,
	), [state, boxes]);
	const floatingCards = floatBoxes
		.map((box) => ({ box, tile: state.tiles[box.tabId] }))
		.filter((entry): entry is { box: (typeof floatBoxes)[number]; tile: TileRef } => Boolean(entry.tile));
	const scale = overviewScale(tileWidth, stripWidth || tileWidth);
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
		if (isFloatingTile(state, id)) {
			// A carried tab has no `floating[id]` entry: raise its whole window.
			onDispatch({ type: "raiseFloat", id: floatKeyFor(state, id)! });
		}
		onDispatch({ type: "setOverview", open: false });
		// Let React commit the focus change before re-measuring the strip.
		requestAnimationFrame(() => scrollFocusedIntoView(resolveStrip(stripPaneRef.current), id));
	}, [onDispatch, stripPaneRef, state]);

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
		const next = overviewTarget(contentPoint(event), boxes, GAP, floatBoxes);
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
			if (drop.type === "float") {
				// A second-row float card is a drop target in its own right:
				// dockTile with ontoId joins its group, for both float and
				// docked sources (the pure action decides the exact path).
				onDispatch(studySpaceOverviewDropAction(state, active.id, drop));
			} else if (isFloatingTile(state, active.id)) {
				// A floating card dropped on a group joins that group's tabs;
				// dropped on a column card (or its edge) it re-docks there.
				const floatKey = floatKeyFor(state, active.id) ?? active.id;
				if (drop.type === "tile") {
					onDispatch({ type: "dockTile", id: floatKey, ontoId: drop.tileId });
				} else {
					const point = contentPoint(event);
					const hit = drop.type === "column-edge"
						? boxes[Math.max(0, Math.min(boxes.length - 1, drop.index))]
						: boxes.find((box) => point.x >= box.x && point.x <= box.x + box.w);
					const columnId = hit?.columnId ?? state.columns[0]?.id;
					if (columnId) onDispatch({ type: "dockTile", id: floatKey, columnId, index: 0, newGroup: true });
					else onDispatch({ type: "focus", id: active.id });
				}
			} else {
				onDispatch(studySpaceOverviewDropAction(state, active.id, drop));
			}
		} else if (active.kind === "tile") {
			// A click without a threshold focuses the tile and zooms back in.
			zoomTo(active.id);
		}
		setDrag(null);
		setDrop({ type: "empty" });
	};

	const focused = state.focusedTileId;
	// T156 — one horizontal band per grid row; the DOM offsets mirror the
	// unscaled y values from `overviewBoxes`, so hit-testing agrees with drawing.
	const rows = rowsOf(state);
	const rowBands = rows
		.map((row, index) => ({
			row,
			index,
			cards: boxes.filter((box) => (box.rowId ?? rows[0]!.id) === row.id),
		}))
		.filter((band) => band.cards.length > 0);
	const contentStyle: CSSProperties = {
		display: "flex",
		flexDirection: "column",
		gap: OVERVIEW_ROW_GAP,
		alignItems: "stretch",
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
					{rowBands.map((band) => (
					<div
						key={band.row.id}
						className={styles.overviewRow}
						data-overview-row-id={band.row.id}
						aria-label={`Row ${band.index + 1}`}
						style={{ gap: GAP, minHeight: tileHeight }}
					>
						<span className={styles.overviewRowLabel} aria-hidden="true">Row {band.index + 1}</span>
					{band.cards.map((box, index) => {
						if (box.tiles.length === 0) return null; // never render an empty column card
						const height = boxHeight(box) - (box.y ?? 0);
						return (
							<div
								key={box.groupId}
								className={styles.overviewColumn}
								data-overview-column-id={box.columnId}
								data-overview-group-id={box.groupId}
								data-overview-row-id={box.rowId}
								style={{ width: box.w, height }}
								onPointerDown={(event) => onCardPointerDown(event, {
									id: box.columnId, kind: "column", title: `Column ${index + 1}`,
								})}
								onPointerMove={onCardPointerMove}
								onPointerUp={onCardPointerUp}
								onPointerCancel={onCardPointerUp}
							>
								<span className={styles.overviewColumnLabel}>Column {index + 1}</span>
								<div className={styles.overviewTabRow}>
									{box.tiles.map((tileBox) => {
										const tile: TileRef | undefined = state.tiles[tileBox.tileId];
										if (!tile) return null;
										return (
											<div
												key={tile.id}
												className={`${styles.overviewTile} ${focused === tile.id ? styles.overviewTileFocused : ""}`}
												data-overview-tile-id={tile.id}
												style={{ top: tileBox.y - (box.y ?? 0), width: tileBox.w, height: tileBox.h }}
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
							</div>
						);
					})}
					</div>
					))}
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
					{floatingCards.length > 0 && (
						<div
							className={styles.overviewFloatRow}
							data-testid="overview-floating-row"
							style={{ height: FLOAT_ROW_HEIGHT }}
						>
							<span className={styles.overviewFloatLabel}>Floating windows</span>
							{floatingCards.map(({ box, tile }) => (
								<div
									key={tile.id}
									className={`${styles.overviewFloatCard} ${focused === tile.id ? styles.overviewTileFocused : ""}`}
									data-overview-tile-id={tile.id}
									data-overview-floating="true"
									style={{
										left: box.x, top: 0,
										width: box.w, height: box.h,
									}}
									onPointerDown={(event) => onCardPointerDown(event, {
										id: tile.id, kind: "tile", title: tile.title,
									})}
									onPointerMove={onCardPointerMove}
									onPointerUp={onCardPointerUp}
									onPointerCancel={onCardPointerUp}
								>
									<span className={styles.overviewTileTitle} title={tile.title}>{tile.title}</span>
								</div>
							))}
						</div>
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
