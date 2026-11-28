"use client";

/**
 * T153 — live drop feedback for the one pointer drag system. Every visual uses
 * theme tokens (Glass and Minimal share them); the marker rectangles come from
 * the pure resolver, never from re-deriving layout here.
 */
import { useEffect, type CSSProperties, type ReactNode } from "react";
import { GripVerticalIcon } from "lucide-react";
import { GAP_EXPANDED, type Rect } from "@/src/core";
import type { DragSnapshot } from "./use-workspace-drag.tsx";
import styles from "./study-space.module.css";

export interface DragFeedbackProps {
	drag: DragSnapshot;
	/** Title of a tab-source drag; window sources show "N tabs" instead. */
	title?: string;
	icon?: ReactNode;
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

export function DragFeedback({ drag, title = "", icon }: DragFeedbackProps) {
	const { source, pointer, target, geometry, started } = drag;
	const visible = started && Boolean(source);

	// tabbar: neighbouring tabs slide apart while the bar stays tinted.
	useEffect(() => {
		if (!visible || target.kind !== "tabbar") return;
		if (reducedMotion()) return;
		const bar = byData("[data-dnd-tabbar]", "groupId", target.groupId);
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
	}, [visible, target]);

	// gap: the column at the insertion index makes room, then gives it back.
	useEffect(() => {
		if (!visible || target.kind !== "gap") return;
		if (reducedMotion()) return;
		const column = geometry?.columns.find((candidate) => candidate.index === target.columnIndex)
			?? geometry?.columns[target.columnIndex];
		if (!column) return;
		const element = byData("[data-dnd-column]", "columnId", column.id);
		if (!element) return;
		element.style.transition = "margin-left 160ms ease";
		element.style.marginLeft = `${GAP_EXPANDED - 12}px`;
		return () => {
			element.style.removeProperty("margin-left");
			element.style.removeProperty("transition");
		};
	}, [visible, target, geometry]);

	if (!visible || !source || !pointer) return null;

	const tabCount = source.kind === "window"
		? geometry?.columns.flatMap((column) => column.groups)
			.find((group) => group.id === source.groupId)?.tabs.length ?? 0
		: 0;
	const ghostLabel = source.kind === "window" ? `${tabCount} ${tabCount === 1 ? "tab" : "tabs"}` : title;

	return (
		<div className={styles.dragLayer} data-testid="dnd-feedback" aria-hidden="true">
			<div
				className={styles.dndGhost}
				data-testid="dnd-ghost"
				style={{ left: pointer.x + 12, top: pointer.y + 12 }}
			>
				<span className={styles.dndGhostIcon}>{icon ?? <GripVerticalIcon size={14} />}</span>
				<span>{ghostLabel}</span>
			</div>

			{target.kind === "tabbar" && (
				<div className={styles.dndTabbar} data-testid="dnd-tabbar">
					{(() => {
						const group = geometry?.columns.flatMap((column) => column.groups)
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
