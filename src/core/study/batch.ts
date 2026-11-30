/**
 * T185 batch uploads. One shared form (role, source label, year, kind, note) applies to every file
 * of a pick/drop. The note reaches the chat once per batch, and the files' topic proposals merge
 * into ONE deduplicated suggestion (also against existing topics). Reference material does create
 * topics; a topic proposed only by reference files is flagged `referenceOnly`.
 */
import type { Library, SuggestedTopic } from "./model.ts";
import { readMaterialTags, tagsOf, type MaterialTags } from "./material-role.ts";
import { focusAllows, type StudyFocus } from "./chat-filter.ts";

/** Read the shared batch form; bad fields throw a readable Error so the sheet can show it. */
export const readBatchForm = (raw: unknown): MaterialTags => readMaterialTags(raw ?? {});

/** One context line per batch ("2025 lecture PDFs; unit 4 was dropped"), honouring the focus. */
export function batchContextLines(lib: Library, focus?: StudyFocus): string[] {
	const batches = new Map<string, Library["materials"]>();
	for (const m of lib.materials) if (m.batchId && focusAllows(focus, tagsOf(m))) batches.set(m.batchId, [...(batches.get(m.batchId) ?? []), m]);
	return [...batches.values()].flatMap((files) => {
		const note = files.find((f) => f.note)?.note;
		if (!note) return [];
		const t = tagsOf(files[0]!);
		const where = t.role === "reference" ? `reference${t.sourceLabel ? ` (${t.sourceLabel})` : ""}` : "core";
		return [`Files ${files.length === 1 ? files[0]!.fileName : `${files[0]!.fileName} to ${files.at(-1)!.fileName}`} [${where}]: ${note}`];
	});
}

/** The once-per-batch instruction block for a chat; undefined when no batch has a note. */
export function batchNotesInstruction(lib: Library, focus?: StudyFocus): string | undefined {
	const lines = batchContextLines(lib, focus);
	return lines.length ? `Upload context (one line per batch):\n${lines.join("\n")}` : undefined;
}

export interface FileProposals { materialId: string; role: MaterialTags["role"]; topics: readonly SuggestedTopic[] }
export interface MergedSuggestion { batchId: string; materialIds: string[]; topics: SuggestedTopic[] }

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Merge per-file proposals into one set: same topic (by existing id or normalised name) folds together, page ranges widen, ideas dedupe by name. */
export function mergeBatchSuggestions(files: readonly FileProposals[], batchId: string, existing: readonly { id: string; name: string }[] = []): MergedSuggestion {
	const byName = new Map(existing.map((t) => [norm(t.name), t.id]));
	const groups = new Map<string, { topic: SuggestedTopic; core: boolean; ideas: Map<string, SuggestedTopic["ideas"][number]> }>();
	for (const file of files) for (const raw of file.topics) {
		const topicId = raw.topicId ?? byName.get(norm(raw.name));
		const key = topicId ? `id:${topicId}` : `n:${norm(raw.name)}`;
		let g = groups.get(key);
		if (!g) groups.set(key, g = { topic: { ...raw, ...(topicId ? { topicId } : {}), pages: { ...raw.pages }, ideas: [] }, core: false, ideas: new Map() });
		g.core ||= file.role === "core";
		g.topic.pages = { from: Math.min(g.topic.pages.from, raw.pages.from), to: Math.max(g.topic.pages.to, raw.pages.to) };
		if (!g.topic.summary) g.topic.summary = raw.summary;
		for (const idea of raw.ideas ?? []) if (norm(idea.name) && !g.ideas.has(norm(idea.name))) g.ideas.set(norm(idea.name), { ...idea });
	}
	const topics = [...groups.values()].map(({ topic, core, ideas }) => {
		const { referenceOnly: _r, ...rest } = topic;
		return { ...rest, ideas: [...ideas.values()].slice(0, 8), ...(core ? {} : { referenceOnly: true }) };
	});
	return { batchId, materialIds: [...new Set(files.map((f) => f.materialId))], topics };
}
