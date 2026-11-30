/**
 * Click-to-focus decisions for the 3D knowledge graph (pure: no DOM, no three.js).
 *
 * A first click on a subject/topic frames its whole cluster; a second click of the
 * same, still-focused node opens it. Double-click always opens. Clearing the focus
 * (stage click / Escape) resets the sequence so the next click focuses again.
 */
import { FOCUS_MIN_FIT } from "../../components/graph-3d-layout.ts";

/** The kinds of node that take part in the focus → open sequence. */
export type FocusKind = "subject" | "topic" | "idea";

/**
 * Per-kind floor for the focus dolly distance, as a fraction of the whole-graph fit
 * distance. Kept here so T111's `focusDistance` can compose it with `FRAME_FILL`.
 * The values come from the layout's single source of truth (no second copy).
 */
export const FOCUS_MIN_RATIO: Record<FocusKind, number> = {
	subject: FOCUS_MIN_FIT.subject,
	topic: FOCUS_MIN_FIT.topic,
	idea: FOCUS_MIN_FIT.idea,
};

/**
 * T184 — pure highlight/dim decision for the 3D subjects map. When `query` is
 * empty nothing is highlighted (the renderer keeps its normal appearance);
 * otherwise only matched subjects stay bright and every other node is dimmed.
 * The caller passes the result ids from `searchSubjects` and feeds the bright
 * ids to the renderer's existing `setPicked` mechanism — no library change.
 */
export function searchHighlight(
	query: string,
	resultIds: readonly string[],
): { active: boolean; highlightIds: string[] } {
	if (!query.trim()) return { active: false, highlightIds: [] };
	return { active: true, highlightIds: [...new Set(resultIds.filter(Boolean))] };
}

/** `"open"` iff this is a double-click or the very same node is already focused. */
export function focusAction(previous: string | null, clicked: string, doubleClick: boolean): "focus" | "open" {
	return doubleClick || previous === clicked ? "open" : "focus";
}

/**
 * T122 — the subject-facing entry to the same decision, shared by the list rows,
 * the 3D hubs and their label hit areas: a first click frames the whole cluster,
 * a second click of the SAME, still-focused subject opens it, and a double-click
 * opens straight away. Any other subject is framed instead. Pure: the caller owns
 * the focused id and the navigation.
 */
export function subjectActivation(previousFocused: string | null, clicked: string, doubleClick: boolean): "focus" | "open" {
	return focusAction(previousFocused, clicked, doubleClick);
}
