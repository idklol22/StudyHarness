/**
 * The subject page's two small view computations (T78). Pure and browser-safe:
 * the client shell feeds them the subject's files, the progress rows from
 * GET /api/study/progress and the chat-list payload, and renders the result.
 */
import type { Library, Material } from "./model.ts";
import { clamp, materialTitle, timeAgo, type MaterialProgress } from "./overview.ts";

export interface ProgressTotals { pages: number; readPages: number; readPct: number }

/**
 * Whole-subject reading numbers. Only library materials with a progress row
 * count, once per material id; a shared file stored for several scopes has a
 * separate id for each reference and each is counted on its own.
 */
export function progressTotals(files: readonly Material[], progress: readonly MaterialProgress[]): ProgressTotals {
	const byId = new Map<string, MaterialProgress>();
	for (const p of progress) if (!byId.has(p.id)) byId.set(p.id, p);
	const seen = new Set<string>();
	let pages = 0;
	let readPages = 0;
	for (const m of files) {
		if (seen.has(m.id)) continue;
		const row = byId.get(m.id);
		if (!row) continue;
		seen.add(m.id);
		const count = Math.max(1, m.pageCount);
		pages += count;
		readPages += clamp(row.readPages, count);
	}
	return { pages, readPages, readPct: pages ? Math.round((readPages / pages) * 100) : 0 };
}

/** The narrow chat shape the subject page needs (ChatListItem is assignable to it). */
export interface PickUpChat {
	id: string;
	title: string;
	updatedAt: string;
	placement?: { subjectId: string; topicId?: string; topicIds?: string[] };
}

export interface PickUpRow { title: string; sub: string; cta: string; href: string }
export interface PickUps { file?: PickUpRow; chat?: PickUpRow }

/** Last resort when a caller omits `subjectId`: the subject behind the progress rows, else the chats, else the first. */
function inferSubjectId(library: Library, chats: readonly PickUpChat[], progress: readonly MaterialProgress[]): string {
	const materials = new Map(library.materials.map((m) => [m.id, m]));
	for (const p of progress) {
		const id = materials.get(p.id)?.scope.subjectId;
		if (id) return id;
	}
	return chats.find((c) => c.placement?.subjectId)?.placement?.subjectId ?? library.subjects[0]?.id ?? "";
}

/**
 * The two "pick up where you left off" suggestions. A file qualifies only if
 * it was actually touched and is not finished; the newest touch wins, with the
 * material id breaking ties. A chat qualifies by placement on this subject
 * (subject-wide or one of its topics), newest update first, id breaking ties.
 * Neither is invented when the data is missing or a fetch failed.
 */
export function pickUps(
	library: Library,
	chats: readonly PickUpChat[],
	progress: readonly MaterialProgress[],
	now: Date | number,
	subjectId = inferSubjectId(library, chats, progress),
): PickUps {
	const materials = new Map(library.materials.map((m) => [m.id, m]));
	let latest: { row: MaterialProgress; material: Material } | undefined;
	for (const row of progress) {
		const at = row.lastReadAt ?? 0;
		if (!(at > 0) || row.readPages >= row.pageCount) continue;
		const material = materials.get(row.id);
		if (!material || (subjectId && material.scope.subjectId !== subjectId)) continue;
		if (!latest || at > (latest.row.lastReadAt ?? 0)
			|| (at === (latest.row.lastReadAt ?? 0) && row.id.localeCompare(latest.row.id) < 0)) {
			latest = { row, material };
		}
	}

	let newest: PickUpChat | undefined;
	for (const chat of chats) {
		if (chat.placement?.subjectId !== subjectId) continue;
		if (!newest || chat.updatedAt.localeCompare(newest.updatedAt) > 0
			|| (chat.updatedAt === newest.updatedAt && chat.id.localeCompare(newest.id) < 0)) {
			newest = chat;
		}
	}

	if (!latest && !newest) return {};
	const out: PickUps = {};
	if (latest) {
		const page = clamp(latest.row.lastReadPage ?? 0, Math.max(1, latest.row.pageCount));
		out.file = {
			title: materialTitle(latest.material),
			sub: `Stopped on page ${page} of ${latest.row.pageCount}`,
			cta: "Continue",
			href: `/subjects/${subjectId}/read/${latest.material.id}?page=${page}`,
		};
	}
	if (newest) {
		out.chat = {
			title: newest.title,
			sub: `Chat · ${timeAgo(newest.updatedAt, now)}`,
			cta: "Open",
			href: `/chat/${newest.id}`,
		};
	}
	return out;
}
