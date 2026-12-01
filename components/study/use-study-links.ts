"use client";

/**
 * 02-T163 — the one client reader for the cross-subject link store. The link API
 * (GET /api/study/links → { links, suggestions }) is unchanged: only `links` is
 * consumed here. A module-level cache means every card/map/panel on a page shares
 * one payload, and a failed fetch is silent (an empty list, never an error state).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNotifyHub } from "@/components/server-events";
import {
	alsoInLines, endpointKey, linksFor, parseLinks, resolveEndpoint,
	type AlsoInLine, type Library, type LinkEndpoint, type MapIdea, type StudyLink, type StudyMap,
} from "@/src/core";

let cache: StudyLink[] | null = null;
/** One GET for every mounted consumer. A failed refresh keeps the last good payload. */
let inflight: Promise<StudyLink[]> | null = null;

/** Current shared payload (null = never loaded). Also a test seam for static renders. */
export function cachedStudyLinks(): StudyLink[] | null { return cache; }
export function primeStudyLinks(links: StudyLink[] | null): void { cache = links ? [...links] : null; }

/**
 * T183: persist a dismissed suggestion pair so the calm "related" chips never come back.
 * A failed POST is reported so the caller can keep the chip; successes are silent.
 */
export async function dismissStudyLinkSuggestion(a: LinkEndpoint, b: LinkEndpoint): Promise<boolean> {
	try {
		const response = await fetch("/api/study/links", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "dismiss", a, b }),
		});
		return response.ok;
	} catch { return false; }
}

function loadStudyLinks(): Promise<StudyLink[]> {
	if (inflight) return inflight;
	inflight = (async () => {
		try {
			const response = await fetch("/api/study/links", { cache: "no-store" });
			if (!response.ok) throw new Error("bad");
			const data = (await response.json()) as { links?: unknown };
			const next = parseLinks({ version: 1, links: Array.isArray(data.links) ? data.links : [] }).links;
			cache = next;
			return next;
		} catch {
			// Silent empty only when nothing was ever loaded: never wipe a good cache.
			if (cache === null) cache = [];
			return cache ?? [];
		} finally {
			inflight = null;
		}
	})();
	return inflight;
}

export function useStudyLinks(): { links: StudyLink[]; refresh: () => Promise<void> } {
	// No placeholder and no flicker: the cache is read synchronously on first render;
	// before anything has loaded the list is simply empty.
	const [links, setLinks] = useState<StudyLink[]>(() => cache ?? []);
	const refresh = useCallback(async () => {
		setLinks(await loadStudyLinks());
	}, []);
	useEffect(() => { void refresh(); }, [refresh]);
	// Live refresh when a provider is mounted; the cards also render standalone
	// (SSR/tests), where there is no event channel and the initial GET is enough.
	const hub = useNotifyHub();
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	useEffect(() => {
		if (!hub) return;
		const off = hub.subscribe("sources-changed", () => { void refreshRef.current(); });
		return () => { off(); };
	}, [hub]);
	return { links, refresh };
}

/** The map is already fetched by the cards and both maps; fold it into the minimal
 *  Library shape the pure link resolvers read (no new endpoint, no extra payload). */
export function libraryFromStudyMap(map: StudyMap): Library {
	const ideaOf = (i: MapIdea) => ({
		id: i.id,
		name: i.name,
		summary: i.summary,
		files: i.files.map((f) => ({ materialId: f.materialId, ...(f.pages ? { pages: f.pages } : {}) })),
		chats: i.chats.map((c) => c.id),
	});
	return {
		version: 1,
		subjects: map.subjects.map((s) => ({
			id: s.id, name: s.name, createdAt: "", context: "",
			...(s.ideas.length ? { ideas: s.ideas.map(ideaOf) } : {}),
		})),
		topics: map.subjects.flatMap((s) => s.topics.map((t) => ({
			id: t.id, subjectId: s.id, name: t.name, parentId: t.parentId ?? null, order: 0, createdAt: "", context: "",
			...(t.ideas.length ? { ideas: t.ideas.map(ideaOf) } : {}),
		}))),
		materials: [],
	};
}

/** "Also in" lines plus how many resolved peers were left out by the three-line cap. */
export function alsoInView(lib: Library, links: ReadonlyArray<StudyLink>, endpoint: LinkEndpoint): { lines: AlsoInLine[]; more: number } {
	const lines = alsoInLines(lib, links, endpoint);
	const key = endpointKey(endpoint);
	const resolved = linksFor(links, endpoint).filter((l) => resolveEndpoint(lib, endpointKey(l.a) === key ? l.b : l.a) !== null).length;
	return { lines, more: Math.max(0, resolved - lines.length) };
}
