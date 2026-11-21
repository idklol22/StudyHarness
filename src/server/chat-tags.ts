/**
 * T18 — chat topic/file tags.
 *
 * Files are FREE and record-derived (learner backticked paths + the three
 * read-style tool calls); topics come from the T19 free-helper `tagChat()`
 * worker, at most once per chat per rolling 24h — the stamp lives on the chat
 * (`tags.topicsAt`), so a restart never resets the window. A failed or skipped
 * worker call keeps the old topics AND the old stamp.
 *
 * The three collectors/filters below are pure so the sidebar can import them
 * without pulling server state into the client bundle. Only `tagAfterTurn`
 * touches the composition root, and it does so lazily.
 */
import type { PiEngine } from "../agent/models.ts";
import type { tagChat as TagChatWorker } from "../agent/subagents/study-workers.ts";
import type { ChatListItem, ChatRecord, ChatTags } from "../core/contracts.ts";
import { parseFilePaths } from "../core/file-paths.ts";
import { placementScopeLabel, type Library } from "../core/study/model.ts";

const DAY_MS = 86_400_000;
const FILE_CAP = 20;
const OPENING_CHARS = 1200;
const REPLY_CHARS = 1500;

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
 * never contribute a tag. */
function messageText(message: unknown): string {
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

/** First Learner / first Tutor line, each already capped to the worker's
 * character budget. Mirrors chatLines without importing server state. */
function openingAndReply(record: Pick<ChatRecord, "messages">): { opening: string; reply: string } {
	let opening = "";
	let reply = "";
	for (const message of record.messages ?? []) {
		if (opening && reply) break;
		const role = (message as { role?: string }).role;
		if (role !== "user" && role !== "assistant") continue;
		const text = messageText(message);
		if (!text) continue;
		if (role === "user" && !opening) opening = text.slice(0, OPENING_CHARS);
		if (role === "assistant" && !reply) reply = text.slice(0, REPLY_CHARS);
	}
	return { opening, reply };
}

/** Defensive cleanup of a worker submit (the worker itself already caps at 5). */
function sanitizeTopics(raw: unknown): string[] {
	const list = Array.isArray(raw) ? raw : [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of list) {
		if (typeof item !== "string") continue;
		const topic = item.replace(/\s+/g, " ").trim();
		if (!topic) continue;
		const key = topic.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(topic);
	}
	return out;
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

export interface TagAfterTurnDeps {
	tagChat: typeof TagChatWorker;
	engineFor: () => PiEngine | undefined;
	now: () => number;
	library: () => Library;
}

// Single-flight per chat: two settles racing before the first stamp lands
// must not spend two topic calls (the "at most once per 24h" law).
const inflight = new Map<string, Promise<void>>();

/** Fire-and-forget from onFinish, next to titleAfterFirstTurn. Never throws;
 * a helper failure is logged only and always keeps the chat's prior topics. */
export function tagAfterTurn(chatId: string, deps: TagAfterTurnDeps): void {
	if (inflight.has(chatId)) return;
	const task = runTagAfterTurn(chatId, deps)
		.catch((error) => { console.error(`[chat-tags] ${chatId}:`, error); })
		.finally(() => { inflight.delete(chatId); });
	inflight.set(chatId, task);
}

async function runTagAfterTurn(chatId: string, deps: TagAfterTurnDeps): Promise<void> {
	const { stores } = await import("./stores.ts");
	const record = stores.chatStore.getChat(chatId);
	if (!record) return;
	const library = deps.library();
	const files = collectFileTags(record, library);
	let topics = record.tags?.topics ?? [];
	let topicsAt = record.tags?.topicsAt;

	if (topicsDue(topicsAt, deps.now())) {
		const engine = deps.engineFor();
		if (engine) {
			const { opening, reply } = openingAndReply(record);
			const place = record.placement ? placementScopeLabel(library, record.placement) : "no subject";
			const topicsForWorker = record.placement
				? library.topics.filter((t) => t.subjectId === record.placement!.subjectId).map((t) => t.name.toLowerCase())
				: [];
			try {
				const result = await deps.tagChat({
					title: record.title,
					opening,
					reply,
					files,
					topics: topicsForWorker,
					place,
				}, { engine, chatId });
				topics = sanitizeTopics(result?.topics);
				topicsAt = new Date(deps.now()).toISOString();
			} catch {
				// A failed worker call never consumes the 24h window: keep the
				// prior topics and, crucially, the prior topicsAt.
			}
		}
	}

	stores.chatStore.saveTags(chatId, { topics, files, ...(topicsAt ? { topicsAt } : {}) });
}
