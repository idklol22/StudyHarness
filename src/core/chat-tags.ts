/**
 * T18 — pure, browser-safe chat-tag helpers.
 *
 * Shared by the tag worker (src/server/chat-tags.ts) and the sidebar chip bar
 * (components/sidebar.tsx). This module must stay free of fs/store/agent
 * imports: components may only reach the pure core barrel, so pulling server
 * state in here would drag the storage composition root into the client chunk.
 */
import type { ChatListItem, ChatRecord } from "./contracts.ts";
import { parseFilePaths } from "./file-paths.ts";
import type { ChatPlacement, Library } from "./study/model.ts";

const DAY_MS = 86_400_000;
const FILE_CAP = 20;
const TAG_TOPIC_CAP = 5;
const TAG_TRANSCRIPT_CAP = 6000;
const OMITTED_PREFIX = "[earlier messages omitted]\n";
/** Small words that never carry a topic's meaning when matching by tokens. */
const TAG_STOPWORDS = new Set([
	"the", "and", "for", "with", "into", "from", "how", "what", "why",
	"when", "where", "this", "that", "about",
]);

/** Only the record fields the pure T54 tag helpers need. */
type TagRecord = Pick<ChatRecord, "messages" | "tags">;

/** Basename for a tag: normalise Windows separators, then keep the last
 * non-empty segment with its extension. No filesystem access. */
function tagBasename(raw: string): string {
	const parts = raw.replace(/\\/g, "/").split("/");
	for (let i = parts.length - 1; i >= 0; i--) {
		if (parts[i]) return parts[i]!;
	}
	return "";
}

/** Native user/assistant text only — tool results, errors and marker details
 * never contribute a tag. Exported for the worker's opening/reply extractor. */
export function messageText(message: unknown): string {
	const content = (message as { content?: unknown } | undefined)?.content;
	const text = typeof content === "string"
		? content
		: Array.isArray(content)
			? content.map((c) => (c && (c as { type?: string }).type === "text" ? String((c as { text?: unknown }).text ?? "") : "")).join(" ")
			: "";
	return text.replace(/\s+/g, " ").trim();
}

/** Every file a chat touched, as deduped/capped basenames:
 *  - rooted paths backticked in learner messages (`parseFilePaths`),
 *  - `path` on `read` / `show_image` tool calls,
 *  - `material` on `study_material`: a library id resolves to its fileName,
 *    anything else is used as a (path-ish) raw string.
 * Case-insensitive dedupe, locale-insensitive A→Z, capped at 20. */
export function collectFileTags(record: Pick<ChatRecord, "messages">, library: Library): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const add = (value: unknown): void => {
		if (typeof value !== "string" || !value) return;
		const name = tagBasename(value);
		if (!name) return;
		const key = name.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		found.push(name);
	};

	for (const message of record.messages ?? []) {
		const role = (message as { role?: string }).role;
		if (role === "user") {
			for (const part of parseFilePaths(messageText(message))) {
				if (part.kind === "path") add(part.path);
			}
			continue;
		}
		if (role !== "assistant") continue; // toolResult errors + details-only payloads ignored
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const block of content) {
			if (!block || typeof block !== "object") continue;
			const call = block as { type?: unknown; name?: unknown; arguments?: unknown };
			if (call.type !== "toolCall") continue;
			const args = call.arguments && typeof call.arguments === "object" ? call.arguments as Record<string, unknown> : {};
			if (call.name === "read" || call.name === "show_image") {
				add(args.path);
			} else if (call.name === "study_material") {
				const raw = args.material;
				const match = typeof raw === "string" ? library.materials.find((m) => m.id === raw) : undefined;
				add(match ? match.fileName : raw);
			}
		}
	}

	found.sort((a, b) => {
		const al = a.toLowerCase();
		const bl = b.toLowerCase();
		if (al < bl) return -1;
		if (al > bl) return 1;
		return a < b ? -1 : a > b ? 1 : 0;
	});
	return found.slice(0, FILE_CAP);
}

