"use client";

/**
 * T153 — the single pointer-driven drag session for the study space.
 *
 * One armed gesture per pointer: pointerdown on a tab or a window's title
 * bar/grip arms it, 4px of travel starts it, every pointermove resolves the
 * current drop target, and pointerup commits `{ type: "drop" }`. Escape or a
 * release on `none` cancels without dispatching. The pure resolver, geometry
 * measurement and dispatch are injected so the UI can be tested in isolation
 * (and so lane BL can own `dropTargetAt` / `applyDrop`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
	dropTargetAt,
	type DndGeometry,
	type DndTarget,
	type DragSource,
	type DropAction,
	type Point,
} from "@/src/core";

/** Travel needed before an armed pointerdown becomes a drag. */
export const DRAG_START_DISTANCE = 4;
/** Distance from the strip edge that starts an automatic horizontal scroll. */
export const DRAG_AUTOSCROLL_EDGE = 48;
const AUTOSCROLL_STEP = 20;

/** The intersection of React's and the DOM's pointer events (and test doubles). */
export interface DragPointer {
	clientX: number;
	clientY: number;
	pointerId: number;
	button?: number;
	buttons?: number;
	shiftKey?: boolean;
	currentTarget?: EventTarget | null;
	preventDefault?: () => void;
}

export type DragResolver = (geometry: DndGeometry, pointer: Point, source: DragSource) => DndTarget;

/** Everything the feedback layer needs to paint one live drag. */
export interface DragSnapshot {
	/** Set as soon as a pointerdown arms the gesture. */
	source: DragSource | null;
	pointer: Point | null;
	target: DndTarget;
	geometry: DndGeometry | null;
	/** False until the 4px threshold is crossed. */
	started: boolean;
}

export interface UseWorkspaceDragOptions {
	/** Defaults to the shared pure contract; tests inject a fake per target kind. */
	resolve?: DragResolver;
	dispatch: (action: DropAction) => void;
	/** Builds `DndGeometry` from the live DOM on start and on strip scroll. */
	measure: () => DndGeometry | null;
	threshold?: number;
	edgeZone?: number;
}

export interface WorkspaceDrag {
	drag: DragSnapshot;
	/** Arm a drag from a tab (or a title bar/grip) pointerdown. */
	begin(source: DragSource, event: DragPointer): void;
	/** Re-measure after the strip scrolls (call from the strip's scroll handler). */
	remeasure(): void;
	/** Cancel without dispatching (used by Escape and pointercancel). */
	cancel(): void;
}

interface Gesture {
	source: DragSource;
	pointerId: number;
	origin: Point;
	started: boolean;
	element: Element | null;
	/** Every strip frozen while this gesture is live (a drop may cross rows). */
	strips: HTMLElement[];
}

const inRect = (rect: { left: number; top: number; right: number; bottom: number }, pointer: Point): boolean =>
	pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;

/** The strip under the pointer. Measured row rects are authoritative (DOM
 *  rects are meaningless in test shims); the DOM rect is a legacy fallback. */
function stripAt(pointer: Point, geo: DndGeometry | null): HTMLElement | null {
	if (typeof document === "undefined") return null;
	const strips = Array.from(document.querySelectorAll<HTMLElement>("[data-dnd-strip]"));
	if (!strips.length) return null;
	const row = geo?.rows?.find((candidate) => inRect(candidate.strip, pointer));
	if (row) {
		const match = strips.find((strip) => strip.dataset.rowId === row.id);
		if (match) return match;
	}
	const containing = strips.find((strip) => {
		const rect = strip.getBoundingClientRect();
		return inRect(rect, pointer);
	});
	return containing ?? strips[0] ?? null;
}

const idle = (): DragSnapshot => ({
	source: null, pointer: null, target: { kind: "none" }, geometry: null, started: false,
});

const emptyRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
const emptyGeometry = (): DndGeometry => ({ strip: emptyRect(), columns: [] });

const asPointer = (event: Event): DragPointer => event as unknown as DragPointer;

