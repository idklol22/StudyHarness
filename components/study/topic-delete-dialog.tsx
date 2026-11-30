"use client";

/**
 * 01-T160 — the delete-confirm dialog for topic menus. No visual redesign: a small centred modal with the
 * two delete modes. `promote` is the default and keeps the branch (children and files move up); `cascade`
 * takes the whole branch. The tree host mounts this in 02-T161; it only supplies the topic + counts and
 * learns about success through `onDeleted`. The request itself lives here so busy/error states are local.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { DeleteMode } from "@/src/core";

export interface TopicDeleteBodyProps {
	name: string;
	subtopics: number;
	files: number;
	mode: DeleteMode;
	busy: boolean;
	error: string | null;
	onCancel: () => void;
	onConfirm: () => void;
	onMode: (mode: DeleteMode) => void;
}

/** The dialog's paint + controls, exported for host tests (the shell owns state, keys and the portal). */
export function TopicDeleteBody({ name, subtopics, files, mode, busy, error, onCancel, onConfirm, onMode }: TopicDeleteBodyProps) {
	const modes: Array<{ value: DeleteMode; label: string }> = [
		{ value: "promote", label: "Move children and files up" },
		{ value: "cascade", label: "Delete everything under it" },
	];
	const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "ArrowDown" || event.key === "ArrowRight") { event.preventDefault(); onMode("cascade"); }
		else if (event.key === "ArrowUp" || event.key === "ArrowLeft") { event.preventDefault(); onMode("promote"); }
		else if (event.key === "Enter") {
			// Cancel/Delete are real buttons: let their native Enter/Space activation decide. Only the
			// panel and the radios confirm on Enter.
			if ((event.target as HTMLElement).closest?.("button, a")) return;
			event.preventDefault(); if (!busy) onConfirm();
		}
		else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
	};
	return (
		<div role="dialog" aria-modal="true" aria-labelledby="topic-delete-title" data-testid="topic-delete-dialog"
			className="topic-delete-panel" data-lh-glass tabIndex={-1} onKeyDown={keyDown}
			style={{
				boxSizing: "border-box", width: "min(420px, calc(100vw - 2rem))", minWidth: 0,
				border: "1px solid var(--color-border)",
				borderRadius: 12, padding: 20, zIndex: 60, color: "var(--color-foreground)",
			}}>
			<h2 id="topic-delete-title" data-testid="topic-delete-title" style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
				Delete {name}?
			</h2>
			{error && <p role="alert" data-testid="topic-delete-error" style={{ margin: "8px 0 0", fontSize: 12, color: "var(--color-destructive)" }}>{error}</p>}
			<p style={{ margin: "8px 0 0", fontSize: 14, color: "var(--color-muted-foreground)" }} data-testid="topic-delete-impact">
				It has {subtopics} subtopics and {files} files.
			</p>
			<div role="radiogroup" aria-label="Delete mode" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 16 }}>
				{modes.map((option) => (
					<label key={option.value} data-testid={`topic-delete-mode-${option.value}`}
						style={{
							display: "flex", alignItems: "center", gap: 8, height: 40, boxSizing: "border-box",
							border: "1px solid var(--color-border)", borderRadius: 8, padding: "0 8px", cursor: busy ? "not-allowed" : "pointer",
						}}>
						<input type="radio" name="topic-delete-mode" value={option.value} checked={mode === option.value}
							disabled={busy} onChange={() => onMode(option.value)} style={{ accentColor: "var(--color-ring)" }} />
						<span style={{ fontSize: 14 }}>{option.label}</span>
					</label>
				))}
			</div>
			<div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
				<button type="button" data-testid="topic-delete-cancel" onClick={onCancel} disabled={busy}
					style={{
						height: 32, padding: "0 12px", borderRadius: 6, border: "1px solid transparent",
						background: "transparent", color: "var(--color-muted-foreground)", cursor: "pointer",
						...(busy ? { opacity: 0.5 } : {}),
					}}>Cancel</button>
				<button type="button" data-testid="topic-delete-confirm" onClick={onConfirm} disabled={busy}
					style={{
						height: 32, padding: "0 12px", borderRadius: 6, border: "1px solid var(--color-destructive)",
						background: "var(--color-destructive)", color: "var(--color-card)", cursor: "pointer",
						...(busy ? { opacity: 0.5 } : {}),
					}}>{busy ? "Deleting…" : "Delete"}</button>
			</div>
		</div>
	);
}

