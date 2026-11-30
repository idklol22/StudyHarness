/**
 * T185 study focus: which of the learner's material a chat may use. Per chat, persisted as a tiny
 * `{ mode, year? }`; set from the header chip or by natural language ("I have less time, just teach
 * me my syllabus"). Pure: rules only, no model. A focus is a retrieval preference, never a delete.
 *   syllabus: core material only;  everything: all material;
 *   include-reference (default): core first, reference after it, cited with its label.
 */
import type { Library } from "./model.ts";
import { citationSuffix, isCore, tagsOf, type MaterialTags } from "./material-role.ts";

export type FocusMode = "syllabus" | "everything" | "include-reference";
export interface StudyFocus { mode: FocusMode; /** "only 2025 lectures": keep material of that year only. */ year?: number }

export const DEFAULT_FOCUS: StudyFocus = { mode: "include-reference" };
export const FOCUS_MODES: readonly FocusMode[] = ["syllabus", "include-reference", "everything"];

const LABELS: Record<FocusMode, string> = { syllabus: "Syllabus only", "include-reference": "Include reference when useful", everything: "Everything" };
export const focusLabel = (f: StudyFocus | undefined): string => LABELS[(f ?? DEFAULT_FOCUS).mode] + (f?.year ? ` · ${f.year}` : "");

/** Defensive read of a persisted focus: bad shapes read as the default. */
export function readFocus(raw: unknown): StudyFocus {
	if (!raw || typeof raw !== "object") return DEFAULT_FOCUS;
	const r = raw as Record<string, unknown>;
	const mode = FOCUS_MODES.includes(r.mode as FocusMode) ? (r.mode as FocusMode) : "include-reference";
	const year = typeof r.year === "number" && Number.isInteger(r.year) && r.year >= 1900 && r.year <= 2100 ? r.year : undefined;
	return { mode, ...(year ? { year } : {}) };
}

/** The chip's toggle: Include reference -> Syllabus only -> Everything -> Include reference. */
export const nextFocus = (f: StudyFocus | undefined): StudyFocus =>
	({ mode: (f ?? DEFAULT_FOCUS).mode === "include-reference" ? "syllabus" : f?.mode === "syllabus" ? "everything" : "include-reference" });

/** The one-line confirmation shown after a natural-language change. */
export function focusConfirmation(f: StudyFocus): string {
	if (f.mode === "syllabus") return f.year ? `Focusing on your syllabus: core ${f.year} material only` : "Focusing on your syllabus: core material only";
	if (f.mode === "everything") return "Using everything you have uploaded, including reference material";
	return "Using your syllabus first, with reference material when it helps";
}

const SYLLABUS = [
	/\bless time\b/, /\b(?:short|low) on time\b/, /\bonly (?:what'?s|what is|the stuff that'?s) (?:relevant|on|in)\b/, /\bonly (?:the )?relevant\b/,
	/\b(?:only|just)\b[^.]{0,20}\b(?:my |the )?(?:syllabus|core|main (?:slides|lectures|material)|current (?:lectures|slides|material))\b/,
	/\bjust (?:the )?main (?:slides|lectures|material)\b/, /\bsyllabus only\b/,
	/\b(?:don'?t|do not|never|stop)\b[^.]{0,30}\b(?:use|using|include|cite|reference|mention)\b[^.]{0,40}\b(?:past[- ]?year|previous year|last year|old|reference|other universit)/,
	/\b(?:ignore|skip|exclude|without)\b[^.]{0,40}\b(?:past[- ]?year|previous year|last year|other universit\w*|reference|past papers?)/,
];
const EVERYTHING = [/\b(?:use|include|show)\s+(?:absolutely\s+)?(?:everything|all (?:of )?(?:my|the) (?:material|files|uploads))\b/, /\beverything i(?:'ve| have) uploaded\b/];
const INCLUDE = [/\binclude\b[^.]{0,30}\b(?:past[- ]?(?:year )?papers?|past[- ]?year|reference|previous year)/, /\b(?:use|add)\b[^.]{0,20}\bpast[- ]?(?:year )?papers?\b[^.]{0,20}\bfor (?:practice|revision)\b/];

/** Parse an instruction about which material to use; null when the message says nothing of the kind. */
export function parseFocus(message: string): StudyFocus | null {
	const t = String(message ?? "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
	if (!t) return null;
	const year = t.match(/\bonly\s+(?:the\s+)?((?:19|20)\d{2})\b/);
	if (year) return { mode: "syllabus", year: Number(year[1]) };
	if (INCLUDE.some((r) => r.test(t))) return { mode: "include-reference" };
	if (EVERYTHING.some((r) => r.test(t))) return { mode: "everything" };
	if (SYLLABUS.some((r) => r.test(t))) return { mode: "syllabus" };
	return null;
}

/** May a file with these tags be used under this focus? */
export function focusAllows(focus: StudyFocus | undefined, tags: Pick<MaterialTags, "role" | "year">): boolean {
	const f = focus ?? DEFAULT_FOCUS;
	if (f.year !== undefined && tags.year !== f.year) return false;
	return f.mode === "syllabus" ? tags.role === "core" : true;
}

export interface FocusedHit { fileId: string; [key: string]: unknown }

/**
 * Filter and rank retrieval hits for a focus. Keeps the input order within a role; the default
 * mode lists core before reference. `cite` is the label to show on a reference hit ("(Past year 2024)").
 */
export function applyFocus<T extends FocusedHit>(lib: Library, hits: readonly T[], focus: StudyFocus | undefined): Array<T & { cite: string }> {
	const byId = new Map(lib.materials.map((m) => [m.id, m]));
	const kept = hits.flatMap((h) => {
		const m = byId.get(h.fileId);
		const tags = m ? tagsOf(m) : ({ role: "core" } as MaterialTags);
		return focusAllows(focus, tags) ? [{ ...h, cite: citationSuffix(tags), core: m ? isCore(m) : true }] : [];
	});
	const ordered = (focus ?? DEFAULT_FOCUS).mode === "include-reference" ? [...kept.filter((h) => h.core), ...kept.filter((h) => !h.core)] : kept;
	return ordered.map(({ core: _c, ...h }) => h as unknown as T & { cite: string });
}

/** One instruction line for the model; empty for the default focus. */
export function focusInstruction(focus: StudyFocus | undefined): string {
	const f = focus ?? DEFAULT_FOCUS;
	const y = f.year ? ` Use only ${f.year} material.` : "";
	if (f.mode === "syllabus") return `Study focus: SYLLABUS ONLY. Use core material only; do not cite or teach reference-only topics unless asked.${y}`;
	if (f.mode === "include-reference") return f.year ? `Study focus:${y}` : "";
	return `Study focus: everything. Core and reference material are both allowed; cite reference as (source label).${y}`;
}
