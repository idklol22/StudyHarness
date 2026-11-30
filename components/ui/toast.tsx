"use client";

/**
 * T167 — the global toast surface.
 *
 * Toasts are intentionally decoupled from the actions that raise them:
 * `applyOptimistic()` (lib/optimistic.ts) fires a window event on rollback,
 * and this viewport is the single listener. Components may also call
 * `useToast().show()` directly. The viewport is portaled to <body> so it
 * cannot inherit a dialog's stacking context or transform.
 */
import {
	createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { TOAST_EVENT, type ToastDetail } from "@/lib/optimistic";
import { cn } from "@/lib/utils";

export interface Toast extends ToastDetail {
	id: number;
	/** The exit animation runs for the fast token before the row unmounts. */
	closing?: boolean;
}

interface ToastContextValue {
	show: (detail: ToastDetail | string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const noToast: ToastContextValue = { show: () => {} };

export function useToast(): ToastContextValue {
	return useContext(ToastContext) ?? noToast;
}

let sequence = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const [body, setBody] = useState<HTMLElement | null>(null);
	const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

	useEffect(() => { setBody(document.body); }, []);
	useEffect(() => () => { for (const timer of timers.current) clearTimeout(timer); }, []);

	const show = useCallback((detail: ToastDetail | string) => {
		const normalized: ToastDetail = typeof detail === "string" ? { message: detail, tone: "info" } : detail;
		sequence += 1;
		const id = sequence;
		setToasts((current) => [...current.slice(-3), { ...normalized, id }]);
		// Read long enough to act, then leave on the fast token rather than
		// disappearing in a frame. Both timers are cleared on unmount.
		// Drop each handle once it fires so the ref never grows with the
		// number of toasts shown during a long session.
		const after = (fn: () => void, ms: number): void => {
			const handle = setTimeout(() => {
				timers.current = timers.current.filter((t) => t !== handle);
				fn();
			}, ms);
			timers.current.push(handle);
		};
		after(() => {
			setToasts((current) => current.map((toast) => toast.id === id ? { ...toast, closing: true } : toast));
			after(() => {
				setToasts((current) => current.filter((toast) => toast.id !== id));
			}, 120);
		}, 5000);
	}, []);

	useEffect(() => {
		const listener = (event: Event) => {
			const detail = (event as CustomEvent<ToastDetail | string>).detail;
			if (detail !== undefined) show(detail);
		};
		window.addEventListener(TOAST_EVENT, listener);
		return () => window.removeEventListener(TOAST_EVENT, listener);
	}, [show]);

	const value = useMemo(() => ({ show }), [show]);
	return (
		<ToastContext.Provider value={value}>
			{children}
			{body && createPortal(<ToastViewport toasts={toasts} />, body)}
		</ToastContext.Provider>
	);
}

function ToastViewport({ toasts }: { toasts: Toast[] }) {
	if (toasts.length === 0) return null;
	return (
		<div data-testid="toast-viewport" aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[120] flex flex-col items-end gap-2">
			{toasts.map((toast) => (
				<div
					key={toast.id}
					role="status"
					data-slot="toast"
					data-state={toast.closing ? "closed" : "open"}
					data-tone={toast.tone}
					className={cn(
						"lh-motion-toast pointer-events-auto max-w-80 rounded-md border border-border bg-card px-3 py-2 text-xs text-foreground shadow-lg",
						toast.tone === "error" && "border-error/50 text-error",
						toast.tone === "success" && "border-success/50",
					)}
				>
					{toast.message}
				</div>
			))}
		</div>
	);
}
