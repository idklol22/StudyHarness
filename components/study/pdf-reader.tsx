"use client";

/**
 * The in-app reader page (task 1a): a real page, not a modal. PDF pages come from the managed copy via
 * /api/study/materials/<id>/file and are painted by pdf.js with a selectable text layer; text materials reuse
 * the same shell and show their stored page text instead.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { ArrowLeftIcon, MinusIcon, PanelLeftIcon, PlusIcon, ScissorsIcon, SearchIcon } from "lucide-react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { HostMarkdown } from "@/components/host-markdown";
import { ScreenCropOverlay } from "@/components/screen-crop";
import { TopBar } from "@/components/top-bar";
import { readerSnipReference, type ReaderSnip } from "@/lib/reader-snip";
import { shouldRenderMarkdown } from "@/lib/reader-markdown";
import {
	clampScale,
	cssScaleFactor,
	needsImmediateRender,
	nextZoomStep,
	pageZoomScrollDelta,
	previousZoomStep,
	wheelDeltaToScale,
	zoomAnchorOffset,
	zoomKeyAction,
	zoomPercent,
	ZOOM_STEPS,
} from "@/lib/reader-zoom";
import type { Library } from "@/src/core";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
import { acquirePdf } from "@/lib/pdf-doc";
import { placeholderSizes, windowPages } from "@/lib/pdf-virtual";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from "pdfjs-dist";
import { NoteContent } from "./note-content";

type PdfLib = typeof import("pdfjs-dist");
type Size = { width: number; height: number };

// Cursor-anchored wheel zoom must adjust the scroll offset before paint; the
// guard keeps React quiet while this client boundary is pre-rendered on server.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const pageKey = (materialId: string) => `lh.reader.page.${materialId}`;

function rememberedPage(materialId: string): number {
	if (typeof window === "undefined") return 1;
	try {
		const n = Number(window.localStorage.getItem(pageKey(materialId)));
		return Number.isInteger(n) && n > 0 ? n : 1;
	} catch { return 1; }
}

/**
 * Walk the pages in order and collect matches. A failed page read rejects, so
 * the reader can show a search error instead of swallowing it in the background.
 */
export async function searchPageNumbers(total: number, query: string, loadText: (n: number) => Promise<string>): Promise<number[]> {
	const needle = query.trim().toLowerCase();
	const matches: number[] = [];
	for (let n = 1; n <= total; n++) {
		const text = await loadText(n);
		if (text.toLowerCase().includes(needle)) matches.push(n);
	}
	return matches;
}

/** A selection only becomes a pending "Ask about this" when it starts in THIS reader's pages. */
function selectionRangeIn(host: HTMLElement | null): Range | null {
	const selection = typeof window === "undefined" ? null : window.getSelection();
	if (!selection || selection.rangeCount === 0) return null;
	const text = selection.toString().trim();
	if (!text || text.length > 4000) return null;
	const range = selection.getRangeAt(0);
	if (!host || !host.contains(range.commonAncestorContainer)) return null;
	return range;
}

/** A small page preview, rendered only while it is near the thumbnail rail's viewport. */
function Thumbnail({ doc, page, width, height, root }: { doc: PDFDocumentProxy; page: number; width: number; height: number; root: HTMLElement | null }) {
	const holder = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [near, setNear] = useState(false);

	useEffect(() => {
		const el = holder.current;
		if (!el || !root) return;
		const io = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), { root, rootMargin: "200px 0px" });
		io.observe(el);
		return () => io.disconnect();
	}, [root]);

	useEffect(() => {
		if (!near) return;
		let cancelled = false;
		let task: RenderTask | undefined;
		void (async () => {
			const pdfPage = await doc.getPage(page);
			if (cancelled || !canvas.current) return;
			const viewport = pdfPage.getViewport({ scale: width / pdfPage.getViewport({ scale: 1 }).width });
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			const el = canvas.current;
			el.width = Math.max(1, Math.floor(viewport.width * dpr));
			el.height = Math.max(1, Math.floor(viewport.height * dpr));
			el.style.width = `${viewport.width}px`;
			el.style.height = `${viewport.height}px`;
			const ctx = el.getContext("2d");
			if (!ctx) return;
			task = pdfPage.render({ canvas: el, canvasContext: ctx, viewport, transform: [dpr, 0, 0, dpr, 0, 0], background: "#ffffff" });
			await task.promise.catch(() => {});
		})();
		return () => { cancelled = true; try { task?.cancel(); } catch { /* already finished */ } };
	}, [doc, near, page, width]);

	return (
		<div ref={holder} style={{ width, height }} className="overflow-hidden rounded-sm border border-border bg-white">
			<canvas ref={canvas} className="block bg-white" aria-label={`Page ${page} thumbnail`} />
		</div>
	);
}

/**
 * One PDF page: a device-pixel canvas under pdf.js's text layer. Rendered only
 * when near the viewport. While zooming, the committed (`renderScale`) canvas
 * and its text layer are CSS-scaled together to the target; a debounced
 * re-render at the new scale × devicePixelRatio then keeps them sharp and
 * aligned.
 */
