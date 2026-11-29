"use client";

/**
 * 02-T148 — the third zoom stage: every named workflow as a live thumbnail.
 *
 * The cards are a pure projection of each workflow's StudySpaceState (the same
 * `fillStripWidths` / `overviewBoxes` / `overviewScale` pair the overview uses).
 * No screenshots and no tile renderers are mounted; every gesture ends in a
 * root workflow action.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
	clampDragLabel,
	fillStripWidths,
	overviewBoxes,
	overviewScale,
	workflowDropAction,
	WORKFLOW_NAME_MAX,
	type StudySpaceState,
	type WorkflowAction,
	type WorkflowState,
} from "@/src/core";
import styles from "./study-space.module.css";

export interface WorkflowSwitcherProps {
	state: WorkflowState;
	onDispatch: (action: WorkflowAction) => void;
}

const DRAG_THRESHOLD = 5;
const GAP = 12;
const MAX_BANDS = 12;
// `.workflowCard` is at least 280px wide (content-box) and `.workflowThumbnail`
// is inset by 8px margins plus a 1px border on each side. Lay the bands out in
// that *content* box — not the card's outer width — so a single full-width
// column is not clipped at the right edge.
const THUMB_CARD_WIDTH = 280;
const THUMB_INSET = 8 + 1;
const THUMB_VIEWPORT = THUMB_CARD_WIDTH - THUMB_INSET * 2; // 262
const THUMB_TILE_WIDTH = 480;
const THUMB_TILE_HEIGHT = 300;

export interface Band {
	tileId: string;
	title: string;
	left: number;
	top: number;
	width: number;
	height: number;
}

interface BandGesture {
	tileId: string;
	fromWorkflowId: string;
	title: string;
	pointerId: number;
	startX: number;
	startY: number;
	started: boolean;
}

/** Deterministic miniature of one grid: up to 12 tile bands in reading order. */
export function workflowThumbnailBands(grid: StudySpaceState): Band[] {
	const widths = fillStripWidths(grid.columns, THUMB_VIEWPORT, GAP);
	const boxes = overviewBoxes(grid, THUMB_TILE_WIDTH, THUMB_TILE_HEIGHT, GAP, widths)
		.filter((box) => box.tiles.length > 0);
	const contentWidth = boxes.reduce((max, box) => Math.max(max, box.x + box.w), THUMB_TILE_WIDTH);
	const scale = overviewScale(contentWidth, THUMB_VIEWPORT);
	const bands: Band[] = [];
	for (const box of boxes) {
		for (const tab of box.tiles) {
			bands.push({
				tileId: tab.tileId,
				title: grid.tiles[tab.tileId]?.title ?? tab.tileId,
				left: box.x * scale,
				top: tab.y * scale,
				width: Math.max(6, box.w * scale),
				height: Math.max(4, tab.h * scale * 0.6),
			});
		}
	}
	return bands.slice(0, MAX_BANDS);
}

/** How many tile bands are hidden behind the `+N more` label. */
export function workflowThumbnailExtraCount(grid: StudySpaceState): number {
	const boxes = overviewBoxes(grid, THUMB_TILE_WIDTH, THUMB_TILE_HEIGHT, GAP)
		.filter((box) => box.tiles.length > 0);
	const total = boxes.reduce((count, box) => count + box.tiles.length, 0);
	return Math.max(0, total - MAX_BANDS);
}

/**
 * Resolve the card under a pointer. A real `elementFromPoint` is authoritative:
 * no card ancestor means the drop landed on the scrim or a gap and must be a
 * no-op, even if a card was hovered earlier in the gesture. The hover fallback
 * exists only for DOM shims that do not implement `elementFromPoint`.
 */
function targetCardId(event: ReactPointerEvent, hovered: string | null): string | null {
	const point = document as Document & {
		elementFromPoint?: (x: number, y: number) => Element | null;
	};
	if (typeof point.elementFromPoint === "function") {
		const element = point.elementFromPoint(event.clientX, event.clientY);
		return element?.closest?.("[data-workflow-card-id]")?.getAttribute("data-workflow-card-id") ?? null;
	}
	return hovered;
}

