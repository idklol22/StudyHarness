/**
 * Owner rule (T166 review): first paint renders from data already on the
 * device, never from a pending fetch. These helpers are the tiny synchronous
 * edge of that contract: a JSON snapshot in localStorage, read during the
 * initial state initializer and refreshed quietly once the API answers.
 *
 * Reads/writes are best effort — private mode, quota and SSR all fall back to
 * `null` rather than blocking or throwing. Callers keep a nullable result so
 * the server and the first client render agree on an empty shell; the device
 * snapshot is applied on hydration, before the user can see a loading state.
 */
export const CHATS_SNAPSHOT_KEY = "lh:chats.snapshot.v1";
export const GRAPH_SNAPSHOT_KEY = "lh:graph.snapshot.v1";
export const GRAPH_COSTS_SNAPSHOT_KEY = "lh:graph-costs.snapshot.v1";
export const STUDY_MAP_SNAPSHOT_KEY = "lh:study-map.snapshot.v1";

export function readLocalSnapshot<T>(key: string): T | null {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(key);
		return raw === null ? null : (JSON.parse(raw) as T);
	} catch {
		return null;
	}
}

export function writeLocalSnapshot<T>(key: string, value: T): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Storage full or blocked: the next API refresh still carries the truth.
	}
}