function PdfPage({ lib, doc, page, size, scale, active, dpr }: { lib: PdfLib; doc: PDFDocumentProxy; page: number; size: Size; scale: number; active: boolean; dpr: number }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const textLayer = useRef<HTMLDivElement>(null);
	// `renderScale` is what is currently painted (canvas + text layer together);
	// `renderTarget` is the scale an offscreen render is in flight for. Keeping
	// them apart means the user sees one committed scale until both surfaces are
	// ready, so there is no one-frame old/new mix or gray/shrunk flash.
	const [renderScale, setRenderScale] = useState(scale);
	const [renderTarget, setRenderTarget] = useState(scale);

	useEffect(() => {
		if (renderTarget === scale) return;
		if (needsImmediateRender(scale, renderScale, dpr)) {
			setRenderTarget(scale);
			return;
		}
		const id = window.setTimeout(() => setRenderTarget(scale), 150);
		return () => window.clearTimeout(id);
	}, [dpr, renderScale, renderTarget, scale]);

	useEffect(() => {
		if (!active) return;
		let cancelled = false;
		let renderTask: RenderTask | undefined;
		let layer: TextLayer | undefined;
		void (async () => {
			const pdfPage: PDFPageProxy = await doc.getPage(page);
			if (cancelled) return;
			const viewport = pdfPage.getViewport({ scale: renderTarget });
			const ratio = dpr || window.devicePixelRatio || 1;
			// Render offscreen so the visible canvas keeps its committed bitmap
			// until the text layer is ready too. Backing pixels use ceil so the
			// canvas is never smaller than its CSS box × devicePixelRatio.
			const offscreen = document.createElement("canvas");
			offscreen.width = Math.max(1, Math.ceil(viewport.width * ratio));
			offscreen.height = Math.max(1, Math.ceil(viewport.height * ratio));
			const ctx = offscreen.getContext("2d");
			if (!ctx) return;
			renderTask = pdfPage.render({ canvas: offscreen, canvasContext: ctx, viewport, transform: [ratio, 0, 0, ratio, 0, 0], background: "#ffffff" });
			await renderTask.promise;
			if (cancelled) return;
			const content = await pdfPage.getTextContent();
			if (cancelled) return;
			const staging = document.createElement("div");
			staging.className = "textLayer";
			staging.style.setProperty("--total-scale-factor", String(renderTarget));
			layer = new lib.TextLayer({ textContentSource: content, container: staging, viewport });
			await layer.render();
			if (cancelled) return;
			// One task: commit the scale React renders, then copy the bitmap and
			// the fully rendered text spans before the browser can paint.
			flushSync(() => setRenderScale(renderTarget));
			const el = canvas.current;
			if (el) {
				el.width = offscreen.width;
				el.height = offscreen.height;
				el.getContext("2d")?.drawImage(offscreen, 0, 0);
			}
			const host = textLayer.current;
			if (host) {
				host.replaceChildren(...Array.from(staging.childNodes));
				host.style.setProperty("--total-scale-factor", String(renderTarget));
				const minFont = staging.style.getPropertyValue("--min-font-size");
				if (minFont) host.style.setProperty("--min-font-size", minFont);
			}
		})().catch(() => { /* the canvas stays visible even when text extraction fails */ });
		return () => {
			cancelled = true;
			try { renderTask?.cancel(); } catch { /* already finished */ }
			try { layer?.cancel(); } catch { /* already finished */ }
		};
	}, [active, dpr, doc, lib, page, renderTarget]);

	const factor = cssScaleFactor(scale, renderScale);
	return (
		<div className="lh-pdf-page relative overflow-hidden bg-white" style={{ width: size.width * scale, height: size.height * scale }}>
			<div className="absolute left-0 top-0 origin-top-left" style={{ width: size.width * renderScale, height: size.height * renderScale, transform: `scale(${factor})` }}>
				<canvas ref={canvas} className="absolute left-0 top-0 block bg-white" style={{ width: size.width * renderScale, height: size.height * renderScale }} aria-label={`Page ${page}`} />
				<div ref={textLayer} className="textLayer" style={{ "--total-scale-factor": renderScale } as CSSProperties} />
			</div>
		</div>
	);
}

const PLANNER_PHOTO_LINK = /\]\(\/api\/study\/subjects\/[^)\s]+\/photos\/[a-fA-F0-9]{64}\)/;

/** A virtual page of a text material: Markdown through the app's renderer,
 *  with a plain <pre> only for a .txt file that contains no Markdown syntax. */
function TextPage({ materialId, subjectId, fileName, page, cache, onText }: { materialId: string; subjectId: string; fileName: string; page: number; cache: Map<number, string>; onText: (page: number, text: string) => void }) {
	const cacheKey = `reader:text:${materialId}:${page}`;
	const cached = useSnapshot<string>(cacheKey);
	const [text, setText] = useState<string | null>(() => cache.get(page) ?? cached);
	useEffect(() => {
		let cancelled = false;
		const local = cache.get(page);
		if (local !== undefined) { setText(local); return; }
		if (cached !== null) { setText(cached); return; }
		setText(null);
		void fetch(`/api/study/pages/${encodeURIComponent(materialId)}/${page}?format=text`)
			.then((r) => r.ok ? r.json() as Promise<{ text?: string }> : Promise.reject(new Error("Could not load this page.")))
			.then((d) => {
				const value = d.text ?? "";
				if (cancelled) return;
				cache.set(page, value);
				onText(page, value);
				writeSnapshot(cacheKey, value);
				setText(value);
			})
			.catch(() => { if (!cancelled) setText("Could not load this page."); });
		return () => { cancelled = true; };
	}, [cache, cacheKey, cached, materialId, onText, page]);
	return (
		<div className="font-sans text-sm leading-relaxed" data-testid="reader-text-page">
			{/* T176: an empty page on a cold miss is an instant render, not a
			    loading state. Cached text paints on the first frame. */}
			{text === null ? null : PLANNER_PHOTO_LINK.test(text)
				// The Markdown pipeline blocks images; Planner note photos need the note renderer.
				? <NoteContent text={text} subjectId={subjectId} mediaOf={() => undefined} />
				: shouldRenderMarkdown(fileName, text)
				? <HostMarkdown text={text} />
				: <pre className="whitespace-pre-wrap break-words">{text}</pre>}
		</div>
	);
}

