"use client";

/**
 * T79 — the subject Files tab: a two-column grid of idea-aware cards with a small search/group/sort
 * toolbar. Notes are cards too. Loading and error states belong to the parent page; per-file actions
 * stay on the topic page's FilesTable.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ImageIcon, MicIcon, SearchIcon } from "lucide-react";
import {
	filterSubjectFiles, subjectFileCards, topicsOf,
	type Library, type Material, type MaterialProgress,
	type SubjectFilesGroup, type SubjectFilesSort,
} from "@/src/core";

const GROUP_KEY = "lh.subject.files.group";
const SORT_KEY = "lh.subject.files.sort";

const GROUPS: ReadonlyArray<{ id: SubjectFilesGroup; label: string }> = [
	{ id: "topic", label: "By topic" },
	{ id: "all", label: "All" },
];
const SORTS: ReadonlyArray<{ id: SubjectFilesSort; label: string }> = [
	{ id: "unread", label: "Unread first" },
	{ id: "name", label: "Name" },
	{ id: "newest", label: "Newest" },
];

const segment = (selected: boolean): string =>
	`rounded px-2 py-1 text-[11px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`;

function FileCard({ card, highlighted, onRetryTopics }: { card: ReturnType<typeof subjectFileCards>[number]; highlighted: boolean; onRetryTopics?: (id: string) => void }) {
	const stateTone = card.tone === "warn" ? "text-warning" : card.tone === "ok" ? "text-success" : "text-muted-foreground";
	const MediaIcon = card.mediaKind === "image" ? ImageIcon : card.mediaKind === "audio" ? MicIcon : null;
	return (
		<div className={`flex min-w-0 flex-col rounded-[10px] border bg-card transition-colors hover:border-border-strong hover:bg-accent/40 ${highlighted ? "border-primary" : "border-border"}`} data-testid="file-card-shell">
			<Link
				href={card.href}
				data-testid={card.mediaKind ? "media-card" : "file-card"}
				data-material-id={card.id}
				data-hl={highlighted}
				data-media-kind={card.mediaKind ?? ""}
				data-media-src={card.mediaSrc ?? ""}
				data-duration-sec={card.durationSec ?? ""}
				data-date-label={card.dateLabel}
				className="flex min-w-0 flex-col p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<div className="flex min-w-0 items-baseline gap-2">
					{card.mediaKind === "image" && card.mediaSrc && (
						// eslint-disable-next-line @next/next/no-img-element
						<img src={card.mediaSrc} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border border-border object-cover" />
					)}
					<span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{card.name}</span>
					{MediaIcon && <MediaIcon className="size-3.5 shrink-0 self-center text-muted-foreground" aria-hidden="true" />}
					<span className={`shrink-0 text-xs ${stateTone}`}>{card.state}</span>
				</div>
				<p className="mt-1.5 min-h-[37px] line-clamp-2 text-[12.5px] leading-[1.5] text-muted-foreground">{card.description}</p>
				<div className="mt-2 flex items-center gap-2">
					<div className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
						<div className={`h-full rounded-full ${card.isNote ? "bg-border-strong" : "bg-primary"}`} style={{ width: `${Math.round(card.ratio * 100)}%` }} />
					</div>
					<span className="shrink-0 font-mono text-[11px] text-muted-foreground">{card.pp}</span>
				</div>
			</Link>
			{/* T159: a failed or interrupted digest stays visible, including while a retry runs.
			    T176 review: the last-known state and a stable "Retry" label stay
			    on screen; `disabled` + `aria-busy` make the action inert. */}
			{card.retryTopics && (
				<div className="flex items-center justify-between gap-2 border-t px-3 py-1.5" data-testid="topics-pending" title={card.digestError}>
					<span className="text-[11px] text-warning">Topics pending: retry</span>
					{onRetryTopics && (
						<button
							type="button"
							data-testid="topic-retry"
							aria-label={`Retry finding topics for ${card.name}`}
							title={card.digestError}
							disabled={card.retrying}
							aria-busy={card.retrying}
							onClick={(e) => { e.preventDefault(); e.stopPropagation(); onRetryTopics(card.id); }}
							className="shrink-0 rounded border px-2 py-0.5 text-[11px] text-primary hover:bg-accent disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent"
						>Retry</button>
					)}
				</div>
			)}
		</div>
	);
}

