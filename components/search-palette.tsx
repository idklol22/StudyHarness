"use client";

/**
 * 01-T83 — the one global search-and-ask palette. Ctrl/Cmd+K (registry action)
 * or the Today header search box dispatch a window event; this component is
 * mounted once in the root layout and answers it. One debounced GET feeds a
 * pure ranking/grouping module; results are Files / Ideas / Chats / Do, and
 * Enter jumps into a reader, a chat or a fresh question.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
	ArrowDown, ArrowUp, CornerDownLeft, FileText, GraduationCap, Lightbulb, MessageSquare, Search, Sparkles,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import {
	EMPTY_PALETTE_SECTIONS,
	PALETTE_QUERY_MAX,
	buildPaletteCorpus,
	flattenPalette,
	groupPaletteResults,
	kbdEventForAction,
	movePaletteCursor,
	paletteActions,
	type ChatListItem,
	type Library,
	type PaletteAction,
	type PaletteHit,
	type PaletteRow,
	type PaletteSections,
} from "@/src/core";
import { CHATS_SNAPSHOT_KEY, readLocalSnapshot } from "@/lib/local-snapshot";
import { readSnapshot, writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";

const OPEN_EVENT = kbdEventForAction("open-search-palette");
const DEBOUNCE_MS = 120;

/** Open the one mounted palette from any surface (Today's search box, tests). */
export function openSearchPalette(): void {
	window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

const KBD_CLASS = "rounded border border-border px-1.5 py-0.5 font-ui text-[11px] text-muted-foreground";

/** Truncate a query for the request URL without splitting a surrogate
 *  pair. A lone half of an emoji makes `encodeURIComponent` throw a
 *  URIError inside the debounce timer, where nothing catches it. */
export function paletteRequestQuery(query: string, max: number): string {
	if (query.length <= max) return query;
	let end = max;
	const last = query.charCodeAt(end - 1);
	if (last >= 0xD800 && last <= 0xDBFF) end -= 1;
	return query.slice(0, end);
}

function rowIcon(row: PaletteRow) {
	if (row.kind === "file") return <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
	if (row.kind === "idea") return <Lightbulb aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
	if (row.kind === "subject") return <GraduationCap aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
	if (row.kind === "chat") return <MessageSquare aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
	return <Sparkles aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
	return (
		<div className="px-3 py-1.5 text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
			{children}
		</div>
	);
}

export function SearchPalette() {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [q, setQ] = useState("");
	const [sections, setSections] = useState<PaletteSections>(EMPTY_PALETTE_SECTIONS);
	const [failed, setFailed] = useState(false);
	const [selected, setSelected] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const requestRef = useRef(0);

	const query = q.trim();
	// T176: the first result frame is computed synchronously from data already
	// on the device — the shared library snapshot + the sidebar's chat list.
	const cachedLibrary = useSnapshot<Library>("library");
	const cachedChats = useMemo(() => readLocalSnapshot<ChatListItem[]>(CHATS_SNAPSHOT_KEY) ?? [], []);
	const localSections = useMemo<PaletteSections>(() => {
		if (!query) return EMPTY_PALETTE_SECTIONS;
		const library = cachedLibrary ?? { subjects: [], topics: [], materials: [] };
		return {
			...groupPaletteResults(query, buildPaletteCorpus(library, cachedChats, query)),
			do: paletteActions(query),
		};
	}, [cachedChats, cachedLibrary, query]);
	const rows = useMemo(() => flattenPalette(sections), [sections]);
	const activeRow: PaletteRow | undefined = rows[selected];
	const hasHits = sections.files.length + sections.ideas.length + sections.chats.length + sections.subjects.length > 0;

	// The one open seam (registry keyboard event or Today's search box).
	useEffect(() => {
		const onOpen = () => {
			requestRef.current += 1; // invalidate any in-flight request from a previous open
			setQ("");
			setSections(EMPTY_PALETTE_SECTIONS);
			setFailed(false);
			setSelected(0);
			setOpen(true);
		};
		window.addEventListener(OPEN_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_EVENT, onOpen);
	}, []);

	// Type → local/cached rows on the SAME frame → 120 ms debounce → one quiet
	// GET. Stale responses are ignored by id and by AbortController; a failed
	// request keeps the last good rows. No skeleton, ever (owner rule).
	useEffect(() => {
		const id = ++requestRef.current;
		// The row set is replaced synchronously below; an index from the
		// previous (longer) set would be out of range and Enter would fall
		// through to "Ask" instead of opening the highlighted row.
		setSelected(0);
		if (!query) {
			setSections(EMPTY_PALETTE_SECTIONS);
			setFailed(false);
			return;
		}
		const controller = new AbortController();
		setSections(readSnapshot<PaletteSections>(`search:${query}`) ?? localSections);
		setFailed(false);
		const timer = window.setTimeout(() => {
			fetch(`/api/search?q=${encodeURIComponent(paletteRequestQuery(query, PALETTE_QUERY_MAX))}`, {
				cache: "no-store",
				signal: controller.signal,
			})
				.then(async (response) => {
					if (!response.ok) throw new Error(`Search failed (${response.status}).`);
					return (await response.json()) as { q: string; sections: PaletteSections };
				})
				.then((data) => {
					if (requestRef.current !== id) return;
					writeSnapshot(`search:${query}`, data.sections);
					setSections(data.sections);
					setFailed(false);
					setSelected(0);
				})
				.catch(() => {
					if (requestRef.current !== id || controller.signal.aborted) return;
					setFailed(true); // keep the local rows already on screen
					setSections((current) => ({ ...current, do: paletteActions(query) }));
					setSelected(0);
				});
		}, DEBOUNCE_MS);
		return () => { window.clearTimeout(timer); controller.abort(); };
	}, [localSections, query]);

	// Selected row follows the cursor into view (body scroll only).
	useEffect(() => {
		if (selected < 0) return;
		bodyRef.current
			?.querySelector<HTMLElement>(`[data-palette-row="${selected}"]`)
			?.scrollIntoView({ block: "nearest" });
	}, [selected, sections]);

	const close = useCallback(() => setOpen(false), []);

	const createAndOpen = useCallback(async (title: string, prompt: string) => {
		try {
			const response = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title }),
			});
			if (!response.ok) return;
			const created = (await response.json()) as { id?: string };
			if (!created.id) return;
			router.push(`/chat/${created.id}?prompt=${encodeURIComponent(prompt)}`);
		} catch {
			// Palette is already closed; no chat to navigate to.
		}
	}, [router]);

	const activate = useCallback((row: PaletteRow | undefined) => {
		close(); // every activation closes the palette first
		if (!row || row.kind !== "action") {
			if (row) router.push(row.href); // a hit row just opens its URL
			else if (query) void createAndOpen(query, query); // Enter with no rows = Ask
			return;
		}
		if (row.id === "map") {
			if (row.href) router.push(row.href);
			return;
		}
		if (!query) return;
		const title = row.id === "ask" ? (row.prompt ?? query) : row.title;
		const prompt = row.prompt ?? query;
		void createAndOpen(title, prompt);
	}, [close, createAndOpen, query, router]);

	const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
		// A confirming Enter / candidate arrow belongs to the IME, not to the
		// palette's row walk.
		// Some IMEs confirm with keyCode 229 while reporting isComposing=false;
		// the app's shared composing helper checks both signals too.
		if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault(); // arrows walk rows, never the text caret
			event.stopPropagation();
			setSelected((current) => movePaletteCursor(rows, current, event.key === "ArrowDown" ? 1 : -1));
		} else if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			activate(activeRow);
		}
		// Esc is owned by HostDialog's interaction layer.
	}, [activate, activeRow, rows]);

	const renderRow = (row: PaletteRow, index: number) => {
		const isSelected = index === selected;
		const isAction = row.kind === "action";
		return (
			<button
				key={`${row.kind}:${row.id}:${index}`}
				type="button"
				data-palette-row={index}
				data-testid="search-palette-row"
				onMouseEnter={() => setSelected(index)}
				onClick={() => activate(row)}
				className={`flex h-[38px] w-full items-center gap-2.5 rounded-md px-3 text-left text-[13px] cursor-pointer ${
					isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent"
				}`}
			>
				{rowIcon(row)}
				<span className="min-w-0 flex-1 truncate">{row.title}</span>
				{!isAction && (
					<span className="hidden min-w-0 max-w-[45%] truncate text-[11px] text-muted-foreground min-[520px]:block">
						{(row as PaletteHit).subtitle}
					</span>
				)}
				<kbd className={`hidden shrink-0 min-[520px]:inline-block ${KBD_CLASS}`}>
					{isAction ? "Enter" : "Open"}
				</kbd>
			</button>
		);
	};

	let rowIndex = 0; // one continuous cursor across the four sections
	const nextRow = (row: PaletteHit | PaletteAction) => renderRow(row, rowIndex++);

	return (
		<HostDialog
			open={open}
			onClose={() => { close(); return "closed"; }}
			aria-label="Search and ask"
			initialFocusRef={inputRef}
			backdropProps={{
				"data-testid": "search-palette",
				className: "fixed inset-0 z-50 flex items-start justify-center bg-background/80",
			}}
			frame={
				<div
					onClick={(event) => event.stopPropagation()}
					onKeyDown={onKeyDown}
					className="mt-[12vh] w-[640px] max-w-[calc(100vw-32px)] overflow-hidden rounded-md border border-border bg-card shadow-xl"
				/>
			}
		>
			<header className="flex h-[52px] items-center gap-2 px-4">
				<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				<input
					ref={inputRef}
					value={q}
					onChange={(event) => setQ(event.target.value)}
					type="text"
					aria-label="Search, or ask about your material"
					placeholder="Search, or ask about your material"
					className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
				/>
				<kbd className={KBD_CLASS}>Esc</kbd>
			</header>

			<div ref={bodyRef} className="max-h-[min(60vh,520px)] overflow-y-auto p-2">
				{/* T176: rows (or the honest empty copy) on every frame. */}
				<>
						{sections.files.length > 0 && (
							<section>
								<SectionLabel>Files</SectionLabel>
								{sections.files.map(nextRow)}
							</section>
						)}
						{sections.ideas.length > 0 && (
							<section>
								<SectionLabel>Ideas</SectionLabel>
								{sections.ideas.map(nextRow)}
							</section>
						)}
						{sections.chats.length > 0 && (
							<section>
								<SectionLabel>Chats</SectionLabel>
								{sections.chats.map(nextRow)}
							</section>
						)}
						{sections.subjects.length > 0 && (
							<section>
								<SectionLabel>Subjects</SectionLabel>
								{sections.subjects.map(nextRow)}
							</section>
						)}
						{failed && !hasHits && query && (
							<p className="py-2 text-center text-[12px] text-muted-foreground">Search is unavailable.</p>
						)}
						{!failed && !hasHits && query && (
							<p className="py-2 text-center text-[12px] text-muted-foreground">
								Nothing found. Press Enter to ask.
							</p>
						)}
						{sections.do.length > 0 && (
							<section>
								<SectionLabel>Do</SectionLabel>
								{sections.do.map(nextRow)}
							</section>
						)}
				</>
			</div>

			<footer className="flex h-9 items-center gap-3 border-t border-border px-4 text-[11px] text-muted-foreground">
				<span className="flex items-center gap-1"><kbd className={KBD_CLASS}>↑↓</kbd> move</span>
				<span className="flex items-center gap-1"><kbd className={KBD_CLASS}>Enter</kbd> open</span>
				<span className="flex items-center gap-1"><kbd className={KBD_CLASS}>Esc</kbd> close</span>
			</footer>
		</HostDialog>
	);
}