/** The route page: the embeddable reader full-height under the app's top bar. */
export function PdfReader({ subjectId, materialId, startPage }: { subjectId: string; materialId: string; startPage?: number }) {
	return <PdfReaderView materialId={materialId} page={startPage} backHref={`/subjects/${encodeURIComponent(subjectId)}#files`} />;
}

/**
 * The reader core, embeddable. `compact` (the chat side panel): a thinner toolbar, thumbnails collapsed, keys
 * scoped to the view instead of the window. `jumpKey` re-scrolls to `page` when the host re-opens the same file.
 */
export function PdfReaderView({ materialId, page: startPage, compact = false, backHref, jumpKey, onSnip, onPageChange, onAskAbout }: { materialId: string; page?: number; compact?: boolean; backHref?: string; jumpKey?: number; onSnip?: (snip: ReaderSnip) => void; onPageChange?: (page: number) => void; onAskAbout?: (text: string, page: number) => void }) {
	// T176: paint from the library snapshot on frame one; the GET revalidates.
	const cachedLibrary = useSnapshot<Library>("library");
	const [fetchedLibrary, setFetchedLibrary] = useState<Library | null>(null);
	const library = fetchedLibrary ?? cachedLibrary;
	const [error, setError] = useState<string | null>(null);
	const [lib, setLib] = useState<PdfLib | null>(null);
	const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
	const [pdfTotal, setPdfTotal] = useState(0);
	const [sizes, setSizes] = useState<Size[]>([]);
	const [scale, setScale] = useState(1);
	const [dpr, setDpr] = useState(1);
	const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
	const [railOpen, setRailOpen] = useState(!compact);
	const [rendered, setRendered] = useState<Set<number>>(() => new Set([startPage && startPage > 0 ? Math.floor(startPage) : rememberedPage(materialId)]));
	const [current, setCurrent] = useState(() => startPage && startPage > 0 ? Math.floor(startPage) : rememberedPage(materialId));
	const [pageInput, setPageInput] = useState(String(current));
	const [searchQuery, setSearchQuery] = useState("");
	const [searchError, setSearchError] = useState("");
	const [searchMatches, setSearchMatches] = useState<number[]>([]);
	const [searchIndex, setSearchIndex] = useState(0);
	const [searched, setSearched] = useState(false);
	const [searching, setSearching] = useState(false);
	const [snipSource, setSnipSource] = useState<{ src: string; page: number } | null>(null);
	const [snipError, setSnipError] = useState("");
	// The floating "Ask about this" affordance is per reader instance: no module
	// state, so several tiles can hold independent selections at the same time.
	const [askAbout, setAskAbout] = useState<{ text: string; top: number; left: number } | null>(null);

	const rootEl = useRef<HTMLDivElement>(null);
	const scrollBox = useRef<HTMLDivElement>(null);
	const [railEl, setRailEl] = useState<HTMLElement | null>(null);
	const searchBox = useRef<HTMLInputElement>(null);
	const pageEls = useRef<Map<number, HTMLElement>>(new Map());
	const currentRef = useRef(current);
	const initialScrolled = useRef(false);
	const raf = useRef<number | null>(null);
	const textCache = useRef<Map<number, string>>(new Map());
	const lastQuery = useRef("");
	const zoomMenuRef = useRef<HTMLDivElement>(null);
	const scaleRef = useRef(scale);
	const pendingZoomScroll = useRef<{ left: number; top: number } | null>(null);
	const pendingPageAnchor = useRef<{ page: number; clientX: number; clientY: number; fractionX: number; fractionY: number } | null>(null);
	const wheelFrame = useRef<number | null>(null);
	const wheelAnchor = useRef<{ x: number; y: number; from: number } | null>(null);
	// A pending rAF owns the intended scale until its final zoom is committed.
	if (wheelFrame.current === null) scaleRef.current = scale;

	const material = library?.materials.find((m) => m.id === materialId);
	const isText = material?.kind === "text";
	const materialKey = material?.id;
	const materialSha = material?.sha256;
	const total = isText ? material?.pageCount ?? 0 : pdfTotal;
	const ready = Boolean(material) && (isText || (Boolean(doc) && sizes.length === pdfTotal));

	// Page notifications are reported once per commit through a ref so the many
	// callbacks that move `current` never capture a stale handler.
	const onPageChangeRef = useRef(onPageChange);
	onPageChangeRef.current = onPageChange;
	const reportPageChange = useCallback((n: number) => {
		if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return;
		onPageChangeRef.current?.(n);
	}, []);

	// Only a file tile folds its rail: a plain compact reader (the chat side
	// panel) keeps its existing thumbnails behaviour. Callers that supply no
	// tile callbacks are byte-for-byte unchanged.
	useEffect(() => {
		if (!compact || !(onPageChange || onAskAbout) || typeof ResizeObserver === "undefined") return;
		const el = rootEl.current;
		if (!el) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry && entry.contentRect.width < 420) setRailOpen(false);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [compact, onAskAbout, onPageChange]);

	useEffect(() => {
		let cancelled = false;
		void fetch("/api/study/library", { cache: "no-store" })
			.then((r) => r.ok ? r.json() as Promise<{ library: Library }> : Promise.reject(new Error("Could not load the library.")))
			.then((d) => {
				if (cancelled) return;
				setFetchedLibrary(d.library);
				writeSnapshot("library", d.library);
			})
			.catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load this page."); });
		return () => { cancelled = true; };
	}, []);

	// A display with a different devicePixelRatio makes committed bitmaps soft.
	// Re-arm the query after each change so it fires again on the next display.
	useEffect(() => {
		const update = () => setDpr(window.devicePixelRatio || 1);
		update();
		let query: MediaQueryList | null = null;
		const onChange = () => { update(); listen(); };
		const listen = () => {
			query?.removeEventListener("change", onChange);
			query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
			query.addEventListener("change", onChange);
		};
		listen();
		return () => query?.removeEventListener("change", onChange);
	}, []);

	useEffect(() => {
		if (!materialKey || !materialSha || isText) return;
		let cancelled = false;
		const handle = acquirePdf(materialKey);
		void (async () => {
			try {
				const { pdfjs, document } = await handle.promise;
				if (cancelled) return;
				// Paint the shell at once from page 1's aspect; refine sizes in the background.
				const v1 = (await document.getPage(1)).getViewport({ scale: 1 });
				if (cancelled) return;
				const firstSize = { width: v1.width, height: v1.height };
				const measured = new Map<number, Size>([[1, firstSize]]);
				setLib(pdfjs);
				setDoc(document);
				setPdfTotal(document.numPages);
				setSizes(placeholderSizes(document.numPages, firstSize, measured));
				for (let n = 2; n <= document.numPages; n++) {
					const v = (await document.getPage(n)).getViewport({ scale: 1 });
					if (cancelled) return;
					measured.set(n, { width: v.width, height: v.height });
					if (n % 8 === 0 || n === document.numPages) setSizes(placeholderSizes(document.numPages, firstSize, measured));
				}
			} catch (reason) {
				if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not open this PDF.");
			}
		})();
		return () => {
			cancelled = true;
			handle.release();
			setLib(null); setDoc(null); setPdfTotal(0); setSizes([]);
		};
	}, [isText, materialKey, materialSha]);

	useEffect(() => {
		if (!total) return;
		const clamped = Math.min(total, Math.max(1, currentRef.current));
		if (clamped !== currentRef.current) { currentRef.current = clamped; setCurrent(clamped); }
	}, [total]);

	useEffect(() => {
		currentRef.current = current;
		setPageInput(String(current));
		reportPageChange(current);
		// A zoom anchored before this page change must not scroll the new page.
		pendingZoomScroll.current = null;
		pendingPageAnchor.current = null;
	}, [current, reportPageChange]);

	// Refs for the current DOM, refreshed whenever the page set changes (the nodes themselves stay stable).
	useEffect(() => {
		const box = scrollBox.current;
		if (!box) return;
		pageEls.current = new Map(Array.from(box.querySelectorAll<HTMLElement>("[data-page]")).map((el) => [Number(el.dataset.page), el]));
	}, [ready, total]);

	useEffect(() => {
		if (!ready) return;
		const box = scrollBox.current;
		if (!box) return;
		// Virtualize: only visible pages +/-1 stay rendered; the rest unmount
		// (cancelling their render). A hidden tab has no height: render nothing.
		const visible = new Set<number>();
		const io = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				const n = Number((entry.target as HTMLElement).dataset.page);
				if (!Number.isInteger(n)) continue;
				if (entry.isIntersecting) visible.add(n); else visible.delete(n);
			}
			const next = box.clientHeight === 0 ? new Set<number>() : windowPages(visible, total, 1);
			setRendered((prev) => prev.size === next.size && [...next].every((n) => prev.has(n)) ? prev : next);
		}, { root: box, rootMargin: "300px 0px" });
		for (const el of pageEls.current.values()) io.observe(el);
		return () => io.disconnect();
	}, [ready, total]);

	const goToPage = useCallback((n: number, behavior: ScrollBehavior = "smooth") => {
		if (!total) return;
		const target = Math.min(total, Math.max(1, Math.floor(n)));
		currentRef.current = target;
		setCurrent(target);
		reportPageChange(target);
		const box = scrollBox.current;
		const el = pageEls.current.get(target) ?? box?.querySelector<HTMLElement>(`[data-page="${target}"]`);
		if (!box || !el) return;
		const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
		box.scrollTo({ top: Math.max(0, top - 12), behavior });
	}, [total]);

	// A host re-opening this file at another page (panel citations) scrolls the live reader.
	const lastJump = useRef({ jumpKey, startPage });
	useEffect(() => {
		const prev = lastJump.current;
		lastJump.current = { jumpKey, startPage };
		if (prev.jumpKey === jumpKey && prev.startPage === startPage) return;
		if (ready && startPage && startPage > 0) goToPage(startPage);
	}, [goToPage, jumpKey, ready, startPage]);

	// Jump to ?page (or the remembered page) once, before scroll tracking starts.
	useEffect(() => {
		if (!ready || !total) return;
		const id = requestAnimationFrame(() => {
			const box = scrollBox.current;
			const el = pageEls.current.get(currentRef.current) ?? box?.querySelector<HTMLElement>(`[data-page="${currentRef.current}"]`);
			if (box && el) {
				const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
				box.scrollTop = Math.max(0, top - 12);
			}
			initialScrolled.current = true;
		});
		return () => cancelAnimationFrame(id);
	}, [ready, total]);

	const onScroll = useCallback(() => {
		if (askAbout) setAskAbout(null);
		if (!initialScrolled.current || raf.current !== null) return;
		raf.current = requestAnimationFrame(() => {
			raf.current = null;
			const box = scrollBox.current;
			if (!box) return;
			const view = box.getBoundingClientRect();
			let best = currentRef.current, bestArea = 0;
			for (const [n, el] of pageEls.current) {
				const rect = el.getBoundingClientRect();
				const height = Math.max(0, Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top));
				const area = height * Math.max(0, Math.min(rect.width, view.width));
				if (area > bestArea) { bestArea = area; best = n; }
			}
			if (best !== currentRef.current) { currentRef.current = best; setCurrent(best); }
		});
	}, [askAbout]);

	useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);

	useEffect(() => {
		if (!initialScrolled.current || !total) return;
		try { window.localStorage.setItem(pageKey(materialId), String(current)); } catch { /* best effort */ }
	}, [current, materialId, total]);

	const rememberText = useCallback((n: number, text: string) => { textCache.current.set(n, text); }, []);

	const runSearch = useCallback(async () => {
		const query = searchQuery.trim().toLowerCase();
		if (!query || !total) return;
		if (lastQuery.current === query && searchMatches.length) {
			const next = (searchIndex + 1) % searchMatches.length;
			setSearchIndex(next);
			goToPage(searchMatches[next] ?? 1);
			return;
		}
		setSearching(true);
		setSearchError("");
		try {
			const matches = await searchPageNumbers(total, query, async (n) => {
				let text = textCache.current.get(n);
				if (text === undefined) {
					if (doc) {
						const page = await doc.getPage(n);
						const content = await page.getTextContent();
						text = content.items.map((item) => "str" in item ? String(item.str) : "").join(" ");
					} else if (isText) {
						const response = await fetch(`/api/study/pages/${encodeURIComponent(materialId)}/${n}?format=text`);
						if (!response.ok) throw new Error("Could not search this page.");
						const data = await response.json() as { text?: string };
						text = data.text ?? "";
					} else return ""; // PDF text is still loading; leave the old "no matches" behaviour.
					textCache.current.set(n, text);
				}
				return text;
			});
			lastQuery.current = query;
			setSearchMatches(matches);
			setSearchIndex(0);
			setSearched(true);
			if (matches[0]) goToPage(matches[0]);
		} catch {
			// A failed page fetch used to leave an unhandled rejection and no UI.
			setSearchMatches([]);
			setSearched(true);
			setSearchError("Search failed. Try again.");
		} finally { setSearching(false); }
	}, [doc, goToPage, isText, materialId, searchIndex, searchMatches.length, searchQuery, total]);

	const commitPage = () => {
		const n = Number(pageInput);
		if (Number.isInteger(n) && n > 0) goToPage(n);
		else setPageInput(String(current));
	};

	// Every zoom (wheel, pinch, presets, keyboard, fit) commits through here so
	// scroll anchoring is identical on each surface. The anchor is a fraction of
	// the page under the cursor — or of the current page for presets — which keeps
	// fixed inter-page gaps from breaking the 2px contract on large jumps.
	const zoomTo = useCallback((next: number, point?: { x: number; y: number; page?: number }, from?: number) => {
		if (!ready || isText) return;
		const target = clampScale(next);
		const source = from ?? scaleRef.current;
		if (target === source) return;
		const box = scrollBox.current;
		if (!box) { scaleRef.current = target; setScale(target); return; }
		const boxRect = box.getBoundingClientRect();
		const x = point?.x ?? boxRect.left + boxRect.width / 2;
		const y = point?.y ?? boxRect.top + boxRect.height / 2;
		let pageEl = point?.page ? pageEls.current.get(point.page) ?? box.querySelector<HTMLElement>(`[data-page="${point.page}"]`) ?? null : null;
		if (!pageEl) {
			const hit = document.elementFromPoint(x, y) as HTMLElement | null;
			pageEl = hit?.closest<HTMLElement>("[data-page]") ?? null;
		}
		if (!pageEl) pageEl = pageEls.current.get(currentRef.current) ?? box.querySelector<HTMLElement>(`[data-page="${currentRef.current}"]`) ?? null;
		if (pageEl) {
			const rect = pageEl.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				const ax = Math.max(rect.left, Math.min(boxRect.right, x));
				const ay = Math.max(rect.top, Math.min(boxRect.bottom, y));
				pendingPageAnchor.current = {
					page: Number(pageEl.dataset.page) || currentRef.current,
					clientX: ax,
					clientY: ay,
					fractionX: (ax - rect.left) / rect.width,
					fractionY: (ay - rect.top) / rect.height,
				};
				pendingZoomScroll.current = null;
			}
		}
		if (!pendingPageAnchor.current) {
			pendingZoomScroll.current = {
				left: zoomAnchorOffset(box.scrollLeft, x - boxRect.left, source, target),
				top: zoomAnchorOffset(box.scrollTop, y - boxRect.top, source, target),
			};
		}
		scaleRef.current = target;
		setScale(target);
	}, [isText, ready]);

	const fitWidth = useCallback(() => {
		const box = scrollBox.current;
		const size = sizes[current - 1];
		if (!box || !size) return;
		zoomTo(clampScale((box.clientWidth - 64) / size.width));
	}, [current, sizes, zoomTo]);
	const fitPage = useCallback(() => {
		const box = scrollBox.current;
		const size = sizes[current - 1];
		if (!box || !size) return;
		zoomTo(clampScale(Math.min((box.clientWidth - 64) / size.width, (box.clientHeight - 64) / size.height)));
	}, [current, sizes, zoomTo]);

	// Capture the live page canvas (never the screen), freezing both the frame
	// and its page number so a re-open/resize underneath the overlay cannot
	// change what gets attached.
	const startSnip = useCallback(() => {
		setSnipError("");
		const canvas = scrollBox.current?.querySelector<HTMLCanvasElement>(`[data-page="${current}"] canvas`);
		if (!canvas || canvas.width === 0) { setSnipError("Page is still rendering."); return; }
		setSnipSource({ src: canvas.toDataURL("image/png"), page: Math.min(total, Math.max(1, current)) });
	}, [current, total]);
	const confirmSnip = useCallback((image: ImageContent) => {
		const source = snipSource;
		if (!source) return;
		onSnip?.({ image, materialId, page: source.page, reference: readerSnipReference(material?.fileName ?? "", source.page) });
		setSnipSource(null);
	}, [material?.fileName, materialId, onSnip, snipSource]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			// Escape closes only the zoom menu; the search stays open.
			if (event.key === "Escape" && zoomMenuOpen) {
				event.preventDefault();
				event.stopPropagation();
				setZoomMenuOpen(false);
				return;
			}
			// A selection prompt is transient: Escape dismisses it without
			// consuming the key for the surrounding workspace.
			if (event.key === "Escape" && askAbout) {
				event.preventDefault();
				event.stopPropagation();
				setAskAbout(null);
				return;
			}
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
			const mod = event.ctrlKey || event.metaKey;
			if (mod && event.key.toLowerCase() === "f") { event.preventDefault(); searchBox.current?.focus(); return; }
			if (mod && ready && !isText) {
				const action = zoomKeyAction(event.key, scaleRef.current);
				if (action) {
					event.preventDefault();
					if (action.kind === "fitWidth") fitWidth();
					else zoomTo(action.scale);
					return;
				}
			}
			// Alt+←/→ page the focused reader and suppress the browser's
			// back/forward. Bare arrows keep their existing behaviour below.
			if (event.altKey && !mod && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
				event.preventDefault();
				goToPage(currentRef.current + (event.key === "ArrowRight" ? 1 : -1));
				return;
			}
			if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); goToPage(currentRef.current + 1); }
			else if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); goToPage(currentRef.current - 1); }
		};
		const host: HTMLElement | Window | null = compact ? rootEl.current : window;
		host?.addEventListener("keydown", onKey as EventListener);
		return () => host?.removeEventListener("keydown", onKey as EventListener);
	}, [askAbout, compact, fitWidth, goToPage, isText, ready, zoomMenuOpen, zoomTo]);

	// Ctrl/Cmd+wheel and trackpad pinch (a wheel event with ctrlKey) zoom toward
	// the cursor. The listener must be non-passive to suppress browser zoom;
	// ordinary scrolling is untouched. Rapid deltas collapse to the final scale
	// in one rAF so a pinch produces one re-render and no intermediate jump.
	useEffect(() => {
		const el = rootEl.current;
		if (!el || !ready || isText) return;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			const before = scaleRef.current;
			const next = wheelDeltaToScale(before, event.deltaY, event.deltaMode);
			if (next === before) return;
			scaleRef.current = next;
			wheelAnchor.current ??= { x: event.clientX, y: event.clientY, from: before };
			if (wheelFrame.current !== null) return;
			wheelFrame.current = requestAnimationFrame(() => {
				wheelFrame.current = null;
				const anchor = wheelAnchor.current;
				wheelAnchor.current = null;
				if (!anchor) return;
				zoomTo(scaleRef.current, { x: anchor.x, y: anchor.y }, anchor.from);
			});
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			el.removeEventListener("wheel", onWheel);
			if (wheelFrame.current !== null) cancelAnimationFrame(wheelFrame.current);
			wheelFrame.current = null;
			wheelAnchor.current = null;
		};
	}, [isText, ready, zoomTo]);

	useBrowserLayoutEffect(() => {
		const box = scrollBox.current;
		if (!box) return;
		const anchor = pendingPageAnchor.current;
		pendingPageAnchor.current = null;
		if (anchor) {
			const el = pageEls.current.get(anchor.page) ?? box.querySelector<HTMLElement>(`[data-page="${anchor.page}"]`);
			if (el) {
				const rect = el.getBoundingClientRect();
				const delta = pageZoomScrollDelta(
					{ left: rect.left, top: rect.top, width: rect.width, height: rect.height },
					anchor.clientX, anchor.clientY, anchor.fractionX, anchor.fractionY,
				);
				if (delta.left || delta.top) {
					box.scrollLeft = Math.max(0, box.scrollLeft + delta.left);
					box.scrollTop = Math.max(0, box.scrollTop + delta.top);
					return;
				}
			}
		}
		const pending = pendingZoomScroll.current;
		pendingZoomScroll.current = null;
		if (!pending) return;
		box.scrollLeft = Math.max(0, pending.left);
		box.scrollTop = Math.max(0, pending.top);
	}, [scale]);

	useEffect(() => {
		if (!zoomMenuOpen) return;
		const onDown = (event: PointerEvent) => {
			if (!zoomMenuRef.current?.contains(event.target as Node)) setZoomMenuOpen(false);
		};
		document.addEventListener("pointerdown", onDown);
		return () => document.removeEventListener("pointerdown", onDown);
	}, [zoomMenuOpen]);

	const back = backHref ?? "/";
	const shownError = error ?? (library && !material ? "That file no longer exists." : null);
	// Distinguish a genuinely empty file from a PDF whose pages are still loading.
	const noPages = isText ? Boolean(material) && total === 0 : Boolean(doc) && pdfTotal === 0;
	const showSnip = Boolean(compact && onSnip && !isText && !shownError && ready && total > 0);
	const thumbWidth = 130;

	// A selected passage can be handed to the nearest chat as a pre-filled
	// draft. Only the body owns this transient UI — no page/selection state is
	// shared between reader instances. The range must start inside THIS reader,
	// so a selection made elsewhere cannot surface a prompt on a stray mouseup.
	const onPagesMouseUp = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
		if (!onAskAbout) return;
		const range = selectionRangeIn(event.currentTarget);
		if (!range) { setAskAbout(null); return; }
		const rect = range.getBoundingClientRect();
		const box = event.currentTarget.getBoundingClientRect();
		setAskAbout({
			text: range.toString().trim(),
			top: rect.top - box.top + event.currentTarget.scrollTop - 8,
			left: rect.left - box.left + event.currentTarget.scrollLeft + rect.width / 2,
		});
	}, [onAskAbout]);

	// The prompt is transient: a selection cleared outside reader-pages (a
	// toolbar click, another tile, a script) must not leave a stale button with
	// a draft that no longer exists. `selectionchange` sees every such clear.
	useEffect(() => {
		if (!onAskAbout) return;
		const hide = () => setAskAbout(null);
		const onSelectionChange = () => {
			if (!selectionRangeIn(scrollBox.current)) hide();
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (target && scrollBox.current?.contains(target)) return;
			hide();
		};
		document.addEventListener("selectionchange", onSelectionChange);
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [onAskAbout]);

	const askAboutNow = useCallback(() => {
		const pending = askAbout;
		if (!pending) return;
		onAskAbout?.(pending.text, current);
		setAskAbout(null);
		window.getSelection()?.removeAllRanges();
	}, [askAbout, current, onAskAbout]);

	const toolbar = (
		<>
				{!compact && <Link href={back} aria-label="Back to subject" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeftIcon className="size-3.5" />Back</Link>}
				{compact ? <span className="min-w-0 flex-1" /> : <h1 className="min-w-0 flex-1 truncate font-title text-base tracking-tight" title={material?.fileName}>{material?.fileName ?? "Reader"}</h1>}
				{material?.meta?.source === "planner" && <span data-testid="reader-planner-note" className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">From Planner · {material.meta.finished === false ? "Unfinished" : "Finished"} · Edit in Planner</span>}
				{!shownError && (
					<div className="flex shrink-0 items-center gap-2 text-xs">
						<label className="flex items-center gap-1 tabular-nums">
							<input
								aria-label="Page number"
								data-testid="reader-page-input"
								type="number"
								min={1}
								max={total || undefined}
								value={pageInput}
								onChange={(e) => setPageInput(e.target.value)}
								onBlur={commitPage}
								onKeyDown={(e) => { if (e.key === "Enter") commitPage(); }}
								className="w-12 rounded border border-border bg-background px-1 py-0.5 text-center tabular-nums"
							/>
							<span className="text-muted-foreground">/ {total || "—"}</span>
						</label>
						{ready && !isText && (
							<>
								<button type="button" aria-label="Zoom out" data-testid="reader-zoom-out" onClick={() => zoomTo(previousZoomStep(scaleRef.current))} className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><MinusIcon className="size-3.5" /></button>
								<button type="button" aria-label="Zoom in" data-testid="reader-zoom-in" onClick={() => zoomTo(nextZoomStep(scaleRef.current))} className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><PlusIcon className="size-3.5" /></button>
								<div ref={zoomMenuRef} className="relative shrink-0">
									<button
										type="button"
										aria-label="Zoom level"
										aria-haspopup="menu"
										aria-expanded={zoomMenuOpen}
										data-testid="reader-zoom-menu"
										onClick={() => setZoomMenuOpen((open) => !open)}
										className="min-w-12 rounded border border-border px-1.5 py-1 text-center tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground"
									>
										{zoomPercent(scale)}%
									</button>
									{zoomMenuOpen && (
										<div role="menu" aria-label="Zoom presets" data-testid="reader-zoom-menu-list" className="absolute right-0 top-full z-20 mt-1 max-h-72 w-28 overflow-y-auto rounded-md border border-border bg-card p-1 shadow-lg">
											<button type="button" role="menuitem" data-testid="reader-zoom-fit-width" onClick={() => { fitWidth(); setZoomMenuOpen(false); }} className="block w-full rounded px-2 py-1 text-left hover:bg-accent">Fit width</button>
											<button type="button" role="menuitem" data-testid="reader-zoom-fit-page" onClick={() => { fitPage(); setZoomMenuOpen(false); }} className="block w-full rounded px-2 py-1 text-left hover:bg-accent">Fit page</button>
											<div className="my-1 border-t border-border" />
											{ZOOM_STEPS.map((step) => (
												<button
													key={step}
													type="button"
													role="menuitem"
													data-testid={`reader-zoom-${zoomPercent(step)}`}
													onClick={() => { zoomTo(step); setZoomMenuOpen(false); }}
													className={`block w-full rounded px-2 py-1 text-left tabular-nums hover:bg-accent ${step === scale ? "text-primary" : ""}`}
												>
													{zoomPercent(step)}%
												</button>
											))}
										</div>
									)}
								</div>
								<button type="button" data-testid="reader-fit-width" onClick={fitWidth} className="rounded border border-border px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">Fit width</button>
								<button type="button" data-testid="reader-fit-page" onClick={fitPage} className="rounded border border-border px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">Fit page</button>
								{showSnip && (
									<>
										<button type="button" aria-label="Snip page into chat" title="Snip into chat" data-testid="reader-snip" onClick={startSnip}
											className="h-7 rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
											<ScissorsIcon className="size-3.5" aria-hidden />
										</button>
										{snipError && <span role="alert" className="text-xs text-muted-foreground">{snipError}</span>}
									</>
								)}
							</>
						)}
						<label className="flex items-center gap-1 rounded border border-border px-2">
							<SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
							<input
								ref={searchBox}
								aria-label="Search pages"
								data-testid="reader-search"
								value={searchQuery}
								onChange={(e) => { setSearchQuery(e.target.value); setSearched(false); setSearchMatches([]); setSearchError(""); lastQuery.current = ""; }}
								onKeyDown={(e) => { if (e.key === "Enter") void runSearch(); }}
								placeholder="Search"
								className={`${compact ? "h-6 w-20" : "h-8 w-28"} bg-transparent text-xs outline-none placeholder:text-muted-foreground`}
							/>
						</label>
						{searchError && <span role="alert" className="text-xs text-destructive" data-testid="reader-search-error">{searchError}</span>}
						{/* T176: keep the last real result count on screen; no
						    "Searching…" while a new query runs. */}
						{searched && (searching && searchMatches.length === 0 ? null : <span className="tabular-nums text-muted-foreground" data-testid="reader-search-results">{`${searchMatches.length ? searchIndex + 1 : 0} of ${searchMatches.length} pages`}</span>)}
						<button type="button" aria-label={railOpen ? "Hide thumbnails" : "Show thumbnails"} data-testid="reader-toggle-thumbnails" onClick={() => setRailOpen((open) => !open)} className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><PanelLeftIcon className="size-3.5" /></button>
					</div>
				)}
		</>
	);

	return (
		<div ref={rootEl} tabIndex={compact ? -1 : undefined} className={`flex min-w-0 flex-col overflow-hidden bg-background outline-none ${compact ? "h-full min-h-0" : "h-dvh"}`} data-testid="pdf-reader">
			{compact ? <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-border px-2 py-1">{toolbar}</div> : <TopBar>{toolbar}</TopBar>}

			{shownError ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm">
					<p className="text-muted-foreground">{shownError}</p>
					<Link href={back} className="rounded-md border border-border px-3 py-1.5 hover:bg-accent">Back</Link>
				</div>
			) : noPages ? (
				<div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">This file has no pages.</div>
			) : !ready ? (
				// T176: an instant page shell, never a loading line. The PDF is
				// decoded locally; the page canvas appears as soon as it exists.
				<div className="flex min-h-0 flex-1" data-testid="reader-page-shell" />
			) : (
				<div className="flex min-h-0 flex-1">
					{railOpen && (
						<aside ref={setRailEl} aria-label="Page thumbnails" data-testid="reader-thumbnails" className="w-[150px] shrink-0 overflow-y-auto border-r border-border bg-card p-2">
							<ul className="flex flex-col items-center gap-2">
								{Array.from({ length: total }, (_, i) => i + 1).map((n) => {
									const size = sizes[n - 1];
									const height = size ? Math.round(thumbWidth * size.height / size.width) : 90;
									return (
										<li key={n}>
											<button
												type="button"
												aria-label={`Go to page ${n}`}
												aria-current={current === n ? "page" : undefined}
												onClick={() => goToPage(n)}
												className={`flex flex-col items-center gap-1 rounded border p-1 text-[11px] tabular-nums ${current === n ? "border-primary bg-accent" : "border-transparent text-muted-foreground hover:bg-accent"}`}
											>
												{!isText && doc && size
													? <Thumbnail doc={doc} page={n} width={thumbWidth} height={height} root={railEl} />
													: <span className="flex h-16 w-[130px] items-center justify-center rounded-sm border border-border bg-background">{n}</span>}
												<span>{n}</span>
											</button>
										</li>
									);
								})}
							</ul>
						</aside>
					)}
					<div ref={scrollBox} onScroll={onScroll} onMouseUp={onPagesMouseUp} data-testid="reader-pages" data-swipe-x="reader-pages"
						className="relative min-w-0 flex-1 touch-pan-y overflow-auto overscroll-contain overscroll-x-contain">
						<div className={`flex min-h-full min-w-max flex-col items-center gap-4 ${compact ? "px-2 py-2" : "px-4 py-4"}`}>
							{Array.from({ length: total }, (_, i) => i + 1).map((n) => {
								const size = sizes[n - 1];
								const shown = rendered.has(n);
								return (
									<div key={n} data-page={n} className="relative flex w-full justify-center" aria-label={`Page ${n}`}>
										{isText ? (
											<div className="w-full max-w-[760px] border border-border bg-card px-5 py-5 shadow-sm">
												{shown ? <TextPage materialId={materialId} subjectId={material?.scope.subjectId ?? ""} fileName={material?.fileName ?? ""} page={n} cache={textCache.current} onText={rememberText} /> : <div className="h-24" />}
											</div>
										) : (
											<div className="w-fit max-w-none overflow-hidden rounded-sm border border-border bg-card shadow-sm">
												{shown && lib && doc && size
													? <PdfPage lib={lib} doc={doc} page={n} size={size} scale={scale} dpr={dpr} active />
													: <div style={{ width: size ? Math.max(1, size.width * scale) : 320, height: size ? Math.max(1, size.height * scale) : 440 }} className="flex items-center justify-center bg-white text-xs text-muted-foreground">{n}</div>}
											</div>
										)}
										<span className="sr-only">Page {n}</span>
									</div>
								);
							})}
						</div>
						{askAbout && (
							<button
								type="button"
								data-testid="reader-ask-about"
								onPointerDown={(event) => event.preventDefault()}
								onClick={askAboutNow}
								className="absolute z-30 whitespace-nowrap text-xs"
								style={{
									top: askAbout.top,
									left: askAbout.left,
									transform: "translate(-50%, -100%)",
									padding: "4px 8px",
									borderRadius: 6,
									background: "var(--color-popover)",
									color: "var(--color-foreground)",
									boxShadow: "0 4px 12px rgb(0 0 0 / .25)",
								}}
							>
								Ask about this
							</button>
						)}
					</div>
				</div>
			)}
			{snipSource && <ScreenCropOverlay
				src={snipSource.src}
				title="Select a region to ask about"
				imageAlt="Selected PDF page"
				hint="Drag to select a region — Enter to attach, Esc to cancel."
				confirmLabel="Attach to chat"
				onCancel={() => setSnipSource(null)}
				onConfirm={confirmSnip}
			/>}
		</div>
	);
}
