/**
 * TILED CHATS (T17): pure, browser-safe helpers for the multi-chat layout.
 *
 * The ids order is the left-to-right tile order (and the URL's `ids=` value);
 * `recent` is a separate most-recent-first focus history used to choose the
 * victim of a fourth add. No DOM, no React, no node deps.
 */

/** Maximum simultaneous tiles. */
export const MAX_TILES = 3;

/** Parse the `?ids=` search param (string or repeated-param array) into ids:
 *  comma split, trimmed, empty dropped, first occurrence kept, capped. */
export function parseTileIds(v: string | string[] | undefined): string[] {
	const raw = v === undefined ? [] : Array.isArray(v) ? v : [v];
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const value of raw) {
		for (const piece of String(value).split(",")) {
			const id = piece.trim();
			if (!id || seen.has(id)) continue;
			seen.add(id);
			ids.push(id);
			if (ids.length >= MAX_TILES) return ids;
		}
	}
	return ids;
}

/** Add/focus a tile. An existing id just moves to the front of `recent`;
 *  a third-slot add evicts the least-recently-focused tile AT ITS INDEX, so
 *  the other tiles never move. `recent` is always returned most-recent-first. */
export function addTileId(
	ids: readonly string[],
	recent: readonly string[],
	id: string,
	max = MAX_TILES,
): { ids: string[]; recent: string[]; focusedId: string } {
	const current = [...ids];
	const known = (candidate: string) => candidate !== id && current.includes(candidate);
	const ordered = recent.filter(known);

	const at = current.indexOf(id);
	if (at !== -1) return { ids: current, recent: [id, ...ordered], focusedId: id };

	if (current.length < max) {
		current.push(id);
		return { ids: current, recent: [id, ...ordered], focusedId: id };
	}

	// Least-recently-focused tile still present. In well-formed state this is
	// exactly `recent.at(-1)`; the reverse scan tolerates a stale history.
	const evicted = [...recent].reverse().find(known) ?? current[current.length - 1]!;
	current[current.indexOf(evicted)] = id;
	return { ids: current, recent: [id, ...ordered.filter(candidate => candidate !== evicted)], focusedId: id };
}

/** Focus one step, clamped to the current tile count (never wraps). */
export function moveTileFocus(i: number, n: number, dir: -1 | 1): number {
	return Math.max(0, Math.min(n - 1, i + dir));
}

/** Redistribute widths so each tile is at least `min` px when the container
 *  can afford it; otherwise fall back to an even split. Sum is always 1. */
export function clampTileFractions(f: readonly number[], available: number, min = 360): number[] {
	const n = f.length;
	if (n === 0) return [];
	const even = f.map(() => 1 / n);
	if (!(available > 0) || min <= 0) return even;

	const floor = min / available;
	if (floor * n > 1) return even; // even the minimum cannot fit

	const values = f.map(value => (Number.isFinite(value) && value > 0 ? value : 0));
	const sum = values.reduce((total, value) => total + value, 0);
	if (sum <= 0) return even;
	const out = values.map(value => value / sum);

	// Raise sub-minimum tiles to the floor, then take the deficit back from the
	// tiles that have room above the floor (one pass is enough: the total
	// above-floor capacity always covers the deficit when floor*n <= 1).
	const below = out.map((value, index) => (value < floor ? index : -1)).filter(index => index >= 0);
	if (below.length === 0) return out;
	let deficit = 0;
	for (const index of below) {
		deficit += floor - out[index]!;
		out[index] = floor;
	}
	const donors = out.map((value, index) => (value > floor ? index : -1)).filter(index => index >= 0);
	const capacity = donors.reduce((total, index) => total + out[index]! - floor, 0);
	if (capacity <= 0) return even;
	for (const index of donors) out[index] = floor + (out[index]! - floor) * (1 - deficit / capacity);
	return out;
}

/** Narrow containers show one tile at a time with a tab strip — even when
 *  only two tiles are open (three tiles' worth of width is the threshold). */
export function tilesNeedTabs(containerWidth: number, min = 360): boolean {
	return containerWidth < 3 * min;
}

/** Accumulate a trackpad wheel gesture. Only predominantly-horizontal
 *  movement counts; crossing `threshold` fires once and resets the accumulator.
 *  The per-gesture cooldown lives in the component, not in this pure step. */
export function swipeStep(dx: number, dy: number, acc: number, threshold = 60): { acc: number; dir: -1 | 0 | 1; fired: boolean } {
	if (Math.abs(dx) <= 1.2 * Math.abs(dy)) return { acc, dir: 0, fired: false };
	const next = acc + dx;
	if (Math.abs(next) >= threshold) return { acc: 0, dir: next > 0 ? 1 : -1, fired: true };
	return { acc: next, dir: 0, fired: false };
}

/** Scope a DOM id to one tile so prompt/session navigation cannot cross tiles. */
export function namespacedId(prefix: string, id: string): string {
	return prefix ? `${prefix}${id}` : id;
}
