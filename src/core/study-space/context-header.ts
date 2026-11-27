/**
 * 01-T130 — pure helpers for the study-space chat tile's visible-context
 * header. No React, no DOM, no IO: the tile builds the header from
 * `useStudySpace().visibleContext()` and the server sanitizes the string it
 * receives before injecting it as a one-turn instruction.
 *
 * The header is a compact, bounded description of what the learner is looking
 * at. It is NOT a retrieval limit and is never persisted with the transcript.
 */

import type { VisibleContextEntry } from "./kinds.ts";

/** At most this many tile lines reach the model. */
export const CONTEXT_HEADER_MAX_LINES = 12;
/** <300 tokens by the repo's conservative 4-chars-per-token estimate. */
export const CONTEXT_HEADER_MAX_CHARS = 1200;
/** Server-side ceiling for an untrusted `viewContext` request field. */
export const VIEW_CONTEXT_MAX_CHARS = 1500;
/** The "- " prefix on a non-chat line consumes two of the 60-char line cap. */
const TITLE_MAX_CHARS = 58;

function titleOf(raw: string): string {
	const clean = raw.replace(/[\u0000-\u001F\u007F]/g, " ").trim();
	return clean.length > TITLE_MAX_CHARS ? `${clean.slice(0, TITLE_MAX_CHARS - 1)}…` : clean;
}

function lineOf(entry: VisibleContextEntry): string | undefined {
	if (!entry || typeof entry !== "object") return undefined;
	const title = typeof entry.title === "string" ? titleOf(entry.title) : "";
	if (!title) return undefined;
	const page = typeof entry.page === "number" && Number.isFinite(entry.page)
		? Math.max(1, Math.floor(entry.page))
		: undefined;
	if (entry.kind === "chat") return `- Chat: ${title}`;
	if (entry.kind === "slides") return `- ${title} (slides)${page === undefined ? "" : ` p. ${page}`}`;
	return `- ${title}${page === undefined ? "" : ` p. ${page}`}`;
}

/**
 * One line per visible tile, deduped, capped at 12 lines and 1200 chars.
 * Nothing is mutated; a fresh string is returned every call. Entries past the
 * budget are dropped (not partially emitted).
 */
export function buildContextHeader(entries: readonly VisibleContextEntry[]): string {
	if (!Array.isArray(entries) || entries.length === 0) return "";
	const lines: string[] = [];
	const seen = new Set<string>();
	let used = 0;
	for (const entry of entries) {
		if (lines.length >= CONTEXT_HEADER_MAX_LINES) break;
		const line = lineOf(entry);
		if (!line) continue;
		const fileId = typeof entry.fileId === "string" && entry.fileId ? entry.fileId : "";
		const page = typeof entry.page === "number" && Number.isFinite(entry.page)
			? Math.max(1, Math.floor(entry.page))
			: undefined;
		const key = fileId ? `file:${fileId}:${page ?? ""}` : `tile:${entry.kind}:${line}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const added = lines.length === 0 ? line.length : line.length + 1;
		if (used + added > CONTEXT_HEADER_MAX_CHARS) break;
		lines.push(line);
		used += added;
	}
	return lines.join("\n");
}

/**
 * Accept strings only, fold control characters/newlines to spaces, cap the
 * length and return undefined for blank input. Pure: the raw value is never
 * mutated (strings cannot be mutated, but neither is its source touched).
 */
export function sanitizeViewContext(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const folded = raw.replace(/[\u0000-\u001F\u007F]/g, " ");
	const clean = folded.replace(/\s+/g, " ").trim();
	if (!clean) return undefined;
	return clean.slice(0, VIEW_CONTEXT_MAX_CHARS);
}
