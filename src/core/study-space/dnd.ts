/**
 * Workspace drag and drop: the shared contract (lanes BL and BM build against it).
 *
 * BL owns the bodies of `dropTargetAt` and `applyDrop` (pure, tested).
 * BM owns the UI: pointer tracking, the drag ghost and the live drop feedback,
 * calling `dropTargetAt` on every pointer move and dispatching `applyDrop` on release.
 * Neither lane changes these exported names or shapes without updating both sides.
 *
 * T156 adds rows: `DndGeometry.rows` describes each row's strip, and a target
 * can carry the row it came from. A gap belongs to a row; dropping at the edge
 * between two rows creates a new row.
 */
import type { Point, Rect } from "./geometry.ts";
import { studySpaceReducer, type StudySpaceState } from "./layout.ts";

/** What is being dragged: one tab, or a whole window (tab group) with all its tabs. */
export type DragSource =
	| { kind: "tab"; tabId: string; fromGroupId: string }
	| { kind: "window"; groupId: string };

/** Where a release would land. `marker` is the viewport rect the UI highlights. */
export type DndTarget =
	/** Over a window's tab bar: insert at `index` (join that group). */
	| { kind: "tabbar"; groupId: string; index: number; marker: Rect; rowId?: string }
	/** Near the gap before column `columnIndex` (0 = before the first, n = after the last): new column there. */
	| { kind: "gap"; columnIndex: number; marker: Rect; rowId?: string }
	/** Over the top or bottom third of a window's body: stack in that column. */
	| { kind: "stack"; columnId: string; groupId: string; edge: "top" | "bottom"; marker: Rect; rowId?: string }
	/** Over the middle of a window's body: join that group as the last tab. */
	| { kind: "center"; groupId: string; marker: Rect; rowId?: string }
	/** Between two rows: create a new row with the dragged window/tab. */
	| { kind: "row-edge"; rowIndex: number; marker: Rect }
	/** Anywhere else: a release cancels. */
	| { kind: "none" };

/** One measured column of a strip. */
export interface DndColumn {
	id: string;
	index: number;
	rect: Rect;
	groups: readonly {
		id: string;
		rect: Rect;
		tabBar: Rect;
		tabs: readonly { id: string; rect: Rect }[];
	}[];
}

/** One measured row strip. `id` is the row id from the layout. */
export interface DndRow {
	id: string;
	strip: Rect;
	columns: readonly DndColumn[];
}

/** Measured layout, in viewport coordinates, taken from the DOM by the UI on drag start / scroll. */
export interface DndGeometry {
	strip: Rect;
	columns: readonly DndColumn[];
	/** T156 — row strips. Absent means the legacy single-strip geometry. */
	rows?: readonly DndRow[];
}

/** Half-width of the hot zone around a gap between columns. */
export const GAP_ZONE = 40;
/** Width the gap grows to while it is the drop target (UI animation target). */
export const GAP_EXPANDED = 120;
/** Half-height of the hot zone around a boundary between rows. */
export const ROW_EDGE_ZONE = 16;

const contains = (rect: Rect, pointer: Point): boolean =>
	pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;

const box = (left: number, top: number, right: number, bottom: number): Rect => ({
	left,
	top,
	right,
	bottom,
	width: right - left,
	height: bottom - top,
});

/** A 2px insertion line at a tab slot, spanning the full tab-bar height. */
const tabSlotMarker = (x: number, bar: Rect): Rect => box(x, bar.top, x + 2, bar.bottom);

/** A `GAP_EXPANDED`-wide marker centred on a column boundary, spanning the strip. */
const gapMarker = (x: number, strip: Rect): Rect =>
	box(x - GAP_EXPANDED / 2, strip.top, x + GAP_EXPANDED / 2, strip.bottom);

/** A 2px insertion line spanning a row strip at a row boundary. */
const rowEdgeMarker = (y: number, strip: Rect): Rect =>
	box(strip.left, y - 1, strip.right, y + 1);

const halfMarker = (rect: Rect, edge: "top" | "bottom"): Rect => {
	const middle = (rect.top + rect.bottom) / 2;
	return edge === "top"
		? box(rect.left, rect.top, rect.right, middle)
		: box(rect.left, middle, rect.right, rect.bottom);
};

/** The n+1 boundaries of an n-column strip: before the first, each pair in
 *  between, and after the last. A boundary's array index is the column slot. */
function columnBoundaries(columns: readonly DndColumn[]): number[] {
	const boundaries: number[] = [];
	const count = columns.length;
	if (!count) return boundaries;
	boundaries.push(columns[0]!.rect.left);
	for (let i = 0; i < count - 1; i++) {
		boundaries.push((columns[i]!.rect.right + columns[i + 1]!.rect.left) / 2);
	}
	boundaries.push(columns[count - 1]!.rect.right);
	return boundaries;
}

