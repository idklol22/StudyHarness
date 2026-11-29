"use client";

/**
 * T153 — live drop feedback for the one pointer drag system. Every visual uses
 * theme tokens (Glass and Minimal share them); the marker rectangles come from
 * the pure resolver, never from re-deriving layout here.
 */
import { useEffect, type CSSProperties, type ReactNode } from "react";
import { GripVerticalIcon } from "lucide-react";
import { clampDragLabel, GAP_EXPANDED, type DndColumn, type Rect } from "@/src/core";
import type { DragSnapshot } from "./use-workspace-drag.tsx";
import styles from "./study-space.module.css";

export interface DragFeedbackProps {
	drag: DragSnapshot;
	/** Title of a tab-source drag; window sources show "N tabs" instead. */
	title?: string;
	icon?: ReactNode;
	/** Number of tabs in the source group. The strip supplies it because a
	 *  single-tab window has no rendered tab bar to count in the DOM. */
	tabCount?: number;
}

const box = (rect: Rect): CSSProperties => ({
	left: rect.left,
	top: rect.top,
	width: Math.max(0, rect.width),
	height: Math.max(0, rect.height),
});

const reducedMotion = (): boolean => typeof window !== "undefined"
	&& typeof window.matchMedia === "function"
	&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Find by dataset rather than a CSS selector: group/column ids are data, not CSS identifiers. */
function byData(selector: string, attribute: "groupId" | "columnId", value: string): HTMLElement | null {
	if (typeof document === "undefined") return null;
	for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
		if (element.dataset[attribute] === value) return element;
	}
	return null;
}

