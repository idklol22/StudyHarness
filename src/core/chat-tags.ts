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
import type { Library } from "./study/model.ts";

const DAY_MS = 86_400_000;
const FILE_CAP = 20;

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
