/**
 * 01-T146 — pure Workspace subject-scope inference.
 *
 * A Workspace chat never asks the learner to pick a subject. Every text turn
 * re-derives its subject from the open (non-chat) tiles and the question,
 * keeps the current one unless a CLEAR signal points elsewhere, and exposes
 * that decision to the caller which owns persistence. No IO, no clock, no
 * library reads: the server seam supplies the evidence below.
 *
 * Precedence (exact): an explicit query name/alias wins; then an open-tile
 * majority (ties by first-seen, current winning among ties); then a lexical
 * hit past its margin; otherwise the current (sticky) subject, or the sole
 * subject as a last-resort fallback.
 */

/** Everything the inference needs for one text turn. */
export interface ScopeEvidence {
	/** Ordered, unique subject ids of the OPEN NON-CHAT tiles (first-seen order). */
	openSubjectIds: readonly string[];
	/** The learner's message for this turn. */
	query: string;
	/** The chat's current placement subject, if any (stale ids are ignored). */
	currentSubjectId?: string;
	/** The whole library's subjects as id/name pairs. */
	subjects: readonly { id: string; name: string }[];
	/** `rankSections(readLibraryIndex(), query, 8)` folded to subject/score. */
	ranked?: readonly { subjectId: string; score: number }[];
}

export type WorkspaceSubjectReason = "sticky" | "open-tiles" | "query-name" | "query-lexical" | "fallback" | "none";

export interface WorkspaceSubjectDecision {
	subjectId?: string;
	reason: WorkspaceSubjectReason;
}

/** Server-side ceiling and hygiene for the untrusted `viewSubjects` field. */
export const MAX_VIEW_SUBJECTS = 24;

export function sanitizeViewSubjects(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const value of raw) {
		if (typeof value !== "string") continue;
		const id = value.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
		if (out.length >= MAX_VIEW_SUBJECTS) break;
	}
	return out;
}

/** Lowercased name plus its alphanumeric tokens of length >= 2 ("os & networks" → "os", "networks"). */
function aliasesOf(name: string): string[] {
	const lower = String(name ?? "").toLowerCase().trim();
	const out = new Set<string>();
	if (lower) out.add(lower);
	for (const token of lower.match(/[a-z0-9]+/g) ?? []) {
		if (token.length >= 2) out.add(token);
	}
	return [...out];
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-alias match: non-alphanumeric (or edge) on both sides, so "os" never matches "cost". */
function mentionsAlias(query: string, alias: string): boolean {
	if (!alias) return false;
	return new RegExp(`(^|[^a-z0-9])${escapeRegex(alias)}([^a-z0-9]|$)`).test(query);
}

/**
 * The pure decision. The first matching rule wins; only a DIFFERENT subject
 * found by rules 2–4 overrides a valid current one.
 */
export function inferWorkspaceSubject(ev: ScopeEvidence): WorkspaceSubjectDecision {
	const subjects = Array.isArray(ev.subjects) ? ev.subjects : [];
	const byId = new Map(subjects.map((subject) => [subject.id, subject]));
	const current = typeof ev.currentSubjectId === "string" && byId.has(ev.currentSubjectId) ? ev.currentSubjectId : undefined;
	const query = String(ev.query ?? "").toLowerCase();
	const open = Array.isArray(ev.openSubjectIds) ? ev.openSubjectIds : [];

	// 2. An explicit name or alias beats everything, including an open-tile majority.
	for (const subject of subjects) {
		if (aliasesOf(subject.name).some((alias) => mentionsAlias(query, alias))) {
			return { subjectId: subject.id, reason: "query-name" };
		}
	}

	// 3. Open tiles: strict majority, or a tie won by first-seen with current winning.
	const counts = new Map<string, number>();
	const order: string[] = [];
	for (const id of open) {
		if (typeof id !== "string" || !id) continue;
		if (!counts.has(id)) order.push(id);
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	let tileHit: string | undefined;
	if (order.length > 0) {
		const max = Math.max(...order.map((id) => counts.get(id) ?? 0));
		const leaders = order.filter((id) => (counts.get(id) ?? 0) === max);
		tileHit = leaders.length === 1 ? leaders[0] : (current && leaders.includes(current) ? current : leaders[0]);
	}
	if (tileHit && tileHit !== current) return { subjectId: tileHit, reason: "open-tiles" };

	// 4. Lexical: the top hit must beat both a fixed floor and 1.5x the current subject's best.
	const ranked = Array.isArray(ev.ranked) ? ev.ranked : [];
	if (ranked.length > 0) {
		const top = ranked[0]!;
		let currentBest = 0;
		if (current) {
			for (const hit of ranked) if (hit.subjectId === current) currentBest = Math.max(currentBest, hit.score);
		}
		const threshold = Math.max(3, 1.5 * currentBest);
		if (top.subjectId !== current && Number.isFinite(top.score) && top.score >= threshold) {
			return { subjectId: top.subjectId, reason: "query-lexical" };
		}
	}

	// 1. A valid current subject survives steps 2–4 unchanged.
	if (current) return { subjectId: current, reason: "sticky" };

	// 5. No current and no signal: the sole subject is a safe fallback, else unplaced.
	const hasSignal = order.length > 0 || ranked.length > 0;
	if (!hasSignal && subjects.length === 1) return { subjectId: subjects[0]!.id, reason: "fallback" };
	return { subjectId: undefined, reason: "none" };
}

/** A switch is an actual placement change; "no evidence" never clears a placement. */
export function shouldSwitchSubject(from: string | undefined, decision: WorkspaceSubjectDecision): boolean {
	return !!decision.subjectId && decision.subjectId !== from;
}