export interface TopicDeleteDialogProps {
	/** The topic to delete; null/closed renders nothing. */
	topic: { id: string; name: string } | null;
	/** Counts shown in the impact line; the tree supplies them from `topicBranch`. */
	subtopics?: number;
	files?: number;
	onClose: () => void;
	/** Called after a successful delete with the chosen mode and the library returned by the API. */
	onDeleted?: (id: string, mode: DeleteMode, library: unknown) => void;
}

export function TopicDeleteDialog({ topic, subtopics = 0, files = 0, onClose, onDeleted }: TopicDeleteDialogProps) {
	const [mode, setMode] = useState<DeleteMode>("promote");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [mounted, setMounted] = useState(false);
	const inFlight = useRef(false);
	const scrimRef = useRef<HTMLDivElement | null>(null);
	const returnFocus = useRef<HTMLElement | null>(null);
	useEffect(() => setMounted(true), []);
	useEffect(() => { setMode("promote"); setBusy(false); setError(null); }, [topic?.id]);

	// Genuinely modal: remember the trigger, move focus onto the default (promote) radio so the focus ring
	// is visible, and put focus back where it came from when the dialog closes.
	useEffect(() => {
		if (!topic || !mounted) return;
		returnFocus.current = document.activeElement as HTMLElement | null;
		const panel = scrimRef.current?.querySelector<HTMLElement>("[role='dialog']");
		const promote = scrimRef.current?.querySelector<HTMLInputElement>("input[type='radio']:not([disabled])");
		(promote ?? panel)?.focus();
		return () => { returnFocus.current?.focus?.(); returnFocus.current = null; };
	}, [topic?.id, mounted]);

	/** Keep Tab inside the scrim; the panel (tabIndex -1) is the wrap point on Shift+Tab. */
	const trapTab = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "Tab") return;
		const root = scrimRef.current;
		if (!root) return;
		const nodes = Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
		if (!nodes.length) { event.preventDefault(); return; }
		const first = nodes[0]!, last = nodes[nodes.length - 1]!;
		const panel = root.querySelector<HTMLElement>("[role='dialog']");
		if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
		else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
	};

	const cancel = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
	const confirm = useCallback(async () => {
		if (!topic || busy || inFlight.current) return;
		inFlight.current = true;
		setBusy(true);
		setError(null);
		try {
			const response = await fetch("/api/study/library", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "delete-topic", id: topic.id, mode }),
			});
			const body = await response.json() as { error?: string; library?: unknown };
			if (!response.ok) throw new Error(body.error ?? `Delete failed (${response.status}).`);
			onDeleted?.(topic.id, mode, body.library);
			onClose();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Delete failed. Try again.");
		} finally {
			inFlight.current = false;
			setBusy(false);
		}
	}, [topic, mode, busy, onClose, onDeleted]);

	useEffect(() => {
		if (!topic) return;
		const onKey = (event: globalThis.KeyboardEvent) => {
			// The panel handles keys when it owns focus; this window listener covers focus on the scrim/body.
			if (event.defaultPrevented) return;
			if (event.key === "Escape") { event.preventDefault(); cancel(); return; }
			if (event.key === "ArrowUp" || event.key === "ArrowLeft") { event.preventDefault(); setMode("promote"); return; }
			if (event.key === "ArrowDown" || event.key === "ArrowRight") { event.preventDefault(); setMode("cascade"); return; }
			if (event.key === "Enter") {
				const target = event.target as HTMLElement | null;
				if (target?.closest?.("button, a")) return; // native Cancel/Delete activation, not a confirm
				event.preventDefault(); void confirm();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [topic, cancel, confirm]);

	if (!topic || !mounted) return null;
	return createPortal(
		<div ref={scrimRef} className="topic-delete-scrim" style={{ position: "fixed", inset: 0, zIndex: 60, background: "var(--lh-scrim)", display: "flex", alignItems: "center", justifyContent: "center" }}
			onKeyDown={trapTab}
			onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
			<TopicDeleteBody name={topic.name} subtopics={subtopics} files={files} mode={mode} busy={busy} error={error}
				onCancel={cancel} onConfirm={() => void confirm()} onMode={setMode} />
		</div>,
		document.body,
	);
}
