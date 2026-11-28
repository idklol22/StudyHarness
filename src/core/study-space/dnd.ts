/**
 * Workspace drag and drop: the shared contract (lanes BL and BM build against it).
 *
 * BL owns the bodies of `dropTargetAt` and `applyDrop` (pure, tested).
 * BM owns the UI: pointer tracking, the drag ghost and the live drop feedback,
 * calling `dropTargetAt` on every pointer move and dispatching `applyDrop` on release.
 * Neither lane changes these exported names or shapes without updating both sides.
 */
import type { Point, Rect } from "./geometry.ts";

/** What is being dragged: one tab, or a whole window (tab group) with all its tabs. */
export type DragSource =
	| { kind: "tab"; tabId: string; fromGroupId: string }
	| { kind: "window"; groupId: string };

/** Where a release would land. `marker` is the viewport rect the UI highlights. */
export type DndTarget =
	/** Over a window's tab bar: insert at `index` (join that group). */
	| { kind: "tabbar"; groupId: string; index: number; marker: Rect }
	/** Near the gap before column `columnIndex` (0 = before the first, n = after the last): new column there. */
	| { kind: "gap"; columnIndex: number; marker: Rect }
	/** Over the top or bottom third of a window's body: stack in that column. */
	| { kind: "stack"; columnId: string; groupId: string; edge: "top" | "bottom"; marker: Rect }
	/** Over the middle of a window's body: join that group as the last tab. */
	| { kind: "center"; groupId: string; marker: Rect }
	/** Anywhere else: a release cancels. */
	| { kind: "none" };

/** Measured layout, in viewport coordinates, taken from the DOM by the UI on drag start / scroll. */
export interface DndGeometry {
	strip: Rect;
	columns: readonly {
		id: string;
		index: number;
		rect: Rect;
		groups: readonly {
			id: string;
			rect: Rect;
			tabBar: Rect;
			tabs: readonly { id: string; rect: Rect }[];
		}[];
	}[];
}

/** Half-width of the hot zone around a gap between columns. */
export const GAP_ZONE = 40;
/** Width the gap grows to while it is the drop target (UI animation target). */
export const GAP_EXPANDED = 120;

/**
 * Classify a pointer position. Pure. The source matters only to exclude no-op drops
 * (e.g. a window onto its own tab bar).
 * BL: implement and test. Placeholder until then: nothing is a target.
 */
export function dropTargetAt(_geometry: DndGeometry, _pointer: Point, _source: DragSource): DndTarget {
	return { kind: "none" };
}

/** The layout reducer action BM dispatches on release (BL wires it into studySpaceReducer). */
export interface DropAction {
	type: "drop";
	source: DragSource;
	target: DndTarget;
}
