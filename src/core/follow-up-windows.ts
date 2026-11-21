/**
 * T50 — pure registry seam for follow-up windows.
 *
 * The workspace keeps EVERY managed follow-up in its layout registry, including
 * collapsed ones: that is what preserves their slot/frame records across
 * reconcile and lets a nested child find a collapsed parent. Collapsed windows
 * are simply not drawn (Chat owns their bottom-left pills). These two helpers
 * are the one place that distinction is expressed, so both sides derive the
 * same ids from the same refs.
 *
 * Browser-safe: no node builtins, no DOM access, no imports.
 */

/** A follow-up as seen by the workspace registry. `collapsed` comes from the
 *  side-thread manager's view state, never from durable thread storage. */
export interface FollowupWindowRef {
	threadId: string;
	collapsed?: boolean;
	parentThreadId?: string;
}

function collectIds(refs: readonly FollowupWindowRef[], includeCollapsed: boolean): string[] {
	const seen = new Set<string>();
	const ids: string[] = [];
	for (const ref of refs) {
		if (!includeCollapsed && ref.collapsed === true) continue;
		const id = `followup:${ref.threadId}`;
		if (seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

/** Ids for the registry: collapsed windows are kept so reconcile never prunes
 *  the layout record a pill will later restore. */
export function followupRegistryIds(refs: readonly FollowupWindowRef[]): string[] {
	return collectIds(refs, true);
}

/** Ids that may be drawn as a tile / float / overview card. Collapsed windows
 *  are absent here yet still present in the registry. */
export function followupRenderableIds(refs: readonly FollowupWindowRef[]): string[] {
	return collectIds(refs, false);
}
