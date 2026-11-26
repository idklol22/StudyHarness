/**
 * T80 — the pure seam between a picked idea on the subject map and the compact
 * source overlay: where it came from, which file card to highlight, and the
 * prompt/placement of a chat started about it. No React, no IO, no new chat
 * fields: the chat's placement stays subject (+ the idea's topic) only.
 */
import type { MapIdea, MapTopic } from "./map.ts";

export interface IdeaAction {
	from: string;
	materialId?: string;
	pages?: string;
	firstPage?: number;
	openLabel: string;
	prompt: string;
	topicIds: string[];
}

/** The first usable integer in a page range (`5-11`, `9, 12`, `pp. 5–11`). */
export function firstPage(pages?: string): number | undefined {
	if (typeof pages !== "string") return undefined;
	for (const found of pages.matchAll(/\d+/g)) {
		const n = Number(found[0]);
		if (Number.isSafeInteger(n) && n >= 1) return n;
	}
	return undefined;
}

/** The overlay's text/actions for a picked map idea, using its first linked file. */
export function ideaAction(picked: {
	idea: Pick<MapIdea, "name" | "files">;
	topic?: Pick<MapTopic, "id">;
}): IdeaAction {
	const file = picked.idea.files[0];
	const page = firstPage(file?.pages);
	const from = file
		? `From ${file.label}${file.pages ? `, pp. ${file.pages}` : ""}`
		: "From a chat";
	const openLabel = file ? `Open ${file.label}${page ? ` at p. ${page}` : ""}` : "";
	const prompt = `Tell me about “${picked.idea.name}”${file ? ` from ${file.label}${file.pages ? ` (pp. ${file.pages})` : ""}` : ""}.`;
	return {
		from,
		...(file ? { materialId: file.materialId } : {}),
		...(file?.pages ? { pages: file.pages } : {}),
		...(page !== undefined ? { firstPage: page } : {}),
		openLabel,
		prompt,
		topicIds: picked.topic ? [picked.topic.id] : [],
	};
}