/** Classify a pointer inside one strip. Shared by legacy and row-aware paths. */
function targetInStrip(
	columns: readonly DndColumn[],
	strip: Rect,
	pointer: Point,
	source: DragSource,
	rowId?: string,
): DndTarget {
	const tag = <T extends object>(target: T): T & { rowId?: string } =>
		rowId ? { ...target, rowId } : target;

	// Tab bars first: a tab strip owns its rectangle even where the neighbouring
	// gap hot zone overlaps its outer edge.
	for (const column of columns) {
		for (const group of column.groups) {
			const bar = group.tabBar;
			if (!contains(bar, pointer)) continue;
			let index = 0;
			for (const tab of group.tabs) {
				if (pointer.x < tab.rect.left + tab.rect.width / 2) break;
				index++;
			}
			if (source.kind === "window" && source.groupId === group.id) return { kind: "none" };
			if (source.kind === "tab" && source.fromGroupId === group.id) {
				const originalIndex = group.tabs.findIndex((tab) => tab.id === source.tabId);
				// The slots immediately before and after the dragged tab are the
				// position it already occupies: lifting it makes them the same slot.
				if (originalIndex >= 0 && (index === originalIndex || index === originalIndex + 1)) {
					return { kind: "none" };
				}
			}
			const tabs = group.tabs;
			const slotX = index < tabs.length ? tabs[index]!.rect.left
				: (tabs.length ? tabs[tabs.length - 1]!.rect.right : bar.left);
			return tag({ kind: "tabbar" as const, groupId: group.id, index, marker: tabSlotMarker(slotX, bar) });
		}
	}

	// Gap: within GAP_ZONE of a column boundary, outside every tab bar.
	const boundaries = columnBoundaries(columns);
	for (let i = 0; i < boundaries.length; i++) {
		if (Math.abs(pointer.x - boundaries[i]!) <= GAP_ZONE) {
			return tag({ kind: "gap" as const, columnIndex: i, marker: gapMarker(boundaries[i]!, strip) });
		}
	}

	// Group bodies: top/bottom third stacks, middle third joins the group.
	for (const column of columns) {
		for (const group of column.groups) {
			const bodyTop = group.tabBar.bottom;
			const height = group.rect.bottom - bodyTop;
			if (height <= 0 || pointer.x < group.rect.left || pointer.x > group.rect.right
				|| pointer.y < bodyTop || pointer.y > group.rect.bottom) continue;
			const third = height / 3;
			const offset = pointer.y - bodyTop;
			if (offset < third) {
				return tag({
					kind: "stack" as const, columnId: column.id, groupId: group.id, edge: "top" as const,
					marker: halfMarker(group.rect, "top"),
				});
			}
			if (offset < 2 * third) {
				if (source.kind === "window" && source.groupId === group.id) return { kind: "none" };
				return tag({ kind: "center" as const, groupId: group.id, marker: { ...group.rect } });
			}
			return tag({
				kind: "stack" as const, columnId: column.id, groupId: group.id, edge: "bottom" as const,
				marker: halfMarker(group.rect, "bottom"),
			});
		}
	}

	return { kind: "none" };
}

/**
 * Classify a pointer position. Pure. The source matters only to exclude no-op drops
 * (e.g. a window onto its own tab bar). Tabs of every kind may drop anywhere.
 */
export function dropTargetAt(geometry: DndGeometry, pointer: Point, source: DragSource): DndTarget {
	if (!geometry || !pointer) return { kind: "none" };
	const rows = geometry.rows;
	if (rows?.length) {
		for (const row of rows) {
			if (!contains(row.strip, pointer)) continue;
			const target = targetInStrip(row.columns, row.strip, pointer, source, row.id);
			if (target.kind !== "none") return target;
			// An empty row still has a gap at its start/end: dropping there
			// creates the row's first column.
			if (!row.columns.length) {
				return { kind: "gap", columnIndex: 0, rowId: row.id, marker: gapMarker(row.strip.left, row.strip) };
			}
		}
		// Between two rows: create a new row at the boundary.
		for (let i = 0; i < rows.length - 1; i++) {
			const boundary = (rows[i]!.strip.bottom + rows[i + 1]!.strip.top) / 2;
			if (Math.abs(pointer.y - boundary) <= ROW_EDGE_ZONE
				&& pointer.x >= rows[i]!.strip.left && pointer.x <= rows[i]!.strip.right) {
				return { kind: "row-edge", rowIndex: i, marker: rowEdgeMarker(boundary, rows[i]!.strip) };
			}
		}
		return { kind: "none" };
	}
	return targetInStrip(geometry.columns ?? [], geometry.strip, pointer, source);
}

/** The layout reducer action BM dispatches on release (BL wires it into studySpaceReducer). */
export interface DropAction {
	type: "drop";
	source: DragSource;
	target: DndTarget;
}

/** Pure drop application: the reducer's `drop` action, callable on its own. */
export function applyDrop(state: StudySpaceState, source: DragSource, target: DndTarget): StudySpaceState {
	return studySpaceReducer(state, { type: "drop", source, target });
}
