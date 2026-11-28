/**
 * 02-T141 — pure fill/prune maths for the study-space strip. No DOM, no React:
 * the strip and the overview both consume these rules through `@/src/core`.
 *
 * Empty columns never occupy screen space: they are pruned and their exact
 * pixel width is handed to a surviving neighbour. The remaining columns are
 * then sized so their widths plus the gaps exactly fill the visible strip —
 * an under-filled strip is grown proportionally, an overflowing one scrolls.
 */
import { COLUMN_FRACTIONS, COLUMN_MIN_WIDTH, columnTileIds, type Column } from "./layout.ts";

/** Used when a strip width is missing or non-finite (same value as the shell). */
export const FALLBACK_STRIP_WIDTH = 1200;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function rootColumn(): Column {
	return { id: "col-1", width: "full", groups: [], split: 0.5 };
}

/** A fresh column holding one group with the given tabs (default: none). */
function columnWith(id: string, tabIds: string[] = []): Column {
	return { id, width: "full", groups: tabIds.length ? [{ id: `g-${id}`, tabIds: [...tabIds], activeTabId: tabIds[0]! }] : [], split: 0.5 };
}

/**
 * Remove ids in `removedIds`, then drop every column left with zero tile ids.
 * An emptied column with an exact `pxWidth` hands that width to its nearest
 * surviving neighbour (left if one exists, otherwise right; left wins ties).
 * Rectangles that vanish without a persisted exact width simply disappear.
 * Never returns zero columns: a single full-width root column is kept. Input
 * is never mutated.
 */
export function absorbEmptyColumns(
	columns: readonly Column[],
	removedIds: readonly string[],
): Column[] {
	const removed = new Set(removedIds);
	// Every column that is being pruned — either explicitly removed or left
	// with zero tiles — is an empty column. Walk the ORIGINAL order so a removed
	// column's exact pixels can still be handed to a surviving neighbour (the
	// spec example empties the middle column by removing its id).
	const emptied = columns
		.map((column, index) => ({ column, index, gone: removed.has(column.id) || columnTileIds(column).length === 0 }))
		.filter((entry) => entry.gone);
	const survivors = columns
		.map((column, index) => ({ column, index }))
		.filter(({ column }) => !removed.has(column.id) && columnTileIds(column).length > 0);
	if (survivors.length === 0) return [rootColumn()];

	// Fresh objects: the caller may share the input with the previous state.
	const result: Column[] = survivors.map(({ column }) => ({
		...column,
		groups: column.groups.map((group) => ({ ...group, tabIds: [...group.tabIds] })),
	}));
	const resultIndex = new Map<number, number>();
	survivors.forEach(({ index }, at) => resultIndex.set(index, at));

	for (const { column: empty, index } of emptied) {
		if (!isFiniteNumber(empty.pxWidth)) continue;
		// Left wins: any surviving neighbour to the left claims the space,
		// otherwise the nearest one to the right does.
		let target = -1;
		for (let j = index - 1; j >= 0; j--) {
			const at = resultIndex.get(j);
			if (at !== undefined) { target = at; break; }
		}
		if (target < 0) {
			for (let j = index + 1; j < columns.length; j++) {
				const at = resultIndex.get(j);
				if (at !== undefined) { target = at; break; }
			}
		}
		if (target < 0) continue;
		const neighbour = result[target]!;
		const gained = empty.pxWidth;
		// A neighbour with an exact target grows by the transferred pixels. A
		// preset-only neighbour gains a new exact width so the pixels are not
		// silently lost; fillStripWidths then fills whatever remains.
		const base = isFiniteNumber(neighbour.pxWidth) ? neighbour.pxWidth : COLUMN_MIN_WIDTH;
		result[target] = { ...neighbour, pxWidth: Math.max(COLUMN_MIN_WIDTH, base + gained) };
	}
	return result;
}

/** Water-fill `total` across weights, respecting the 240px floor. When the
 *  total is too small for every column to reach the floor, all get the floor
 *  and the strip scrolls. Exact (no rounding) whenever space is sufficient. */
