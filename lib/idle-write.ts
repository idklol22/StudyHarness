/**
 * T166 — one localStorage write per idle burst.
 *
 * The scheduler is injected so the coalescing logic is testable without a
 * browser: pass `requestIdle` in the app, a manual clock in tests. `flush()`
 * is for pagehide/visibilitychange/unmount so a pending change is never lost.
 */
export type Cancel = () => void;
export type Schedule = (run: () => void) => Cancel;

/** Browser idle scheduler with a timeout fallback (Safari has no rIC). */
export const requestIdle: Schedule = (run) => {
	if (typeof window === "undefined") {
		const timer = setTimeout(run, 0);
		return () => clearTimeout(timer);
	}
	const w = window as Window & {
		requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
		cancelIdleCallback?: (handle: number) => void;
	};
	if (typeof w.requestIdleCallback === "function") {
		const handle = w.requestIdleCallback(run, { timeout: 1000 });
		return () => w.cancelIdleCallback?.(handle);
	}
	const timer = w.setTimeout(run, 200);
	return () => w.clearTimeout(timer);
};

export interface IdleWriter<T> {
	/** Replace the pending value; the already-scheduled write is moved to idle. */
	queue(value: T): void;
	/** Write immediately if anything is pending (unload / unmount / blur). */
	flush(): void;
	/** Drop the pending value without writing it. */
	cancel(): void;
}

export function createIdleWriter<T>(write: (value: T) => void, schedule: Schedule = requestIdle): IdleWriter<T> {
	let pending: T | undefined;
	let hasPending = false;
	let cancelPending: Cancel | null = null;

	const deliver = () => {
		cancelPending = null;
		if (!hasPending) return;
		const value = pending as T;
		pending = undefined;
		hasPending = false;
		write(value);
	};

	return {
		queue(value) {
			pending = value;
			hasPending = true;
			cancelPending?.();
			cancelPending = schedule(deliver);
		},
		flush() {
			cancelPending?.();
			cancelPending = null;
			deliver();
		},
		cancel() {
			cancelPending?.();
			cancelPending = null;
			pending = undefined;
			hasPending = false;
		},
	};
}
