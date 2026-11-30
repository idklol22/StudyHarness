/**
 * T167 — one optimistic-action seam for writes that must feel instant.
 *
 * The caller paints `optimistic` synchronously (via `onApply`), then the
 * helper awaits the real action. On success `onCommit` reconciles with the
 * server's view; on rejection `onRollback` restores the original value and a
 * toast is emitted. The helper never rejects: a failed write is an expected
 * UI state, not an exceptional control flow for the caller.
 */

export type ToastTone = "error" | "info" | "success";

export interface ToastDetail {
	message: string;
	tone: ToastTone;
}

export const TOAST_EVENT = "lh:toast";

/** Fire-and-forget toast bridge; the global ToastViewport listens for it. */
export function emitToast(detail: ToastDetail | string): void {
	const normalized: ToastDetail = typeof detail === "string" ? { message: detail, tone: "info" } : detail;
	const scope = globalThis as {
		window?: { dispatchEvent?: (event: Event) => boolean };
		CustomEvent?: new (type: string, init?: { detail?: unknown }) => Event;
	};
	const Ctor = scope.CustomEvent ?? (typeof CustomEvent === "function" ? CustomEvent : undefined);
	if (!Ctor || typeof scope.window?.dispatchEvent !== "function") return;
	scope.window.dispatchEvent(new Ctor(TOAST_EVENT, { detail: normalized }));
}

export interface ApplyOptimisticOptions<T> {
	/** The value on screen before the action; used verbatim on rollback. */
	current: T;
	/** The immediate local result (or a producer of it). */
	optimistic: T | ((current: T) => T);
	/** The real write. Rejection is handled, not propagated. */
	action: () => Promise<T>;
	onApply?: (value: T) => void;
	onCommit?: (value: T) => void;
	onRollback?: (value: T, error: unknown) => void;
	toastMessage?: string | ((error: unknown) => string);
	/** Injectable in tests; defaults to the global toast bridge. */
	emit?: (detail: ToastDetail) => void;
}

export interface ApplyOptimisticResult<T> {
	value: T;
	committed: boolean;
	error?: unknown;
}

export async function applyOptimistic<T>({
	current,
	optimistic,
	action,
	onApply,
	onCommit,
	onRollback,
	toastMessage,
	emit = emitToast,
}: ApplyOptimisticOptions<T>): Promise<ApplyOptimisticResult<T>> {
	// A generic T may itself be callable; narrow with a cast so the union is
	// resolved at this seam instead of accidentally calling a value of type T.
	const next = typeof optimistic === "function" ? (optimistic as (current: T) => T)(current) : optimistic;
	onApply?.(next);
	try {
		const committed = await action();
		onCommit?.(committed);
		return { value: committed, committed: true };
	} catch (error) {
		onRollback?.(current, error);
		const message = typeof toastMessage === "function"
			? toastMessage(error)
			: toastMessage ?? "Could not save changes. Your edit was reverted.";
		emit({ message, tone: "error" });
		return { value: current, committed: false, error };
	}
}
