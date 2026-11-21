/**
 * T18 / T54 — chat topic/file tags: the worker-facing composition root.
 *
 * Files are FREE and record-derived (learner backticked paths + the three
 * read-style tool calls). Topics are an INCREMENTAL pass (T54): only the
 * messages after `tags.lastTaggedMessageId` are considered. Existing Study
 * topics are matched LOCALLY first (no model call); only when none fits does
 * the free-helper `tagChat()` worker invent at most one free-text topic. A
 * pass is due once per ~6 new user turns or when a compaction lands; a failed
 * or skipped pass keeps the old topics, ids and stamp. Every job state lives
 * on the chat, so a restart never resets the window.
 *
 * The collectors/filter/chip helpers and the pure due/segment/match helpers
 * live in ../core/chat-tags.ts (browser-safe and re-exported below for the
 * server/tests), so the client sidebar never crosses the server boundary.
 * Only `tagAfterTurn` touches the composition root, and it does so lazily.
 */
import type { PiEngine } from "../agent/models.ts";
import type { tagChat as TagChatWorker } from "../agent/subagents/study-workers.ts";
import { collectFileTags, localStudyTopicMatches, newTagTranscript, topicTagDue } from "../core/chat-tags.ts";
import { placementScopeLabel, type Library } from "../core/study/model.ts";

export {
	collectFileTags, topicsDue, applyTagFilter, tagChipValues,
	countUserTurns, newTagTranscript, topicTagDue, localStudyTopicMatches,
} from "../core/chat-tags.ts";

const TOPIC_CAP = 5;

/** Case-insensitive dedupe over prior + newly appended values, keeping the
 *  newest `TOPIC_CAP` (a newly appended item wins when over cap). Ids dedupe
 *  exactly. */
function mergeValues(prior: readonly string[], added: readonly string[], caseInsensitive: boolean): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of [...prior, ...added]) {
		if (typeof raw !== "string") continue;
		const value = raw.replace(/\s+/g, " ").trim();
		if (!value) continue;
		const key = caseInsensitive ? value.toLowerCase() : value;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out.slice(-TOPIC_CAP);
}

/** Resolve topic names back to Study-topic ids (case-insensitively), within
 *  the placed subject when there is one, else across the whole library. */
function topicIdsForNames(names: readonly string[], library: Library, subjectId?: string): string[] {
	const pool = subjectId ? library.topics.filter((topic) => topic.subjectId === subjectId) : library.topics;
	const ids: string[] = [];
	for (const name of names) {
		const key = name.toLowerCase();
		const hit = pool.find((topic) => topic.name.toLowerCase() === key);
		if (hit) ids.push(hit.id);
	}
	return ids;
}

export interface TagAfterTurnDeps {
	tagChat: typeof TagChatWorker;
	engineFor: () => PiEngine | undefined;
	now: () => number;
	library: () => Library;
}

// Single-flight per chat: two settles racing before the first stamp lands
// must not spend two topic calls (the "at most once per window" law).
const inflight = new Map<string, Promise<void>>();

/** Fire-and-forget from onFinish (and after a compaction), next to
 *  titleAfterFirstTurn. Never throws; a helper failure is logged only and
 *  always keeps the chat's prior topics/ids/stamp. */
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
	const segment = newTagTranscript(record);
	const prior = record.tags;
	const subjectId = record.placement?.subjectId;

	let topics = prior?.topics ?? [];
	let topicIds = prior?.topicIds ?? [];
	let topicsAt = prior?.topicsAt;
	let lastTaggedMessageId = prior?.lastTaggedMessageId;
	let taggedUserTurns = prior?.taggedUserTurns;

	if (topicTagDue(record, deps.now())) {
		// Match existing Study topics locally first — a local hit skips the
		// model entirely. Only when none fits do we fall back to a model call.
		const localIds = segment.hasNew ? localStudyTopicMatches(library, segment.text, record.placement) : [];
		let succeeded = false;
		if (localIds.length > 0) {
			const idSet = new Set(localIds);
			const names = library.topics.filter((topic) => idSet.has(topic.id)).map((topic) => topic.name.toLowerCase());
			topics = mergeValues(topics, names, true);
			topicIds = mergeValues(topicIds, topicIdsForNames(topics, library, subjectId), false);
			succeeded = true;
		} else {
			const engine = deps.engineFor();
			if (engine && segment.hasNew) {
				try {
					const place = record.placement ? placementScopeLabel(library, record.placement) : "no subject";
					const topicsForWorker = subjectId
						? library.topics.filter((topic) => topic.subjectId === subjectId).map((topic) => topic.name.toLowerCase())
						: [];
					const result = await deps.tagChat({
						title: record.title,
						place,
						files,
						topics: topicsForWorker,
						recent: segment.text,
					}, { engine, chatId });
					const names = (Array.isArray(result?.topics) ? result.topics : []).map((name) => String(name)).filter(Boolean);
					topics = mergeValues(topics, names, true);
					topicIds = mergeValues(topicIds, topicIdsForNames(topics, library, subjectId), false);
					succeeded = true;
				} catch {
					// A failed worker call never consumes the window: keep the
					// prior topics, ids and topicsAt. Free files still save.
				}
			}
		}
		// Only a SUCCESSFUL local or model pass stamps the pass metadata;
		// a skipped/failed pass (no engine, no new text, thrown worker) leaves
		// the watermark where it was so the window is not consumed.
		if (succeeded) {
			topicsAt = new Date(deps.now()).toISOString();
			if (segment.lastMessageId) lastTaggedMessageId = segment.lastMessageId;
			taggedUserTurns = segment.userTurns;
		}
	}

	stores.chatStore.saveTags(chatId, {
		topics,
		files,
		...(topicsAt ? { topicsAt } : {}),
		...(topicIds ? { topicIds } : {}),
		...(lastTaggedMessageId ? { lastTaggedMessageId } : {}),
		...(typeof taggedUserTurns === "number" ? { taggedUserTurns } : {}),
	});
}
