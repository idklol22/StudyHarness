"use client";

/** The detail panels for nodes picked on the map or in the 3D graph: an idea shows what it means and
 *  where it was covered; a topic shows its ideas and every chat tagged/placed under it.
 *
 *  01-T162 — both cards also own the cross-subject link control: an "Add link" button in the header
 *  opens a search popover over every other topic/idea, and a quiet "Also taught in …?" bar renders
 *  the likely-same suggestions returned by GET /api/study/links. Candidates and the subject/node
 *  names come from GET /api/study/map — the links GET stays exactly { links, suggestions }. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Link2Icon } from "lucide-react";
import {
	endpointKey,
	ideaTargetHref,
	type AlsoInLine,
	type Library,
	type LinkEndpoint,
	type LinkRelation,
	type SameSuggestion,
	type StudyMap,
} from "@/src/core";
import type { MapIdea, MapSubject, MapTopic } from "@/src/core";
import { alsoInView, libraryFromStudyMap, useStudyLinks } from "./use-study-links";

interface Candidate { endpoint: LinkEndpoint; name: string; subjectName: string }
interface ResolvedNode { subjectName: string; nodeName: string }

let mapCache: StudyMap | null = null;
/** The last map payload (also a test seam for static renders). */
export function primeStudyMap(map: StudyMap | null): void { mapCache = map; }

/** Candidates + suggestion-name resolution + a refresh seam, shared by both cards. */
function useLinkData(): {
	suggestions: SameSuggestion[];
	map: StudyMap | null;
	candidates: Candidate[] | null;
	resolve: (endpoint: LinkEndpoint) => ResolvedNode | null;
	refresh: () => Promise<void>;
} {
	const [suggestions, setSuggestions] = useState<SameSuggestion[]>([]);
	const [map, setMap] = useState<StudyMap | null>(() => mapCache);

	const refresh = useCallback(async () => {
		try {
			const response = await fetch("/api/study/links", { cache: "no-store" });
			if (!response.ok) return;
			const data = (await response.json()) as { suggestions?: SameSuggestion[] };
			setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
		} catch { /* keep the last good list */ }
	}, []);

	useEffect(() => { void refresh(); }, [refresh]);

	useEffect(() => {
		let alive = true;
		fetch("/api/study/map", { cache: "no-store" })
			.then((response) => { if (!response.ok) throw new Error("bad"); return response.json() as Promise<{ map?: StudyMap }>; })
			.then((data) => { const next = data.map ?? null; mapCache = next; if (alive) setMap(next); })
			.catch(() => { if (alive) setMap(null); });
		return () => { alive = false; };
	}, []);

	// null means "still loading"; the popover renders nothing until the map arrives.
	const candidates = useMemo<Candidate[] | null>(() => {
		if (!map) return null;
		const list: Candidate[] = [];
		for (const subject of map.subjects) {
			for (const topic of subject.topics) list.push({ endpoint: { kind: "topic", id: topic.id }, name: topic.name, subjectName: subject.name });
			for (const idea of subject.ideas) list.push({ endpoint: { kind: "idea", id: idea.id }, name: idea.name, subjectName: subject.name });
		}
		return list;
	}, [map]);

	const resolve = useCallback((endpoint: LinkEndpoint): ResolvedNode | null => {
		if (!map) return null;
		for (const subject of map.subjects) {
			if (endpoint.kind === "topic") {
				const topic = subject.topics.find((t) => t.id === endpoint.id);
				if (topic) return { subjectName: subject.name, nodeName: topic.name };
			} else {
				const idea = subject.ideas.find((i) => i.id === endpoint.id)
					?? subject.topics.flatMap((t) => t.ideas).find((i) => i.id === endpoint.id);
				if (idea) return { subjectName: subject.name, nodeName: idea.name };
			}
		}
		return null;
	}, [map]);

	return { suggestions, map, candidates, resolve, refresh };
}

/** The quiet "Also in" rows. Ordinary Next links: middle/Ctrl+click and keyboard focus
 *  behave exactly like every other link in the app. Nothing renders until data resolves. */