/** Due when absent/unparseable or a full rolling day has elapsed. */
export function topicsDue(topicsAt: string | undefined, nowMs: number): boolean {
	if (typeof topicsAt !== "string" || !topicsAt) return true;
	const at = Date.parse(topicsAt);
	if (!Number.isFinite(at)) return true;
	return nowMs - at >= DAY_MS;
}

// ── T54 — incremental, watermark-driven topic tagging ────────────────────────

/** Total native user-message count (the six-turn cadence's unit). */
export function countUserTurns(messages: readonly unknown[]): number {
	let total = 0;
	for (const message of messages ?? []) {
		if ((message as { role?: string } | undefined)?.role === "user") total++;
	}
	return total;
}

export interface NewTagTranscript {
	/** Native-only, labelled segment; oldest lines dropped first when capped. */
	text: string;
	/** Newest native user/assistant id included, for the next pass's watermark. */
	lastMessageId: string | undefined;
	/** Total user-message count of the whole record at this point. */
	userTurns: number;
	/** False for a tool-only turn with no new native text. */
	hasNew: boolean;
}

/** The messages AFTER `tags.lastTaggedMessageId` as a `Learner:`/`Tutor:`
 *  transcript. Native user/assistant text only (via `messageText`); capped
 *  at 6000 chars by keeping the NEWEST complete lines and prefixing the
 *  omission marker when older lines were dropped. A stale watermark reads as
 *  absent, so the whole history becomes the segment. */
export function newTagTranscript(record: TagRecord): NewTagTranscript {
	const messages = record.messages ?? [];
	const watermark = record.tags?.lastTaggedMessageId;
	let from = 0;
	if (typeof watermark === "string" && watermark) {
		const at = messages.findIndex((message) => (message as { id?: string }).id === watermark);
		if (at !== -1) from = at + 1;
	}
	const lines: string[] = [];
	let lastMessageId: string | undefined;
	for (let i = from; i < messages.length; i++) {
		const message = messages[i]!;
		const role = (message as { role?: string }).role;
		if (role !== "user" && role !== "assistant") continue;
		const text = messageText(message);
		if (!text) continue;
		lines.push(`${role === "user" ? "Learner" : "Tutor"}: ${text}`);
		lastMessageId = (message as { id?: string }).id;
	}
	// Keep the newest line even when it alone exceeds the cap — lines are
	// never split — then add older complete lines while the budget allows.
	const kept: string[] = [];
	let chars = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i]!;
		const cost = line.length + (kept.length ? 1 : 0);
		if (kept.length > 0 && chars + cost > TAG_TRANSCRIPT_CAP) break;
		kept.unshift(line);
		chars += cost;
	}
	return {
		text: (kept.length < lines.length ? OMITTED_PREFIX : "") + kept.join("\n"),
		lastMessageId,
		userTurns: countUserTurns(messages),
		hasNew: lines.length > 0,
	};
}

/** The newest compaction marker's position and ISO timestamp, if any. */
function newestCompactionMarker(messages: readonly unknown[]): { index: number; at: number } | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const marker = messages[i] as { customType?: string; details?: { at?: unknown } } | undefined;
		if (marker?.customType !== "compaction") continue;
		const raw = marker.details?.at;
		return { index: i, at: typeof raw === "string" ? Date.parse(raw) : NaN };
	}
	return null;
}

/** New-style records (a numeric `taggedUserTurns`) are driven ONLY by the
 *  six-turn delta and a compaction landing after the watermark; the rolling
 *  day no longer applies. A missing stamp still forces a first pass. Legacy
 *  records without the watermark keep `topicsDue` plus a marker-timestamp
 *  check. Stale/unparseable stamps behave as absent. */
export function topicTagDue(record: TagRecord, nowMs: number): boolean {
	const tags = record.tags;
	const topicsAt = tags?.topicsAt;
	if (typeof topicsAt !== "string" || !topicsAt || !Number.isFinite(Date.parse(topicsAt))) return true;
	const messages = record.messages ?? [];
	const taggedUserTurns = tags?.taggedUserTurns;
	if (typeof taggedUserTurns === "number") {
		if (countUserTurns(messages) - taggedUserTurns >= 6) return true;
		const marker = newestCompactionMarker(messages);
		const watermark = tags?.lastTaggedMessageId;
		if (!marker || typeof watermark !== "string" || !watermark) return false;
		const watermarkIndex = messages.findIndex((message) => (message as { id?: string }).id === watermark);
		return watermarkIndex !== -1 && marker.index > watermarkIndex;
	}
	const marker = newestCompactionMarker(messages);
	return topicsDue(topicsAt, nowMs) || (marker !== null && Number.isFinite(marker.at) && marker.at >= Date.parse(topicsAt));
}

