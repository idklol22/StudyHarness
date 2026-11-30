"use client";

/**
 * T166 — a small fixed-height row window for long lists.
 *
 * Below `threshold` (100 rows by default) every row is mounted exactly as
 * before; only genuinely long lists pay for the scroll bookkeeping. The pure
 * `visibleRange` keeps the window maths testable without a DOM. When no
 * explicit height is given the container measures itself, so it can stay a
 * flex child instead of being pinned to a magic pixel height.
 *
 * Callers that drive the list by index (the sidebar's keyboard walk) take an
 * `apiRef`: the Nth mounted button is not the Nth item once only the visible
 * slice exists. `rowHeightAt` lets an exceptional row (inline rename) keep
 * its own height instead of being clipped into the fixed box.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type Ref } from "react";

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

/** Window over cumulative row offsets (variable-height rows). */
export function visibleRangeAt(
	offsets: readonly number[],
	scrollTop: number,
	viewportHeight: number,
	overscan = 4,
): WindowRange {
	const count = offsets.length - 1;
	if (count <= 0) return { start: 0, end: 0 };
	const bottom = scrollTop + viewportHeight;
	let lo = 0, hi = count;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (offsets[mid + 1]! <= scrollTop) lo = mid + 1; else hi = mid;
	}
	let a = lo, b = count;
	while (a < b) {
		const mid = (a + b) >> 1;
		if (offsets[mid]! < bottom) a = mid + 1; else b = mid;
	}
	const start = Math.max(0, lo - overscan);
	return { start, end: Math.min(count, Math.max(start, a + overscan)) };
}

export interface VirtualListApi {
	/** Bring an item index into view (index-aware, not DOM-button-aware). */
	scrollToIndex(index: number): void;
	/** Top offset of an item index in the scroll content. */
	offsetOf(index: number): number;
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
	/** Forwarded to the scroll container. */
	hostRef?: Ref<HTMLDivElement>;
	/** Index-aware imperative handle (keyboard walks, deep links). */
	apiRef?: Ref<VirtualListApi>;
	/** Exceptional row heights, e.g. an inline rename row with its own padding. */
	rowHeightAt?: (item: T, index: number) => number;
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
	apiRef,
	rowHeightAt,
}: VirtualListProps<T>) {
	const [scrollTop, setScrollTop] = useState(0);
	const measuredRef = useRef<HTMLDivElement>(null);
	const hostRef = (node: HTMLDivElement | null) => {
		measuredRef.current = node;
		if (typeof externalRef === "function") externalRef(node);
		else if (externalRef) (externalRef as MutableRefObject<HTMLDivElement | null>).current = node;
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

	const offsets = useMemo(() => {
		const result = new Array<number>(items.length + 1);
		result[0] = 0;
		for (let i = 0; i < items.length; i++) result[i + 1] = result[i]! + (rowHeightAt?.(items[i]!, i) ?? rowHeight);
		return result;
	}, [items, rowHeight, rowHeightAt]);

	const api = useMemo<VirtualListApi>(() => ({
		offsetOf(index) {
			if (!items.length) return 0;
			return offsets[Math.max(0, Math.min(items.length, index))]!;
		},
		scrollToIndex(index) {
			const host = measuredRef.current;
			if (!host || !items.length) return;
			const i = Math.max(0, Math.min(items.length - 1, index));
			const top = offsets[i]!;
			const bottom = offsets[i + 1]!;
			const viewport = height ?? measured;
			if (top < host.scrollTop) host.scrollTop = top;
			else if (bottom > host.scrollTop + viewport) host.scrollTop = bottom - viewport;
			setScrollTop(host.scrollTop);
		},
	}), [items.length, offsets, height, measured]);

	const setApi = useCallback((value: VirtualListApi | null) => {
		if (typeof apiRef === "function") apiRef(value);
		else if (apiRef) (apiRef as MutableRefObject<VirtualListApi | null>).current = value;
	}, [apiRef]);
	useEffect(() => { setApi(api); return () => setApi(null); }, [api, setApi]);

	if (items.length <= threshold) {
		return (
			<div ref={hostRef} className={className} style={{ height, overflowY: "auto" }}>
				{items.map((item, index) => renderRow(item, index))}
			</div>
		);
	}
	const { start, end } = rowHeightAt
		? visibleRangeAt(offsets, scrollTop, measured, overscan)
		: visibleRange(items.length, rowHeight, scrollTop, measured, overscan);
	const rows = [];
	for (let index = start; index < end; index++) {
		rows.push(
			<div
				key={getKey ? getKey(items[index]!, index) : index}
				style={{ height: offsets[index + 1]! - offsets[index]!, overflow: "hidden" }}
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
			<div style={{ height: offsets[items.length]!, position: "relative" }}>
				<div style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${offsets[start]!}px)` }}>
					{rows}
				</div>
			</div>
		</div>
	);
}
