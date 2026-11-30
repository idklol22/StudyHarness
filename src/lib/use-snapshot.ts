"use client";

/**
 * 01-T169 review fix 2 — snapshot reads that cannot mismatch on hydration.
 *
 * The build server renders with an empty store; the browser has the saved
 * API responses. useSyncExternalStore gives React a constant empty server
 * snapshot for hydration and re-renders with the real client snapshot right
 * afterwards. The cache returns a stable reference until the stored bytes
 * change, so this never loops.
 */
import { useSyncExternalStore } from "react";
import { snapshotCache } from "./snapshot-cache.ts";

const noServerSnapshot = null;

export function useSnapshot<T>(key: string): T | null {
	return useSyncExternalStore(
		snapshotCache.subscribe,
		() => snapshotCache.peek<T>(key),
		() => noServerSnapshot as T | null,
	);
}