/** lowercase → NFKD → strip non-alphanumerics → collapsed spaces. */
function normaliseTagText(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Whole-phrase containment on token boundaries (the normalised text has
 *  only alphanumerics and single spaces). */
function containsPhrase(haystack: string, needle: string): boolean {
	if (!needle) return false;
	let from = 0;
	for (;;) {
		const at = haystack.indexOf(needle, from);
		if (at < 0) return false;
		const before = at === 0 ? " " : haystack[at - 1]!;
		const end = at + needle.length;
		const after = end >= haystack.length ? " " : haystack[end]!;
		if (/\s/.test(before) && /\s/.test(after)) return true;
		from = at + 1;
	}
}

/** Ids of Study topics that already fit the segment, in LIBRARY order.
 *  Restricted to the placed subject; deduped by id, capped at 5. A topic
 *  matches when its normalised full name appears in the text, or — for a
 *  multi-word name — when every significant token appears (single-word names
 *  use a word-boundary match via `containsPhrase`). */
export function localStudyTopicMatches(library: Library, text: string, placement?: Pick<ChatPlacement, "subjectId">): string[] {
	const normalised = normaliseTagText(text);
	if (!normalised) return [];
	const words = new Set(normalised.split(" ").filter(Boolean));
	const topics = placement ? library.topics.filter((topic) => topic.subjectId === placement.subjectId) : library.topics;
	const found: string[] = [];
	const seen = new Set<string>();
	for (const topic of topics) {
		if (found.length >= TAG_TOPIC_CAP) break;
		const name = normaliseTagText(topic.name);
		if (!name) continue;
		let hit = containsPhrase(normalised, name);
		if (!hit && name.includes(" ")) {
			const significant = name.split(" ").filter((token) => token && !TAG_STOPWORDS.has(token));
			if (significant.length > 0 && significant.every((token) => words.has(token))) hit = true;
		}
		if (!hit || seen.has(topic.id)) continue;
		seen.add(topic.id);
		found.push(topic.id);
	}
	return found;
}

/** Case-insensitive exact match. OR within a kind, AND between kinds; an
 * empty kind matches everything (a chat without tags still passes). */
export function applyTagFilter(chats: readonly ChatListItem[], filter: { topics: string[]; files: string[] }): ChatListItem[] {
	const wantedTopics = (filter.topics ?? []).map((t) => String(t).toLowerCase());
	const wantedFiles = (filter.files ?? []).map((f) => String(f).toLowerCase());
	return chats.filter((chat) => {
		const topics = (chat.tags?.topics ?? []).map((t) => String(t).toLowerCase());
		const files = (chat.tags?.files ?? []).map((f) => String(f).toLowerCase());
		const topicOk = wantedTopics.length === 0 || wantedTopics.some((t) => topics.includes(t));
		const fileOk = wantedFiles.length === 0 || wantedFiles.some((f) => files.includes(f));
		return topicOk && fileOk;
	});
}

/** Tag counts for the chips: case-insensitive keys, first-seen display text,
 * sorted by count desc then A→Z (locale-insensitive). */
export function tagChipValues(values: ReadonlyArray<string>): Array<{ value: string; count: number }> {
	const counts = new Map<string, { value: string; count: number }>();
	for (const raw of values) {
		if (typeof raw !== "string" || !raw.trim()) continue;
		const value = raw.trim();
		const key = value.toLowerCase();
		const entry = counts.get(key);
		if (entry) entry.count++;
		else counts.set(key, { value, count: 1 });
	}
	return [...counts.values()].sort((a, b) => {
		if (b.count !== a.count) return b.count - a.count;
		const al = a.value.toLowerCase();
		const bl = b.value.toLowerCase();
		return al < bl ? -1 : al > bl ? 1 : a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
	});
}