function distribute(total: number, weights: readonly number[]): number[] {
	const result = weights.map(() => 0);
	let remaining = total;
	let active = weights.map((weight, index) => ({ weight: weight > 0 ? weight : 1e-6, index }));
	while (active.length > 0) {
		const sum = active.reduce((acc, entry) => acc + entry.weight, 0);
		const share = remaining / sum;
		const tooSmall = active.filter((entry) => entry.weight * share < COLUMN_MIN_WIDTH);
		if (tooSmall.length === 0) {
			for (const entry of active) result[entry.index] = entry.weight * share;
			break;
		}
		for (const entry of tooSmall) {
			result[entry.index] = COLUMN_MIN_WIDTH;
			remaining -= COLUMN_MIN_WIDTH;
		}
		const clamped = new Set(tooSmall.map((entry) => entry.index));
		active = active.filter((entry) => !clamped.has(entry.index));
	}
	return result;
}

/**
 * One pixel width per column, in order. `sum(widths) + gap * (n - 1)` equals
 * `stripWidth` whenever the strip is wide enough; otherwise every column sits
 * at the 240px floor and the strip scrolls horizontally.
 *
 * `pxWidth` is the persisted target. Targets that under-fill the strip are
 * grown proportionally (weight = pxWidth if set, else COLUMN_FRACTIONS) so no
 * blank region remains. When targets overflow, resized columns keep their
 * exact pxWidth and the remainder is distributed by fraction. A single column
 * always takes the whole strip.
 */
export function fillStripWidths(
	columns: readonly Column[],
	stripWidth: number,
	gap = 12,
): number[] {
	const n = columns.length;
	if (n === 0) return [];
	const spacing = isFiniteNumber(gap) ? gap : 12;
	const width = isFiniteNumber(stripWidth) ? stripWidth : FALLBACK_STRIP_WIDTH;
	// A single column fills the visible strip; the 240px floor wins on a
	// hypothetically tiny strip, which then scrolls.
	if (n === 1) return [Math.max(COLUMN_MIN_WIDTH, width)];

	const available = width - spacing * (n - 1);
	if (available < n * COLUMN_MIN_WIDTH) return columns.map(() => COLUMN_MIN_WIDTH);

	const fractions = columns.map((column) => {
		const fraction = COLUMN_FRACTIONS[column.width] ?? 1;
		return isFiniteNumber(fraction) && fraction > 0 ? fraction : 1;
	});
	const exact = columns.map((column) =>
		isFiniteNumber(column.pxWidth) ? Math.max(COLUMN_MIN_WIDTH, column.pxWidth) : null,
	);
	const targets = columns.map((_, index) => exact[index] ?? available * fractions[index]!);
	const totalTargets = targets.reduce((sum: number, target) => sum + target, 0);

	if (totalTargets <= available + 1e-9) {
		// Under-filled: grow every column proportionally to its persisted exact
		// width (when set) or its preset fraction.
		return distribute(available, columns.map((_, index) => exact[index] ?? fractions[index]!));
	}

	// Overflow: resized columns keep their exact target; the rest split what
	// remains by preset fraction.
	const result = columns.map((_, index) => exact[index] ?? 0);
	const free = columns.map((_, index) => index).filter((index) => exact[index] === null);
	if (free.length > 0) {
		const exactTotal = exact.reduce((sum: number, value) => sum + (value ?? 0), 0);
		const remainder = Math.max(free.length * COLUMN_MIN_WIDTH, available - exactTotal);
		const shares = distribute(remainder, free.map((index) => fractions[index]!));
		free.forEach((index, at) => { result[index] = shares[at]!; });
	}
	return result;
}

/**
 * Divider drag: the two adjacent columns trade pixels, never dropping below
 * the 240px floor on either side. Absolute values are returned so render and
 * store can share one resolved width.
 */
export function widthFromPointer(
	startWidth: number,
	startX: number,
	clientX: number,
	neighbourWidth: number,
): { width: number; neighbourWidth: number } {
	const from = isFiniteNumber(startWidth) ? startWidth : COLUMN_MIN_WIDTH;
	const neighbourStart = isFiniteNumber(neighbourWidth) ? neighbourWidth : COLUMN_MIN_WIDTH;
	const origin = isFiniteNumber(startX) ? startX : 0;
	const pointer = isFiniteNumber(clientX) ? clientX : origin;
	const total = from + neighbourStart;
	const ceiling = Math.max(COLUMN_MIN_WIDTH, total - COLUMN_MIN_WIDTH);
	const width = Math.max(COLUMN_MIN_WIDTH, Math.min(ceiling, from + (pointer - origin)));
	return { width, neighbourWidth: Math.max(COLUMN_MIN_WIDTH, total - width) };
}
