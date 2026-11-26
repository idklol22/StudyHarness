"use client";

/** T85 — the subject page's progress + pick-up card, pure so its numbers can be rendered in a test. */
import Link from "next/link";
import type { PickUps, ProgressTotals } from "@/src/core";

const emptyPick = "border-t py-3 text-xs text-muted-foreground";
const pickRow = "flex min-h-[46px] items-center gap-3 border-t outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring";

export function SubjectProgressCard({ totals, pick }: { totals: ProgressTotals; pick: PickUps }) {
	return (
		<div className="shrink-0 rounded-lg border bg-card p-4">
			<div className="flex flex-col gap-3">
				<div>
					<div className="flex items-center justify-between gap-3">
						<span className="text-[13px] text-muted-foreground">Pages read</span>
						<span className="font-mono text-xs">{totals.readPages} / {totals.pages}</span>
					</div>
					<div className="mt-2 h-[5px] overflow-hidden rounded-full bg-muted">
						<div className="h-full rounded-full bg-primary" style={{ width: `${totals.readPct}%` }} />
					</div>
				</div>
				<div>
					<p className="mb-1 text-[11px] font-medium uppercase tracking-widest text-muted-foreground">Pick up</p>
					{pick.file ? (
						<Link href={pick.file.href} className={pickRow}>
							<span className="min-w-0 flex-1">
								<span className="block truncate text-[13.5px]">{pick.file.title}</span>
								<span className="block truncate text-xs text-muted-foreground">{pick.file.sub}</span>
							</span>
							<span className="shrink-0 text-xs text-muted-foreground">{pick.file.cta}</span>
						</Link>
					) : <p className={emptyPick}>No file to pick up.</p>}
					{pick.chat ? (
						<Link href={pick.chat.href} className={pickRow}>
							<span className="min-w-0 flex-1">
								<span className="block truncate text-[13.5px]">{pick.chat.title}</span>
								<span className="block truncate text-xs text-muted-foreground">{pick.chat.sub}</span>
							</span>
							<span className="shrink-0 text-xs text-muted-foreground">{pick.chat.cta}</span>
						</Link>
					) : <p className={emptyPick}>No chats here yet.</p>}
				</div>
			</div>
		</div>
	);
}