export function WorkflowSwitcher({ state, onDispatch }: WorkflowSwitcherProps) {
	const gesture = useRef<BandGesture | null>(null);
	const hovered = useRef<string | null>(null);
	const suppressClick = useRef(false);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [drag, setDrag] = useState<{ title: string; x: number; y: number } | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	// Uncontrolled field: the live text is always readable from the DOM, the
	// same way the other commit-on-blur inputs in this app are driven.
	const draft = useRef("");

	useEffect(() => {
		if (editingId) inputRef.current?.focus?.();
	}, [editingId]);

	const commitName = useCallback((value?: string) => {
		if (!editingId) return;
		const name = (value ?? draft.current).trim();
		if (name) onDispatch({ type: "renameWorkflow", id: editingId, name });
		setEditingId(null);
	}, [editingId, onDispatch]);

	const select = useCallback((id: string) => {
		if (suppressClick.current) {
			suppressClick.current = false;
			return;
		}
		onDispatch({ type: "selectWorkflow", id });
	}, [onDispatch]);

	const onBandPointerDown = (
		event: ReactPointerEvent<HTMLElement>,
		band: Band,
		workflowId: string,
	) => {
		if (event.button !== 0 || !(event.buttons & 1)) return;
		suppressClick.current = false;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture?.(event.pointerId);
		gesture.current = {
			tileId: band.tileId,
			fromWorkflowId: workflowId,
			title: band.title,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			started: false,
		};
	};

	const onCardPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		const distance = Math.hypot(event.clientX - active.startX, event.clientY - active.startY);
		if (!active.started && distance <= DRAG_THRESHOLD) return;
		if (!(event.buttons & 1)) {
			onCardPointerUp(event);
			return;
		}
		active.started = true;
		setDrag({ title: active.title, x: event.clientX + 12, y: event.clientY + 12 });
	};

	const onCardPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		gesture.current = null;
		if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
			event.currentTarget.releasePointerCapture?.(event.pointerId);
		}
		if (active.started) {
			suppressClick.current = true;
			// A started drag may synthesize one click on its release card;
			// `select()` consumes the flag then. A click is not guaranteed
			// (pointercancel, scrim/gap drop), so release it at gesture end as
			// well — a real click fires before this timer, a missing one never
			// leaves a stale flag to swallow the next legitimate card click.
			setTimeout(() => { suppressClick.current = false; }, 0);
			const target = targetCardId(event, hovered.current);
			if (target && target !== active.fromWorkflowId) {
				onDispatch(workflowDropAction(active.tileId, active.fromWorkflowId, target));
			}
		}
		setDrag(null);
	};

	const viewport = typeof window !== "undefined"
		? { width: window.innerWidth, height: window.innerHeight }
		: { width: 0, height: 0 };
	// drag.x/y already carry the 12px pointer offset; clamp with no extra offset.
	const ghostAt = drag ? clampDragLabel({ x: drag.x, y: drag.y }, { width: 180, height: 28 }, viewport, 0) : null;

	// Only the last REMAINING workflow is undeletable (workflowReducer rule).
	// A card being last in the list says nothing about the others: with three
	// workflows every card, including the third, may be deleted.
	const canDelete = state.workflows.length > 1;

	return (
		<div
			className={styles.workflowSwitcher}
			data-testid="workflow-switcher"
			role="dialog"
			aria-label="Workflows"
		>
			<div className={styles.workflowSwitcherBody}>
				{state.workflows.map((workflow) => {
					const active = workflow.id === state.activeWorkflowId;
					const bands = workflowThumbnailBands(workflow.grid);
					return (
						<div
							key={workflow.id}
							className={`${styles.workflowCard} ${active ? styles.workflowCardActive : ""}`}
							data-testid="workflow-card"
							data-workflow-card-id={workflow.id}
							aria-current={active ? "true" : undefined}
							role="button"
							tabIndex={0}
							onClick={() => select(workflow.id)}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									select(workflow.id);
								}
							}}
							onPointerOver={() => { hovered.current = workflow.id; }}
							onPointerMove={onCardPointerMove}
							onPointerUp={onCardPointerUp}
							onPointerCancel={onCardPointerUp}
						>
							<div className={styles.workflowThumbnail} aria-hidden="true">
								{bands.length === 0 ? (
									<span className={styles.workflowEmpty}>Empty workflow</span>
								) : (
									<>
										{bands.map((band) => (
											<div
												key={band.tileId}
												className={styles.workflowTileBand}
												data-testid="workflow-tile-band"
												data-workflow-tile-id={band.tileId}
												style={{
													left: band.left,
													top: band.top,
													width: band.width,
													height: band.height,
												} as CSSProperties}
												onPointerDown={(event) => onBandPointerDown(event, band, workflow.id)}
												onPointerMove={onCardPointerMove}
												onPointerUp={onCardPointerUp}
												onPointerCancel={onCardPointerUp}
											>
												<span className={styles.workflowTileBandTitle}>{band.title}</span>
											</div>
										))}
										{workflowThumbnailExtraCount(workflow.grid) > 0 && (
											<span className={styles.workflowMore}>
												+{workflowThumbnailExtraCount(workflow.grid)} more
											</span>
										)}
									</>
								)}
							</div>
							<div className={styles.workflowCardFooter}>
								{editingId === workflow.id ? (
									<input
										ref={inputRef}
										className={styles.workflowNameInput}
										aria-label="Workflow name"
										maxLength={WORKFLOW_NAME_MAX}
										defaultValue={workflow.name}
										onPointerDown={(event) => event.stopPropagation()}
										onClick={(event) => event.stopPropagation()}
										onInput={(event) => { draft.current = event.currentTarget.value; }}
										onKeyDown={(event) => {
											event.stopPropagation();
											if (event.key === "Enter") commitName(event.currentTarget.value);
											else if (event.key === "Escape") setEditingId(null);
										}}
										onBlur={(event) => commitName(event.currentTarget.value)}
									/>
								) : (
									<button
										type="button"
										className={styles.workflowNameButton}
										data-testid="workflow-card-name"
										onClick={(event) => {
											event.stopPropagation();
											draft.current = workflow.name;
											setEditingId(workflow.id);
										}}
									>
										{workflow.name}
									</button>
								)}
								<button
									type="button"
									className={styles.workflowCardAction}
									onClick={(event) => {
										event.stopPropagation();
										onDispatch({ type: "duplicateWorkflow", id: workflow.id });
									}}
								>
									Duplicate
								</button>
								<button
									type="button"
									className={styles.workflowCardAction}
									disabled={!canDelete}
									onClick={(event) => {
										event.stopPropagation();
										onDispatch({ type: "deleteWorkflow", id: workflow.id });
									}}
								>
									Delete
								</button>
							</div>
						</div>
					);
				})}
				<button
					type="button"
					className={styles.workflowNewCard}
					data-testid="workflow-new-card"
					onClick={() => onDispatch({ type: "createWorkflow" })}
				>
					+ New workflow
				</button>
			</div>
			{drag && ghostAt && (
				<div className={styles.overviewGhost} style={{ left: ghostAt.x, top: ghostAt.y }} aria-hidden="true">
					{drag.title}
				</div>
			)}
		</div>
	);
}
