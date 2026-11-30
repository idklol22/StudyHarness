"use client";

/**
 * View a file's pages or slides in the app (owner 2026-11-19: "it should be possible to view the slides"). PDF pages
 * come as images from /api/study/pages/…; a text file's pages are shown as text. Arrow keys / buttons page through;
 * Escape closes the modal wrapper. `SlideView` is the embeddable body used by a workspace slides tile.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import type { Material } from "@/src/core";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";

const clampPage = (n: number, first: number, last: number) => Math.min(last, Math.max(first, Math.floor(n)));

/**
 * The embeddable slide surface: page image/text plus prev/next. No overlay and
 * no close action. Keyboard paging is scoped to this root so several tiles can
 * coexist without fighting over window-level key events.
 */
export function SlideView({ material, page, onPage }: { material: Material; page: number; onPage?: (page: number) => void }) {
	const first = material.pages?.from ?? 1, last = material.pages?.to ?? material.pageCount;
	const shown = clampPage(Number.isFinite(page) ? page : first, first, last);
	// T176: a visited page paints its text on the first frame from the shared
	// snapshot; the GET only revalidates it quietly.
	const cacheKey = `reader:text:${material.id}:${shown}`;
	const cached = useSnapshot<string>(cacheKey);
	const [text, setText] = useState<string | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const go = useCallback((d: number) => {
		const next = clampPage(shown + d, first, last);
		if (next !== shown) onPage?.(next);
	}, [first, last, onPage, shown]);

	useEffect(() => {
		if (material.kind !== "text") return;
		if (cached !== null) { setText(cached); return; }
		setText(null);
		void fetch(`/api/study/pages/${encodeURIComponent(material.id)}/${shown}?format=text`)
			.then((r) => r.json())
			.then((d: { text?: string }) => {
				const value = d.text ?? "";
				setText(value);
				writeSnapshot(cacheKey, value);
			})
			.catch(() => setText("Could not load this page."));
	}, [cacheKey, cached, material.kind, material.id, shown]);

	useEffect(() => {
		const el = root.current;
		if (!el) return;
		const key = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); go(1); }
			else if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); go(-1); }
		};
		el.addEventListener("keydown", key);
		return () => el.removeEventListener("keydown", key);
	}, [go]);

	return (
		<div ref={root} tabIndex={0} data-testid="slide-view" className="relative flex h-full min-h-0 w-full items-center justify-center outline-none">
			<button type="button" aria-label="Previous page" disabled={shown <= first} onClick={() => go(-1)} className="absolute left-0 flex size-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30"><ChevronLeftIcon className="size-4" /></button>
			{material.kind === "text"
				? <pre className="max-h-full w-full max-w-3xl overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-900 p-6 font-sans text-sm leading-relaxed">{text ?? ""}</pre>
				// eslint-disable-next-line @next/next/no-img-element
				: <img key={shown} src={`/api/study/pages/${encodeURIComponent(material.id)}/${shown}`} alt={`Page ${shown} of ${material.fileName}`} className="max-h-full max-w-full rounded bg-white object-contain shadow-2xl" />}
			<button type="button" aria-label="Next page" disabled={shown >= last} onClick={() => go(1)} className="absolute right-0 flex size-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30"><ChevronRightIcon className="size-4" /></button>
		</div>
	);
}

/** The modal wrapper: same chrome, labels and keys as before, now around SlideView. */
export function SlideViewer({ material, startPage = 1, onClose }: { material: Material; startPage?: number; onClose: () => void }) {
	const first = material.pages?.from ?? 1, last = material.pages?.to ?? material.pageCount;
	const [page, setPage] = useState(() => clampPage(startPage, first, last));
	useEffect(() => {
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") { onClose(); return; }
			// SlideView handles arrows while focus is inside it; the modal keeps
			// the old window-scoped behaviour for focus elsewhere, without doubling.
			if (event.defaultPrevented) return;
			if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); setPage((p) => clampPage(p + 1, first, last)); }
			else if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); setPage((p) => clampPage(p - 1, first, last)); }
		};
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [first, last, onClose]);
	return (
		<div role="dialog" aria-modal="true" aria-label={`${material.fileName}, page ${page}`} data-testid="slide-viewer" className="fixed inset-0 z-50 flex flex-col bg-black/85 text-white" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
			<div className="flex items-center gap-3 px-4 py-3 text-sm">
				<span className="min-w-0 flex-1 truncate">{material.fileName}</span>
				<span className="tabular-nums text-white/70">{page} / {last}{first > 1 ? ` (pages ${first}–${last})` : ""}</span>
				<button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-white/10"><XIcon className="size-5" /></button>
			</div>
			<div className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-6" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
				<SlideView material={material} page={page} onPage={setPage} />
			</div>
		</div>
	);
}
