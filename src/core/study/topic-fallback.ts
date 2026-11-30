/**
 * T159 — the pure, last-resort topic finder. When the model never submits (and
 * its text answer is unusable), a file must still never be left topic-less.
 * Everything here is derived ONLY from the PDF's own outline (bookmarks/
 * contents) and the headings the text extractor already found — no model, no
 * IO, no invented content. The shape matches study-workers' TopicProposal.
 */

import type { LinkTarget } from "./links.ts";

export interface OutlineTopic {
	name: string;
	existingTopicId?: string;
	/** 02-T161: an existing topic this should sit under (the outline fallback never sets it). */
	parentTopicId?: string;
	from: number;
	to: number;
	summary: string;
	ideas: Array<{ name: string; summary: string; pages?: string }>;
	/** Types only — BU owns actually emitting these from the topic finder. */
	linkTo?: LinkTarget;
}

export interface TopicFallbackInput {
	fileName: string;
	pageCount: number;
	/** The outline string produced by documentOutline (Contents line + pN rows). */
	outline: string;
	/** The file already belongs to this topic: just that topic's ideas. */
	intoTopic?: string;
}

const NAME_WORDS = 4;
const NAME_CHARS = 32;
const MAX_IDEAS = 8;

/** A bounded, printable title: no page markers, punctuation or markdown. */
export function cleanFallbackName(raw: string, fallback: string): string {
	const cleaned = raw
		.replace(/^#+\s*/, "")
		.replace(/\s*\([^)]*\)\s*$/, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[^\p{L}\p{N} &/\-]+/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return fallback;
	return cleaned.split(" ").filter(Boolean).slice(0, NAME_WORDS).join(" ").slice(0, NAME_CHARS).trim() || fallback;
}

interface Entry { title: string; page: number }

/** Contents/bookmark entries first, then bracketed headings of each page row. */
export function entriesFromOutline(outline: string): Entry[] {
	const entries: Entry[] = [];
	const contents = outline.match(/^Contents:\s*(.*)$/m)?.[1];
	if (contents) {
		const re = /([^;]+?)\s*\(p\.(\d+)\)/g;
		for (const match of contents.matchAll(re)) {
			const title = cleanFallbackName(match[1] ?? "", "");
			const page = Number(match[2]);
			if (title && Number.isFinite(page) && page >= 1) entries.push({ title, page });
		}
	}
	for (const line of outline.split("\n")) {
		const row = /^p(\d+):\s*(?:\[([^\]]*)\]\s*)?(.*)$/.exec(line.trim());
		if (!row) continue;
		const page = Number(row[1]);
		if (!Number.isFinite(page) || page < 1) continue;
		for (const part of (row[2] ?? "").split("|")) {
			const title = cleanFallbackName(part, "");
			if (title) entries.push({ title, page });
		}
	}
	const byTitle = new Map<string, Entry>();
	for (const entry of entries) {
		const key = entry.title.toLowerCase();
		const prior = byTitle.get(key);
		if (!prior || entry.page < prior.page) byTitle.set(key, entry);
	}
	return [...byTitle.values()].sort((a, b) => a.page - b.page || a.title.localeCompare(b.title));
}

const clampPage = (n: number, pageCount: number): number => Math.min(pageCount, Math.max(1, Math.floor(n) || 1));

function topicFrom(fileName: string, entries: readonly Entry[], from: number, to: number, name: string, pageCount: number, existingTopicId?: string): OutlineTopic {
	const start = clampPage(from, pageCount);
	const end = Math.max(start, clampPage(to, pageCount));
	const ideas = entries.slice(0, MAX_IDEAS).map((entry) => ({
		name: entry.title,
		summary: `Covered around page ${entry.page}.`,
		pages: String(entry.page),
	}));
	const leading = entries.slice(0, 4).map((e) => e.title).join(", ");
	return {
		name,
		...(existingTopicId ? { existingTopicId } : {}),
		from: start,
		to: end,
		summary: entries.length
			? `${fileName}: ${leading}${entries.length > 4 ? ", and more" : ""} (pages ${start}–${end}).`
			: `${fileName}: material on ${name} (pages ${start}–${end}).`,
		ideas: ideas.length ? ideas : [{ name, summary: `Material in ${fileName}.`, pages: `${start}-${end}` }],
	};
}

/**
 * Derive 1–2 broad topics from the outline/bookmarks and headings. Two only
 * when the candidates clearly split into two page-ordered parts; otherwise one
 * topic spanning the file. A file with no readable text still gets ONE topic
 * named after the file, so it is never left topic-less.
 */
export function topicsFromOutline(input: TopicFallbackInput): OutlineTopic[] {
	const pageCount = Math.max(1, Math.floor(input.pageCount) || 1);
	const entries = entriesFromOutline(input.outline ?? "");
	const file = input.fileName.trim() || "Study material";
	if (input.intoTopic) {
		return [topicFrom(file, entries, 1, pageCount, cleanFallbackName(input.intoTopic, file), pageCount)];
	}
	if (entries.length === 0) {
		const name = cleanFallbackName(file.replace(/\.[a-z0-9]+$/i, ""), "Study material");
		return [topicFrom(file, [], 1, pageCount, name, pageCount)];
	}
	if (entries.length === 1) {
		const entry = entries[0]!;
		return [topicFrom(file, entries, entry.page, pageCount, entry.title, pageCount)];
	}
	if (entries.length === 2) {
		const [a, b] = entries as [Entry, Entry];
		return [
			topicFrom(file, [a], a.page, Math.max(a.page, b.page - 1), a.title, pageCount),
			topicFrom(file, [b], b.page, pageCount, b.title, pageCount),
		];
	}
	const split = Math.ceil(entries.length / 2);
	const first = entries.slice(0, split);
	const second = entries.slice(split);
	const boundary = second[0]!.page;
	return [
		topicFrom(file, first, first[0]!.page, Math.max(first[0]!.page, boundary - 1), first[0]!.title, pageCount),
		topicFrom(file, second, boundary, pageCount, second[0]!.title, pageCount),
	];
}
