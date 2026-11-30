"use client";

/**
 * T166 — a small fixed-height row window for long lists.
 *
 * Below `threshold` (100 rows by default) every row is mounted exactly as
 * before; only genuinely long lists pay for the scroll bookkeeping. The pure
 * `visibleRange` keeps the window maths testable without a DOM. When no
 * explicit height is given the container measures itself, so it can stay a
 * flex child instead of being pinned to a magic pixel height.
 */
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";

export interface WindowRange {
	start: number;
	end: number;
}

export function visibleRange(
	count: number,
	rowHeight: number,
	scrollTop: number,
	viewportHeight: number,
	overscan = 4,
): WindowRange {
	if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
	const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
	const rows = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
	return { start, end: Math.min(count, start + rows) };
}

export interface VirtualListProps<T> {
	items: readonly T[];
	rowHeight: number;
	/** Fixed viewport height; omit to measure the flex container. */
	height?: number;
	renderRow: (item: T, index: number) => ReactNode;
	className?: string;
	overscan?: number;
	threshold?: number;
	getKey?: (item: T, index: number) => string | number;
	/** Forwarded to the scroll container (keyboard scrollIntoView callers). */
	hostRef?: Ref<HTMLDivElement>;
}

export function VirtualList<T>({
	items,
	rowHeight,
	height,
	renderRow,
	className,
	overscan,
	threshold = 100,
	getKey,
	hostRef: externalRef,
}: VirtualListProps<T>) {
	const [scrollTop, setScrollTop] = useState(0);
	const measuredRef = useRef<HTMLDivElement>(null);
	const hostRef = (node: HTMLDivElement | null) => {
		measuredRef.current = node;
		if (typeof externalRef === "function") externalRef(node);
		else if (externalRef) (externalRef as { current: HTMLDivElement | null }).current = node;
	};
	const [measured, setMeasured] = useState(height ?? 600);
	useEffect(() => {
		if (height !== undefined || items.length <= threshold) return;
		if (typeof ResizeObserver === "undefined") return;
		const host = measuredRef.current;
		if (!host) return;
		const observer = new ResizeObserver((entries) => {
			const next = entries[0]?.contentRect.height;
			if (next && Number.isFinite(next)) setMeasured(next);
		});
		observer.observe(host);
		return () => observer.disconnect();
	}, [height, items.length, threshold]);

	if (items.length <= threshold) {
		return (
			<div ref={hostRef} className={className} style={{ height, overflowY: "auto" }}>
				{items.map((item, index) => renderRow(item, index))}
			</div>
		);
	}
	const { start, end } = visibleRange(items.length, rowHeight, scrollTop, measured, overscan);
	const rows = [];
	for (let index = start; index < end; index++) {
		rows.push(
			<div
				key={getKey ? getKey(items[index]!, index) : index}
				style={{ height: rowHeight, overflow: "hidden" }}
			>
				{renderRow(items[index]!, index)}
			</div>,
		);
	}
	return (
		<div
			ref={hostRef}
			className={className}
			style={{ height, overflowY: "auto" }}
			onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
		>
			<div style={{ height: items.length * rowHeight, position: "relative" }}>
				<div style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${start * rowHeight}px)` }}>
					{rows}
				</div>
			</div>
		</div>
	);
}
