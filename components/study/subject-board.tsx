"use client";

/**
 * The subject Board tab (T07): a dense, stock-market-board-style grid with one tile per topic — mastery %, its
 * change over 7 days, a 14-day review sparkline, the due count and when the topic was last studied. Only the
 * cards payload is fetched here; the library and chat list already belong to the scope page.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerEvent } from "@/components/server-events";
import { buildSubjectBoard, sameGroup, timeAgo, topicsOf, type BoardTile, type Card, type ChatPlacement, type Library } from "@/src/core";
import { keyedSnapshot, writeSnapshot, type KeyedValue } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
import { useStudyLinks } from "./use-study-links";

type CardsData = { cards: Card[] };

const GRID = "mt-3 grid gap-2";
const GRID_STYLE = { gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" } as const;
const TILE = "block min-w-0 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lh-focus)]";

function TopicTile({ tile, subjectId }: { tile: BoardTile; subjectId: string }) {
	const delta = tile.masteryDelta;
	const tone = delta == null || delta === 0 ? "text-muted-foreground" : delta > 0 ? "text-success" : "text-error";
	const peak = Math.max(1, ...tile.reviews14d);
	const points = tile.reviews14d.map((count, i) => `${i * (104 / 13)},${22 - (count / peak) * 18}`).join(" ");

	return (
		<Link href={`/subjects/${subjectId}/${tile.topicId}`} data-testid={`board-tile-${tile.topicId}`} title={tile.name} className={TILE}>
			<span className="block truncate text-xs font-medium text-foreground">{tile.name}</span>

			<div className="mt-2 text-2xl font-title tabular-nums text-foreground">{tile.mastery == null ? "—" : `${tile.mastery}%`}</div>
			<div className={`mt-0.5 flex items-center gap-1 text-[11px] tabular-nums ${tone}`} title="Mastery change over the last 7 days">
				{delta == null ? "—" : delta === 0 ? "0%" : (
					<>
						<span aria-hidden="true">{delta > 0 ? "▲" : "▼"}</span>
						<span>{delta > 0 ? `+${delta}%` : `${Math.abs(delta)}%`}</span>
					</>
				)}
			</div>

			<div className="mt-3 flex items-center gap-2">
				<span className="text-muted-foreground" {...(tile.reviewsTotal === 0 ? { title: "No reviews in the last 14 days" } : {})}>
					<svg width="104" height="24" viewBox="0 0 104 24" preserveAspectRatio="none" aria-hidden="true">
						{tile.reviewsTotal === 0 ? (
							<line x1="0" y1="22" x2="104" y2="22" stroke="currentColor" opacity="0.4" />
						) : (
							<polyline fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" points={points} />
						)}
					</svg>
				</span>
				<span className="text-[10px] text-muted-foreground tabular-nums">{tile.reviewsTotal} · 14d</span>
			</div>

			<div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
				<span>Due <span className={tile.due > 0 ? "text-warning" : "text-muted-foreground"}>{tile.due}</span></span>
				<span>·</span>
				<span>{tile.lastStudied ? timeAgo(tile.lastStudied) : "Never"}</span>
			</div>
		</Link>
	);
}

export function SubjectBoard({ subjectId, library, chats }: {
	subjectId: string;
	library: Library;
	chats: ReadonlyArray<{ updatedAt: string; placement?: ChatPlacement }>;
}) {
	// Owner rule: no loading state. Paint the same card snapshot the Flashcards
	// tab writes, and revalidate quietly. A cold miss is the honest topic-only board.
	const query = new URLSearchParams({ subjectId }).toString();
	const cacheKey = `cards:${query}`;
	const cached = useSnapshot<CardsData>(cacheKey);
	const [fetched, setFetched] = useState<KeyedValue<CardsData> | null>(null);
	const cards = keyedSnapshot(fetched, cacheKey, cached)?.cards ?? [];
	const [peerCards, setPeerCards] = useState<Card[]>([]);
	const [failed, setFailed] = useState(false);
	const { links } = useStudyLinks();

	// `same` peers in other subjects are missing from `?subjectId=…`, so board.ts's
	// per-topic stats would have no rows to merge. Fetch those topic scopes too.
	const peers = useMemo(() => {
		if (!links.length) return [] as Array<{ subjectId: string; topicId: string }>;
		const ids = new Set<string>();
		for (const topic of topicsOf(library, subjectId)) {
			for (const id of sameGroup(links, topic.id)) if (id !== topic.id) ids.add(id);
		}
		return [...ids].flatMap((id) => {
			const topic = library.topics.find((t) => t.id === id);
			return topic && topic.subjectId !== subjectId ? [{ subjectId: topic.subjectId, topicId: topic.id }] : [];
		});
	}, [library, links, subjectId]);
	const peerKey = peers.map((p) => `${p.subjectId}:${p.topicId}`).join("|");

	const loadPeers = useCallback(async () => {
		if (!peerKey) { setPeerCards([]); return; }
		try {
			const lists = await Promise.all(peers.map(async (p) => {
				try {
					const res = await fetch(`/api/study/cards?subjectId=${encodeURIComponent(p.subjectId)}&topicId=${encodeURIComponent(p.topicId)}`, { cache: "no-store" });
					const data = await res.json() as { cards?: Card[] };
					return Array.isArray(data.cards) ? data.cards : [];
				} catch { return []; }
			}));
			const seen = new Set<string>(), all: Card[] = [];
			for (const card of lists.flat()) { if (!seen.has(card.id)) { seen.add(card.id); all.push(card); } }
			setPeerCards(all);
		} catch { setPeerCards([]); }
	}, [peerKey, peers]);

	const load = useCallback(async () => {
		try {
			const res = await fetch(`/api/study/cards?subjectId=${encodeURIComponent(subjectId)}`, { cache: "no-store" });
			const data = await res.json() as CardsData & { error?: string };
			if (Array.isArray(data.cards)) {
				const value = { cards: data.cards };
				setFetched({ key: cacheKey, value });
				writeSnapshot(cacheKey, value);
				setFailed(false);
			} else { setFailed(true); }
		} catch { setFailed(true); }
	}, [cacheKey, subjectId]);
	useEffect(() => { void load(); }, [load]);
	useEffect(() => { void loadPeers(); }, [loadPeers]);
	useServerEvent("sources-changed", () => { void load(); void loadPeers(); });

	// One scope's board: its own cards plus the merged peers' cards, both labelled by topic name.
	const boardCards = useMemo(() => {
		const seen = new Set<string>(), all: Card[] = [];
		for (const card of [...cards, ...peerCards]) { if (!seen.has(card.id)) { seen.add(card.id); all.push(card); } }
		return all;
	}, [cards, peerCards]);
	const tiles = buildSubjectBoard({ subjectId, library, cards: boardCards, chats }, links);
	const count = topicsOf(library, subjectId).length;

	return (
		<section className="mt-6" data-testid="subject-board">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="text-[11px] font-medium uppercase tracking-widest text-muted-foreground">Subject board</h2>
				<span className="text-[11px] text-muted-foreground">{tiles.length} topics · sorted by needs attention</span>
			</div>

			{failed && <p role="alert" className="mb-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-error">Could not load flashcard stats. Showing topic names only.</p>}
			{count === 0 ? (
				<p className="text-sm text-muted-foreground">No topics yet. Add a topic to see its board.</p>
			) : (
				<div className={GRID} style={GRID_STYLE}>
					{tiles.map((tile) => <TopicTile key={tile.topicId} tile={tile} subjectId={subjectId} />)}
				</div>
			)}
		</section>
	);
}
