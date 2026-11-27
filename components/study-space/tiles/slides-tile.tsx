"use client";

/**
 * T128 — the real slides tile. It renders an embeddable `SlideView` under the
 * tile slot's chrome and keeps its page in `tile.state.page` so the T127
 * visible-context contract can report it. Several tiles stay independent: the
 * page comes from this tile's state and the view's keys are scoped to its own
 * root.
 */
import { useCallback } from "react";
import { pagePatch, type Material, type TileComponentProps } from "@/src/core";
import { useLibrary } from "@/components/study/subject-panel";
import { SlideView } from "@/components/study/slide-viewer";
import { registerTileKind } from "../tile-registry.tsx";

export function SlidesTile({ tile, setState }: TileComponentProps) {
	const { library } = useLibrary();
	const material: Material | undefined = tile.fileId
		? library.materials.find((m) => m.id === tile.fileId)
		: undefined;
	// `useLibrary` starts from an empty library; only treat a missing material as
	// gone once a library response has actually arrived.
	const loaded = library.materials.length > 0 || library.subjects.length > 0 || library.topics.length > 0;
	const first = material?.pages?.from ?? 1;
	const last = material?.pages?.to ?? material?.pageCount ?? Number.MAX_SAFE_INTEGER;
	// The page is derived from this tile's state on every render — there is no
	// module-level or localStorage page that could leak between tiles.
	const raw = pagePatch(tile.state?.page)?.page;
	const page = Math.min(last, Math.max(first, raw ?? first));

	const onPage = useCallback((n: number) => {
		const patch = pagePatch(n, tile.state?.page);
		if (patch) setState(patch);
	}, [setState, tile.state?.page]);

	return (
		<div className="h-full min-h-0" data-testid="tile-slides-view">
			{material
				? <SlideView material={material} page={page} onPage={onPage} />
				: <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
					{loaded ? "That file no longer exists." : "Loading…"}
				</div>}
		</div>
	);
}

// Module side effect, never in a render body: last registration wins.
registerTileKind("slides", SlidesTile);