/**
 * One hook owns the whole gesture; components only forward pointerdown and
 * render `drag`. Move/up/cancel/Escape are document listeners so the drag
 * survives the pointer leaving its source (including over iframes/canvases).
 */
export function useWorkspaceDrag({
	resolve = dropTargetAt,
	dispatch,
	measure,
	threshold = DRAG_START_DISTANCE,
	edgeZone = DRAG_AUTOSCROLL_EDGE,
}: UseWorkspaceDragOptions): WorkspaceDrag {
	const [drag, setDrag] = useState<DragSnapshot>(idle);
	const gesture = useRef<Gesture | null>(null);
	const geometry = useRef<DndGeometry | null>(null);
	const target = useRef<DndTarget>({ kind: "none" });
	// Always read the latest injected seams: a fake resolver changed between
	// pointer events must take effect on the very next move.
	const seams = useRef({ resolve, dispatch, measure, threshold, edgeZone });
	seams.current = { resolve, dispatch, measure, threshold, edgeZone };

	/** Mark the source and freeze EVERY row's tile bodies: a drag can land in
	 *  another row, whose PDF/iframe bodies would otherwise swallow the gesture. */
	const markDragging = useCallback((active: Gesture | null) => {
		if (!active?.element) return;
		if (active.source.kind === "tab") {
			active.element.setAttribute("data-drag-source", "tab");
			if (active.element instanceof HTMLElement) active.element.style.opacity = "0.4";
		}
		active.strips = Array.from(document.querySelectorAll<HTMLElement>("[data-dnd-strip]"))
			.filter((strip) => strip.getAttribute("data-dnd-active") !== "true");
		for (const strip of active.strips) strip.setAttribute("data-dnd-active", "true");
	}, []);

	const unmarkDragging = useCallback((active: Gesture | null) => {
		if (!active?.element) return;
		active.element.removeAttribute("data-drag-source");
		if (active.element instanceof HTMLElement) active.element.style.removeProperty("opacity");
		// Unfreeze only the strips this gesture froze. A blanket sweep of every
		// `[data-dnd-active]` would release a different strip that is still live
		// in another gesture, letting iframes/canvases swallow its pointer events.
		for (const strip of active.strips) strip.removeAttribute("data-dnd-active");
		active.strips = [];
		if (typeof active.element.releasePointerCapture === "function") {
			try { active.element.releasePointerCapture(active.pointerId); } catch { /* already released */ }
		}
	}, []);

	const finish = useCallback((commit: boolean) => {
		const active = gesture.current;
		if (!active) return;
		gesture.current = null;
		unmarkDragging(active);
		if (commit && active.started && target.current.kind !== "none") {
			seams.current.dispatch({ type: "drop", source: active.source, target: target.current });
		}
		target.current = { kind: "none" };
		geometry.current = null;
		setDrag(idle());
	}, [unmarkDragging]);

	const remeasure = useCallback(() => {
		const active = gesture.current;
		if (!active?.started) return;
		geometry.current = seams.current.measure();
		setDrag((current) => current.source ? { ...current, geometry: geometry.current } : current);
	}, []);

	const autoScroll = useCallback((pointer: Point, geo: DndGeometry | null) => {
		if (!geo) return;
		const row = geo.rows?.find((candidate) => inRect(candidate.strip, pointer));
		const strip = stripAt(pointer, geo);
		if (!strip) return;
		// Scroll the row the pointer is in, not always the first one.
		const { left, right } = row?.strip ?? geo.strip;
		let delta = 0;
		if (pointer.x < left + seams.current.edgeZone) delta = -AUTOSCROLL_STEP;
		else if (pointer.x > right - seams.current.edgeZone) delta = AUTOSCROLL_STEP;
		if (!delta) return;
		strip.scrollLeft = Math.max(0, strip.scrollLeft + delta);
		geometry.current = seams.current.measure();
	}, []);

	const move = useCallback((event: DragPointer) => {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		if (typeof event.buttons === "number" && (event.buttons & 1) === 0) {
			finish(false);
			return;
		}
		const pointer = { x: event.clientX, y: event.clientY };
		if (!active.started) {
			const distance = Math.hypot(pointer.x - active.origin.x, pointer.y - active.origin.y);
			if (distance < seams.current.threshold) return;
			active.started = true;
			geometry.current = seams.current.measure();
			markDragging(active);
		}
		// Scroll first: autoScroll remeasures the strip, so the resolver must
		// run against that fresh geometry or the painted target lags one move
		// behind while the pointer sits in the 48px edge zone.
		const beforeScroll = geometry.current ?? seams.current.measure() ?? emptyGeometry();
		autoScroll(pointer, beforeScroll);
		const geo = geometry.current ?? beforeScroll;
		const next = seams.current.resolve(geo, pointer, active.source);
		target.current = next;
		setDrag({ source: active.source, pointer, target: next, geometry: geo, started: true });
	}, [autoScroll, finish, markDragging]);

	const begin = useCallback((source: DragSource, event: DragPointer) => {
		if (gesture.current || (typeof event.button === "number" && event.button !== 0)) return;
		const element = (event.currentTarget as Element | null) ?? null;
		// Defense in depth: a note body (or any editor surface) is never a drag
		// handle. Real handlers only forward tab/title-bar pointerdowns, but a
		// stray bubbled event must not freeze the tile we are trying to type in.
		if (typeof element?.closest === "function"
			&& element.closest("[data-dnd-tile-body], [data-dnd-no-drag], [data-lh-note-editor]")) return;
		event.preventDefault?.();
		if (element && typeof element.setPointerCapture === "function") {
			try { element.setPointerCapture(event.pointerId); } catch { /* test DOMs may not implement capture */ }
		}
		gesture.current = {
			source, pointerId: event.pointerId,
			origin: { x: event.clientX, y: event.clientY },
			started: false, element, strips: [],
		};
		setDrag({ source, pointer: { x: event.clientX, y: event.clientY }, target: { kind: "none" }, geometry: null, started: false });
	}, []);

	const cancel = useCallback(() => finish(false), [finish]);
	const armed = drag.source !== null;

	useEffect(() => {
		if (!armed) return;
		const onMove = (event: Event) => move(asPointer(event));
		const onUp = (event: Event) => {
			const active = gesture.current;
			const pointerEvent = asPointer(event);
			if (!active || active.pointerId !== pointerEvent.pointerId) return;
			if (active.started) {
				const geo = geometry.current ?? seams.current.measure() ?? emptyGeometry();
				target.current = seams.current.resolve(geo, { x: pointerEvent.clientX, y: pointerEvent.clientY }, active.source);
			}
			finish(true);
		};
		const onCancel = (event: Event) => {
			const pointerEvent = asPointer(event);
			if (gesture.current?.pointerId === pointerEvent.pointerId) finish(false);
		};
		const onKeyDown = (event: Event) => {
			if ((event as KeyboardEvent).key === "Escape") {
				event.preventDefault();
				finish(false);
			}
		};
		document.addEventListener("pointermove", onMove);
		document.addEventListener("pointerup", onUp);
		document.addEventListener("pointercancel", onCancel);
		document.addEventListener("keydown", onKeyDown, true);
		const strips = Array.from(document.querySelectorAll<HTMLElement>("[data-dnd-strip]"));
		for (const strip of strips) strip.addEventListener("scroll", remeasure);
		return () => {
			document.removeEventListener("pointermove", onMove);
			document.removeEventListener("pointerup", onUp);
			document.removeEventListener("pointercancel", onCancel);
			document.removeEventListener("keydown", onKeyDown, true);
			for (const strip of strips) strip.removeEventListener("scroll", remeasure);
		};
	}, [armed, finish, move, remeasure]);

	// A drag interrupted by unmount must leave no dimmed tab or frozen bodies.
	useEffect(() => () => unmarkDragging(gesture.current), [unmarkDragging]);

	return { drag, begin, remeasure, cancel };
}