export function DragFeedback({ drag, title = "", icon, tabCount = 0 }: DragFeedbackProps) {
	const { source, pointer, target, geometry, started } = drag;
	const visible = started && Boolean(source);

	// `resolve` allocates a fresh target on every pointermove. Key the
	// animations on stable primitives so React does not tear down and re-apply
	// the inline styles each move (which skips the 150ms/160ms transitions).
	// T156 — `geometry.columns` is filled from row 1 by the measurer, so a
	// row-local `columnIndex`/`groupId` must resolve against that target's own
	// strip. Legacy geometry without `rows` (or a target without `rowId`) keeps
	// the flat fallback.
	const columnsInRow = (rowId?: string): readonly DndColumn[] =>
		(rowId ? geometry?.rows?.find((row) => row.id === rowId)?.columns : undefined)
		?? geometry?.columns ?? [];

	const tabbarRowId = target.kind === "tabbar" ? target.rowId : undefined;
	const tabbarGroupId = target.kind === "tabbar" ? target.groupId : "";
	const tabbarIndex = target.kind === "tabbar" ? target.index : -1;
	const gapRowId = target.kind === "gap" ? target.rowId : undefined;
	const columns = columnsInRow(gapRowId);
	const gapColumnIndex = target.kind === "gap" ? target.columnIndex : -1;
	const gapIsTrailing = target.kind === "gap" && gapColumnIndex >= columns.length;
	const gapColumnId = target.kind === "gap"
		? (gapIsTrailing
			? columns.at(-1)?.id
			: (columns.find((column) => column.index === gapColumnIndex) ?? columns[gapColumnIndex])?.id)
		: undefined;

	// tabbar: neighbouring tabs slide apart while the bar stays tinted.
	useEffect(() => {
		if (!visible || target.kind !== "tabbar") return;
		if (reducedMotion()) return;
		const bar = byData("[data-dnd-tabbar]", "groupId", tabbarGroupId);
		if (!bar) return;
		const touched: HTMLElement[] = [];
		for (const tab of Array.from(bar.querySelectorAll<HTMLElement>("[data-dnd-tab]"))) {
			const rect = tab.getBoundingClientRect();
			const shift = rect.left + rect.width / 2 >= target.marker.left ? 6 : -6;
			tab.style.transition = "transform 150ms ease";
			tab.style.transform = `translateX(${shift}px)`;
			touched.push(tab);
		}
		return () => {
			for (const tab of touched) {
				tab.style.removeProperty("transform");
				tab.style.removeProperty("transition");
			}
		};
	}, [visible, target.kind, tabbarRowId, tabbarGroupId, tabbarIndex]);

	// gap: the column at the insertion index makes room, then gives it back.
	// A trailing gap (after the last column) has no column at `columns.length`,
	// so widen the last column's right side instead of skipping the animation.
	useEffect(() => {
		if (!visible || target.kind !== "gap" || !gapColumnId) return;
		if (reducedMotion()) return;
		const element = byData("[data-dnd-column]", "columnId", gapColumnId);
		if (!element) return;
		const margin = gapIsTrailing ? "margin-right" : "margin-left";
		element.style.transition = `${margin} 160ms ease`;
		element.style.setProperty(margin, `${GAP_EXPANDED - 12}px`);
		return () => {
			element.style.removeProperty(margin);
			element.style.removeProperty("transition");
		};
	}, [visible, target.kind, gapRowId, gapColumnIndex, gapColumnId, gapIsTrailing]);

	if (!visible || !source || !pointer) return null;

	const ghostLabel = source.kind === "window"
		? `${tabCount} ${tabCount === 1 ? "tab" : "tabs"}`
		: title;
	const viewport = typeof window !== "undefined"
		? { width: window.innerWidth, height: window.innerHeight }
		: { width: 0, height: 0 };
	const ghostAt = clampDragLabel(pointer, { width: 240, height: 30 }, viewport);

	return (
		<div className={styles.dragLayer} data-testid="dnd-feedback" aria-hidden="true">
			<div
				className={styles.dndGhost}
				data-testid="dnd-ghost"
				style={{ left: ghostAt.x, top: ghostAt.y }}
			>
				<span className={styles.dndGhostIcon}>{icon ?? <GripVerticalIcon size={14} />}</span>
				<span>{ghostLabel}</span>
			</div>

			{target.kind === "tabbar" && (
				<div className={styles.dndTabbar} data-testid="dnd-tabbar">
					{(() => {
						const group = columnsInRow(tabbarRowId).flatMap((column) => column.groups)
							.find((candidate) => candidate.id === target.groupId);
						return group ? (
							<div className={styles.dndTabbarTint} style={box(group.tabBar)} />
						) : null;
					})()}
					<div className={styles.dndCaret} style={{
						left: target.marker.left,
						top: target.marker.top,
						height: Math.max(0, target.marker.height),
					}} />
				</div>
			)}

			{target.kind === "gap" && (
				<div
					className={styles.dndGap}
					data-testid="dnd-gap"
					style={{
						left: target.marker.left - (GAP_EXPANDED - 12) / 2,
						top: target.marker.top,
						height: Math.max(0, target.marker.height),
						"--dnd-gap-width": `${GAP_EXPANDED}px`,
					} as CSSProperties}
				>
					<span className={styles.dndLabel}>New column</span>
				</div>
			)}

			{target.kind === "row-edge" && (
				<div
					className={styles.dndRowEdge}
					data-testid="dnd-row-edge"
					style={{
						left: target.marker.left,
						top: target.marker.top,
						width: Math.max(0, target.marker.width),
						height: Math.max(0, target.marker.height),
					} as CSSProperties}
				>
					<span className={styles.dndLabel}>New row</span>
				</div>
			)}

			{target.kind === "stack" && (
				<div className={styles.dndStack} data-testid="dnd-stack" style={box(target.marker)}>
					<span className={styles.dndLabel}>{target.edge === "top" ? "Stack above" : "Stack below"}</span>
				</div>
			)}

			{target.kind === "center" && (
				<div className={styles.dndCenter} data-testid="dnd-center" style={box(target.marker)}>
					<span className={styles.dndLabel}>Add as tab</span>
				</div>
			)}
		</div>
	);
}