export function SubjectFiles(props: {
	library: Library
	subjectId: string
	files: readonly Material[]
	progress: readonly MaterialProgress[]
	/** The picked map idea's file; only this card gets `data-hl` and the primary border. */
	highlightMaterialId?: string
	/** Accepted for parity with FilesTable; the page's header owns the picker. */
	onAddFiles?: () => void
	/** T159: re-run the background topic digest of a file whose digest failed. */
	onRetryTopics?: (id: string) => void
	busy?: boolean
}) {
	const { library, subjectId, files, progress, highlightMaterialId, onRetryTopics } = props;
	const [query, setQuery] = useState("");
	const [group, setGroup] = useState<SubjectFilesGroup>("all");
	const [sort, setSort] = useState<SubjectFilesSort>("unread");

	useEffect(() => {
		try {
			const savedGroup = localStorage.getItem(GROUP_KEY);
			if (savedGroup === "all" || savedGroup === "topic") setGroup(savedGroup);
			const savedSort = localStorage.getItem(SORT_KEY);
			if (savedSort === "unread" || savedSort === "name" || savedSort === "newest") setSort(savedSort);
		} catch { /* storage is best-effort */ }
	}, []);

	const chooseGroup = (next: SubjectFilesGroup) => {
		setGroup(next);
		try { localStorage.setItem(GROUP_KEY, next); } catch { /* storage is best-effort */ }
	};
	const chooseSort = (next: SubjectFilesSort) => {
		setSort(next);
		try { localStorage.setItem(SORT_KEY, next); } catch { /* storage is best-effort */ }
	};

	const cards = useMemo(() => subjectFileCards(library, files, progress), [library, files, progress]);
	// Heading order comes from topicsOf, not from the order materials were uploaded in.
	const topicNames = useMemo(() => topicsOf(library, subjectId).map((t) => t.name), [library, subjectId]);
	const sections = useMemo(() => (group === "topic"
		? filterSubjectFiles(cards, query, "topic", sort, topicNames)
		: [{ name: "", cards: filterSubjectFiles(cards, query, "all", sort) }]), [cards, query, group, sort, topicNames]);
	const noMatch = cards.length > 0 && sections.every((section) => section.cards.length === 0);

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="subject-files" data-subject-id={subjectId}>
			<div className="flex shrink-0 flex-wrap gap-[10px] px-[18px] py-3" data-testid="subject-files-toolbar">
				<label className="flex h-[34px] min-w-0 flex-1 basis-full items-center gap-1.5 rounded-md border border-border px-2 focus-within:border-ring sm:basis-auto">
					<SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setQuery(""); } }}
						placeholder="Find a file, or what's in it"
						aria-label="Find a file"
						data-testid="subject-files-search"
						className="h-full w-full min-w-0 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground"
					/>
				</label>
				<div className="flex shrink-0 items-center rounded-md border border-border p-[2px]" role="group" aria-label="Grouping" data-testid="subject-files-group">
					{GROUPS.map(({ id, label }) => (
						<button
							key={id}
							type="button"
							aria-pressed={group === id}
							data-testid={`subject-files-group-${id}`}
							onClick={() => chooseGroup(id)}
							className={segment(group === id)}
						>{label}</button>
					))}
				</div>
				<div className="flex shrink-0 items-center rounded-md border border-border p-[2px]" role="group" aria-label="Sorting" data-testid="subject-files-sort">
					{SORTS.map(({ id, label }) => (
						<button
							key={id}
							type="button"
							aria-pressed={sort === id}
							data-testid={`subject-files-sort-${id}`}
							onClick={() => chooseSort(id)}
							className={segment(sort === id)}
						>{label}</button>
					))}
				</div>
			</div>
			{cards.length === 0 ? (
				<div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px]">
					<p className="text-[12.5px] text-muted-foreground">No files yet. Add them with Add files or drop them here.</p>
				</div>
			) : (
				<div
					className="grid min-h-0 flex-1 grid-cols-1 gap-[10px] overflow-x-hidden overflow-y-auto px-[18px] pb-[18px] [align-content:start] sm:grid-cols-2"
					data-testid="subject-files-grid"
				>
					{sections.map((section) => (
						<Fragment key={section.name || "all"}>
							{section.name && (
								<h3 className="col-span-full pb-[2px] pt-[10px] text-[13px] font-semibold" data-testid="subject-files-heading">
									{section.name} <span className="font-normal text-muted-foreground">{section.cards.length}</span>
								</h3>
							)}
							{section.cards.map((card) => <FileCard key={card.id} card={card} highlighted={highlightMaterialId === card.id} onRetryTopics={onRetryTopics} />)}
						</Fragment>
					))}
					{noMatch && <p className="col-span-full py-3 text-[12.5px] text-muted-foreground">No files match that search.</p>}
				</div>
			)}
		</div>
	);
}
