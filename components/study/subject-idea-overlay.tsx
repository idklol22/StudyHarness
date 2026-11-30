"use client";

/** T80 — the compact source overlay shown over the subject map when an idea is
 *  picked. Presentational only: the parent owns the picked idea, the highlight
 *  and chat creation. */
import { useEffect } from "react";
import type { IdeaAction } from "@/src/core";

export function SubjectIdeaOverlay({ name, action, starting = false, onOpen, onAsk, onClose }: {
	name: string;
	action: IdeaAction;
	starting?: boolean;
	onOpen: () => void;
	onAsk: () => void;
	onClose: () => void;
}) {
	// Picking an idea leaves focus on the map node, so a keydown bubbled from
	// the overlay never fires. Escape must close it from anywhere on the page.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);
	return (
		<div
			data-testid="subject-idea-overlay"
			className="absolute left-[10px] right-[10px] bottom-[10px] z-30 rounded-lg border bg-card p-3 shadow-lg flex flex-col gap-3 lh-no-drag"
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}}
		>
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0 flex-1 truncate text-[14.5px] font-semibold leading-[1.35]">{name}</div>
				<button
					type="button"
					aria-label="Close"
					onClick={onClose}
					className="-mr-1 -mt-1 shrink-0 rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>×</button>
			</div>
			<div className="min-w-0 truncate text-[12.5px] text-muted-foreground">{action.from}</div>
			<div className="flex flex-wrap items-center gap-[6px]">
				{action.openLabel && (
					<button
						type="button"
						data-testid="subject-idea-open"
						onClick={onOpen}
						className="h-7 max-w-full truncate rounded-md border border-primary bg-primary px-2.5 text-[12px] text-primary-foreground outline-none transition-colors hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
					>{action.openLabel}</button>
				)}
				<button
					type="button"
					data-testid="subject-idea-ask"
					onClick={onAsk}
					disabled={starting}
					className="h-7 rounded-md border border-border px-2.5 text-[12px] outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
				>{starting ? "Starting…" : "Ask about it"}</button>
			</div>
		</div>
	);
}
