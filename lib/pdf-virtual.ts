/** Pure helpers for the continuous PDF viewer: virtualization window, placeholder sizing, per-material doc cache. */

/** Pages to keep rendered: every visible page ± `margin`, clamped to 1..total. Empty when nothing is visible (hidden tab). */
export function windowPages(visible: Iterable<number>, total: number, margin = 1): Set<number> {
	const out = new Set<number>();
	for (const n of visible) {
		if (!Number.isInteger(n) || n < 1 || n > total) continue;
		for (let p = Math.max(1, n - margin); p <= Math.min(total, n + margin); p++) out.add(p);
	}
	return out;
}

export interface PageSize { width: number; height: number }

/** Placeholder sizes for all pages from the first page's aspect, overlaid with whatever is measured so far. */
export function placeholderSizes(total: number, first: PageSize, measured: ReadonlyMap<number, PageSize> | readonly (PageSize | undefined)[] = []): PageSize[] {
	const get = (i: number) => Array.isArray(measured) ? (measured as (PageSize | undefined)[])[i] : (measured as ReadonlyMap<number, PageSize>).get(i + 1);
	return Array.from({ length: total }, (_, i) => get(i) ?? first);
}

/**
 * Retry a failed byte-range read with capped backoff. pdf.js never re-asks for
 * a range, so giving up on an open document would leave its page blank: only
 * `stop` (aborted, or the document never opened) ends the loop.
 */
export async function retryRead<T>(read: () => Promise<T>, stop: (failures: number) => boolean, baseMs = 250): Promise<T> {
	for (let failures = 1; ; failures++) {
		try { return await read(); } catch (error) {
			if (stop(failures)) throw error;
			await new Promise((done) => setTimeout(done, Math.min(baseMs * 2 ** (failures - 1), 5000)));
		}
	}
}

export interface DocHandle<T> { promise: Promise<T>; release(): void }

/**
 * Refcounted cache of opened documents keyed by material. A second tile/tab for
 * the same key shares one download+parse; the doc is destroyed `idleMs` after
 * its last release so quick reopen is instant.
 */
export function createDocCache<T>(open: (key: string) => { promise: Promise<T>; destroy(): void }, idleMs = 60_000) {
	const entries = new Map<string, { task: { promise: Promise<T>; destroy(): void }; refs: number; timer: ReturnType<typeof setTimeout> | null }>();
	return {
		acquire(key: string): DocHandle<T> {
			let e = entries.get(key);
			if (!e) {
				const task = open(key);
				e = { task, refs: 0, timer: null };
				entries.set(key, e);
				task.promise.catch(() => { if (entries.get(key) === e) { entries.delete(key); } });
			}
			if (e.timer) { clearTimeout(e.timer); e.timer = null; }
			e.refs++;
			const entry = e;
			let released = false;
			return {
				promise: entry.task.promise,
				release() {
					if (released) return;
					released = true;
					if (--entry.refs > 0) return;
					entry.timer = setTimeout(() => {
						if (entries.get(key) === entry && entry.refs === 0) { entries.delete(key); entry.task.destroy(); }
					}, idleMs);
				},
			};
		},
		size: () => entries.size,
	};
}
