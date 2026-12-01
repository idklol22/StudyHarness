"use client";

/** T185: the provenance look shared by the topic tree, topic page, subject page and the map. Core is untouched;
 *  reference-only is dim with a soft accent; mixed has a thin accent. Styles live in globals.css (data-coverage). */
import { useEffect, useRef, useState } from "react";
import type { Library } from "@/src/core";
import { becameCurrent, coverageOf, provenanceNote, type TopicCoverage } from "@/src/core/study/topic-provenance";

/** Attributes for any element standing for a topic: the coverage hook and the tooltip. Core adds nothing. */
export function provenanceProps(lib: Library | null | undefined, topicId: string): { "data-coverage"?: TopicCoverage; title?: string } {
	if (!lib) return {};
	const coverage = coverageOf(lib, topicId);
	return coverage === "core" ? {} : { "data-coverage": coverage, title: provenanceNote(lib, topicId) };
}

const SEEN = "lh-prov-seen";
/** True once per topic, for a moment, when new material moves it out of reference-only. */
export function useBecameCurrent(lib: Library | null | undefined, topicId: string): boolean {
	const before = useRef<Library | null | undefined>(lib);
	const [now, setNow] = useState(false);
	useEffect(() => {
		const prev = before.current;
		before.current = lib;
		if (!prev || !lib || !becameCurrent(prev, lib, topicId)) return;
		try {
			const seen = new Set<string>(JSON.parse(localStorage.getItem(SEEN) ?? "[]"));
			if (seen.has(topicId)) return;
			seen.add(topicId); localStorage.setItem(SEEN, JSON.stringify([...seen].slice(-200)));
		} catch { /* storage blocked: show it this once */ }
		setNow(true);
		const t = setTimeout(() => setNow(false), 4000);
		return () => clearTimeout(t);
	}, [lib, topicId]);
	return now;
}

export function NowCurrentNote({ show }: { show: boolean }) {
	return show ? <span data-testid="now-current" role="status" className="text-[11px] text-muted-foreground">Now in your current material</span> : null;
}

/** Small legend for the tree header; only rendered when a reference-only or mixed topic exists. */
export function ProvenanceLegend({ lib, subjectId }: { lib: Library | null | undefined; subjectId: string }) {
	if (!lib) return null;
	const kinds = new Set(lib.topics.filter((t) => t.subjectId === subjectId).map((t) => coverageOf(lib, t.id)));
	if (!kinds.has("reference-only") && !kinds.has("mixed")) return null;
	return (
		<p data-testid="provenance-legend" className="mb-1 flex flex-wrap items-center gap-x-3 px-1 text-[11px] text-muted-foreground">
			<span data-coverage="reference-only" className="rounded px-1">Reference only</span>
			<span data-coverage="mixed" className="rounded pl-1.5">Also in reference</span>
		</p>
	);
}
