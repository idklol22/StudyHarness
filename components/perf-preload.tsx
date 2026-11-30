"use client";

/**
 * T166 / owner rule: the heavy chunks are downloaded at idle right after
 * startup, never on a click and never behind a spinner. Each import is a
 * separate idle callback so no single long task blocks first input. The
 * modules are still code-split — this only warms the browser cache.
 */
import { useEffect } from "react";

const HEAVY_MODULES: ReadonlyArray<() => Promise<unknown>> = [
	() => import("@/components/graph-3d"),          // three.js + the 3D globe
	() => import("@/components/study/knowledge-3d"), // Today's graph (its local-data fallback paints first)
	() => import("@streamdown/code"),              // code highlighting
	() => import("@streamdown/math"),              // KaTeX plugin
	() => import("@streamdown/mermaid"),           // diagrams
	() => import("katex"),                         // inline math glyphs
	() => import("pdfjs-dist"),                    // PDF reader
	() => import("force-graph"),                   // subject map
	// Owner rule overrides "load only when selected": selecting a scene must
	// never download a chunk on click or show a still backdrop first.
	() => import("@/components/theme-scenes/grove.ts"),
	() => import("@/components/theme-scenes/cyber.ts"),
	() => import("@/components/theme-scenes/drive.ts"),
	() => import("@/components/theme-scenes/life.ts"),
	() => import("@/components/theme-scenes/room.ts"),
];

type IdleWindow = Window & {
	requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
	cancelIdleCallback?: (handle: number) => void;
};

export function PerfPreload() {
	useEffect(() => {
		let cancelled = false;
		let handle: number | undefined;
		let timer: number | undefined;
		let scheduled = false;
		let index = 0;
		const w = window as IdleWindow;
		const later = (run: () => void) => {
			if (typeof w.requestIdleCallback === "function") {
				handle = w.requestIdleCallback(run, { timeout: 2500 });
			} else {
				timer = w.setTimeout(run, 400);
			}
		};
		const step = () => {
			if (cancelled || scheduled) return;
			scheduled = true;
			const load = HEAVY_MODULES[index++];
			if (!load) return;
			void load().catch(() => { /* offline / unsupported: on-demand import still works */ }).finally(() => {
				scheduled = false;
				if (!cancelled) later(step);
			});
		};
		later(step);
		return () => {
			cancelled = true;
			if (handle !== undefined) w.cancelIdleCallback?.(handle);
			if (timer !== undefined) w.clearTimeout(timer);
		};
	}, []);
	return null;
}
