/**
 * T18 — chat topic/file tags: the worker-facing composition root.
 *
 * Files are FREE and record-derived (learner backticked paths + the three
 * read-style tool calls); topics come from the T19 free-helper `tagChat()`
 * worker, at most once per chat per rolling 24h — the stamp lives on the chat
 * (`tags.topicsAt`), so a restart never resets the window. A failed or skipped
 * worker call keeps the old topics AND the old stamp.
 *
 * The collectors/filter/chip helpers live in ../core/chat-tags.ts (browser-safe
 * and re-exported below for the server/tests), so the client sidebar never
 * crosses the server boundary. Only `tagAfterTurn` touches the composition
 * root, and it does so lazily.
 */
import type { PiEngine } from "../agent/models.ts";
import type { tagChat as TagChatWorker } from "../agent/subagents/study-workers.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { collectFileTags, messageText, topicsDue } from "../core/chat-tags.ts";
import { placementScopeLabel, type Library } from "../core/study/model.ts";

export { collectFileTags, topicsDue, applyTagFilter, tagChipValues } from "../core/chat-tags.ts";

const OPENING_CHARS = 1200;
const REPLY_CHARS = 1500;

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