export function AlsoInLines({ lines, more = 0, className = "" }: {
	lines: ReadonlyArray<AlsoInLine>;
	more?: number;
	className?: string;
}) {
	if (!lines.length) return null;
	return (
		<div className={`flex flex-col gap-1.5 text-[11px] leading-4 text-muted-foreground ${className}`} data-testid="also-in">
			{lines.map((line, i) => (
				<div key={`${line.href}:${i}`} data-testid="also-in-line" data-relation={line.relation} className="flex flex-wrap items-center gap-1.5">
					<Link2Icon size={12} className="size-3 shrink-0" aria-hidden="true" />
					<span className="flex min-w-0 items-center gap-1">
						<span className={`size-1.5 shrink-0 rounded-full ${line.relation === "same" ? "bg-primary" : "border border-muted-foreground"}`} aria-hidden="true" />
						<span>Also in: <Link href={line.href} className="hover:underline">{line.subjectName} › {line.nodeName}</Link> · {line.relation}</span>
					</span>
				</div>
			))}
			{more > 0 && <span className="whitespace-nowrap">+{more} more</span>}
		</div>
	);
}

async function postLinkAction(body: Record<string, unknown>): Promise<boolean> {
	try {
		const response = await fetch("/api/study/links", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return response.ok;
	} catch { return false; }
}

async function postLink(a: LinkEndpoint, b: LinkEndpoint, relation: LinkRelation): Promise<boolean> {
	return postLinkAction({ action: "add", a, b, relation });
}

async function dismissLink(a: LinkEndpoint, b: LinkEndpoint): Promise<boolean> {
	return postLinkAction({ action: "dismiss", a, b });
}

/** The header control + its popover. Escape/↑/↓/Enter and outside-click all close or act; every
 *  listener is torn down on close/unmount. */
function AddLinkButton({ own, candidates, onAdd }: {
	own: LinkEndpoint;
	candidates: Candidate[] | null;
	onAdd: (other: LinkEndpoint, relation: LinkRelation) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const root = useRef<HTMLSpanElement>(null);

	const results = useMemo(() => {
		const needle = query.trim().toLowerCase();
		const all = (candidates ?? []).filter((c) => endpointKey(c.endpoint) !== endpointKey(own));
		return needle ? all.filter((c) => `${c.name} ${c.subjectName}`.toLowerCase().includes(needle)) : all;
	}, [candidates, own.kind, own.id, query]);
	const current = Math.min(active, Math.max(0, results.length - 1));

	const apply = (candidate: Candidate, relation: LinkRelation) => {
		setOpen(false);
		setQuery("");
		setActive(0);
		void onAdd(candidate.endpoint, relation);
	};

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	return (
		<span ref={root} className="inline-flex">
			<button type="button" aria-label="Add link" title="Add link" data-testid="add-link"
				onClick={() => setOpen((v) => !v)}
				className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground">
				<Link2Icon size={14} aria-hidden="true" />
			</button>
			{open && (
				<div role="dialog" aria-label="Add link" data-testid="add-link-popover"
					onKeyDown={(event) => {
						if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
						else if (event.key === "ArrowDown") { event.preventDefault(); setActive((a) => Math.min(a + 1, Math.max(0, results.length - 1))); }
						else if (event.key === "ArrowUp") { event.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
						else if (event.key === "Enter" && !(event.target as HTMLElement).closest("button") && results.length) {
							event.preventDefault();
							apply(results[current]!, "same");
						}
					}}
					style={{ top: "100%", right: 0, zIndex: 30, width: "min(260px, 100%)", maxHeight: 280 }}
					className="absolute overflow-y-auto rounded-lg border border-border bg-card p-2 text-sm shadow-lg">
					<input autoFocus value={query} onChange={(event) => { setQuery(event.target.value); setActive(0); }}
						placeholder="Find a topic or idea" aria-label="Find a topic or idea"
						className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus-visible:border-ring" />
					{candidates === null ? null : results.length === 0 ? (
						<p className="px-1 py-2 text-muted-foreground">No match.</p>
					) : (
						<ul className="mt-1 flex flex-col">
							{results.map((candidate, index) => (
								<li key={endpointKey(candidate.endpoint)}
									className={`flex h-8 items-center gap-1 rounded px-1 ${index === current ? "bg-accent" : ""}`}>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-[13px] text-foreground">{candidate.name}</span>
										<span className="block truncate text-[11px] text-muted-foreground">{candidate.subjectName}</span>
									</span>
									<button type="button" data-testid="link-same"
										onClick={() => apply(candidate, "same")}
										className="h-5 rounded border border-border px-1.5 text-[11px] text-muted-foreground hover:text-foreground">same</button>
									<button type="button" data-testid="link-related"
										onClick={() => apply(candidate, "related")}
										className="h-5 rounded border border-border px-1.5 text-[11px] text-muted-foreground hover:text-foreground">related</button>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</span>
	);
}

/**
 * The calm auto-detect chip for a related/same match touching this endpoint.
 * `related` matches are the central T183 UX: a quiet "related to <Subject> › <Topic>"
 * chip with ✓ (accept as related) and ✕ (dismiss, persisted via POST dismiss).
 * `same` matches keep the older "Also taught in …?" wording. Hidden after dismiss.
 */
function LinkSuggestion({ endpoint, suggestions, resolve, onLink }: {
	endpoint: LinkEndpoint;
	suggestions: SameSuggestion[];
	resolve: (endpoint: LinkEndpoint) => ResolvedNode | null;
	onLink: (other: LinkEndpoint, relation: LinkRelation) => void;
}) {
	const [dismissed, setDismissed] = useState(false);
	const suggestion = suggestions.find((s) => endpointKey(s.a) === endpointKey(endpoint) || endpointKey(s.b) === endpointKey(endpoint));
	if (dismissed || !suggestion) return null;
	const other = endpointKey(suggestion.a) === endpointKey(endpoint) ? suggestion.b : suggestion.a;
	const label = resolve(other);
	if (!label) return null;
	const relation: LinkRelation = suggestion.relation ?? "same";
	const dismiss = () => {
		setDismissed(true); // calm: hide immediately, then persist (silent failure keeps it hidden this session)
		void dismissLink(endpoint, other);
	};
	return (
		<div data-testid="link-suggestion" data-relation={relation}
			className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-[11px] text-muted-foreground">
			<span className="min-w-0 basis-full sm:basis-auto sm:flex-1">
				{relation === "related"
					? <>related to {label.subjectName} › {label.nodeName}?</>
					: <>Also taught in {label.subjectName} › {label.nodeName}?</>}
			</span>
			<span className="flex items-center gap-1.5">
				<button type="button" data-testid="link-suggestion-accept" onClick={() => onLink(other, relation)}
					className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-foreground hover:bg-accent">✓ Link</button>
				<button type="button" data-testid="link-suggestion-dismiss" onClick={dismiss}
					className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground">× Dismiss</button>
			</span>
		</div>
	);
}

export function IdeaCard({ picked, library, onClose }: { picked: { idea: MapIdea; subject: MapSubject; topic?: MapTopic }; library?: Library; onClose: () => void }) {
	// 02-T161: clicking a redirected idea id opens the topic it was promoted into; unknown ids stay plain.
	const topicHref = library ? ideaTargetHref(library, picked.idea.id) : undefined;
	const own = useMemo<LinkEndpoint>(() => ({ kind: "idea", id: picked.idea.id }), [picked.idea.id]);
	const { suggestions, map, candidates, resolve, refresh } = useLinkData();
	const { links } = useStudyLinks();
	const alsoIn = useMemo(() => map && links.length ? alsoInView(libraryFromStudyMap(map), links, own) : null, [map, links, own]);
	const add = async (other: LinkEndpoint, relation: LinkRelation) => {
		if (await postLink(own, other, relation)) await refresh();
	};
	return (
		<div className="flex max-h-full flex-col overflow-y-auto rounded-xl border bg-card/95 p-4 text-sm shadow-xl backdrop-blur" data-testid="map-idea-card">
			<div className="relative flex items-start justify-between gap-3 border-b pb-3">
				<div className="min-w-0">
					<div className="truncate text-xs text-muted-foreground">{picked.subject.name}{picked.topic ? ` › ${picked.topic.name}` : ""}</div>
					{alsoIn && <AlsoInLines lines={alsoIn.lines} more={alsoIn.more} className="mt-1" />}
					<div className="mt-0.5 text-base font-medium text-card-foreground">{picked.idea.name}</div>
				</div>
				<div className="flex items-center gap-1">
					<AddLinkButton own={own} candidates={candidates} onAdd={add} />
					<button type="button" aria-label="Close details" onClick={onClose} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">×</button>
				</div>
			</div>
			<LinkSuggestion endpoint={own} suggestions={suggestions} resolve={resolve} onLink={(other, relation) => void add(other, relation)} />
			{topicHref && (
				<Link href={topicHref} data-testid="idea-open-topic" className="mt-2 inline-flex w-fit items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-foreground hover:bg-accent">Open topic</Link>
			)}
			{picked.idea.summary && <p className="py-3 leading-relaxed text-muted-foreground">{picked.idea.summary}</p>}
			<section className="border-t py-3">
				<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Files · {picked.idea.files.length}</div>
				{picked.idea.files.length ? (
					<ul className="flex flex-col gap-1.5">
						{picked.idea.files.map((f) => (
							<li key={f.materialId} className="flex items-start justify-between gap-2">
								<Link href={f.href} className="min-w-0 hover:underline">{f.label}</Link>
								{f.pages && <span className="shrink-0 text-xs text-muted-foreground">pages {f.pages}</span>}
							</li>
						))}
					</ul>
				) : <p className="text-muted-foreground">None yet.</p>}
			</section>
			<section className="border-t pt-3">
				<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Chats · {picked.idea.chats.length}</div>
				{picked.idea.chats.length ? (
					<ul className="flex flex-col gap-1.5">
						{picked.idea.chats.map((c) => <li key={c.id}><Link href={c.href} className="hover:underline">{c.title}</Link></li>)}
					</ul>
				) : <p className="text-muted-foreground">No chat about it yet.</p>}
			</section>
		</div>
	);
}

/** The topic's chat links — shared by the map's topic card and the 3D graph's scope card. */
export function TopicChats({ chats }: { chats: MapTopic["chats"] }) {
	return (
		<section className="border-t py-3">
			<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Chats · {chats.length}</div>
			{chats.length ? (
				<ul className="flex flex-col gap-1.5">
					{chats.map((c) => <li key={c.id}><Link href={c.href} className="hover:underline">{c.title}</Link></li>)}
				</ul>
			) : <p className="text-muted-foreground">No chats about it yet.</p>}
		</section>
	);
}

/** The compact card a topic node selects on the 2D map. Open keeps the old
 *  destination (the topic page); the node click no longer navigates by itself. */
export function TopicCard({ picked, onClose }: { picked: { topic: MapTopic; subject: MapSubject }; onClose: () => void }) {
	const own = useMemo<LinkEndpoint>(() => ({ kind: "topic", id: picked.topic.id }), [picked.topic.id]);
	const { suggestions, map, candidates, resolve, refresh } = useLinkData();
	const { links } = useStudyLinks();
	const alsoIn = useMemo(() => map && links.length ? alsoInView(libraryFromStudyMap(map), links, own) : null, [map, links, own]);
	const add = async (other: LinkEndpoint, relation: LinkRelation) => {
		if (await postLink(own, other, relation)) await refresh();
	};
	return (
		<div className="flex max-h-full flex-col overflow-y-auto rounded-xl border bg-card p-4 text-sm shadow-xl" data-testid="map-topic-card">
			<div className="relative flex items-start justify-between gap-3 border-b pb-3">
				<div className="min-w-0">
					<div className="truncate text-xs text-muted-foreground">{picked.subject.name} › {picked.topic.name}</div>
					{alsoIn && <AlsoInLines lines={alsoIn.lines} more={alsoIn.more} className="mt-1" />}
					<div className="mt-0.5 text-base font-medium text-card-foreground">{picked.topic.name}</div>
				</div>
				<div className="flex items-center gap-1">
					<AddLinkButton own={own} candidates={candidates} onAdd={add} />
					<button type="button" aria-label="Close details" onClick={onClose} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">×</button>
				</div>
			</div>
			<LinkSuggestion endpoint={own} suggestions={suggestions} resolve={resolve} onLink={(other, relation) => void add(other, relation)} />
			<p className="py-3 leading-relaxed text-muted-foreground">
				{picked.topic.ideas.length ? picked.topic.ideas.map((i) => i.name).join(", ") : "No ideas yet."}
			</p>
			<TopicChats chats={picked.topic.chats} />
			<Link href={picked.topic.href} className="mt-3 inline-flex w-fit items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-foreground hover:bg-accent">Open</Link>
		</div>
	);
}
