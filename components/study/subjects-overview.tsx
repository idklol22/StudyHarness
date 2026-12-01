"use client";

/**
 * T77 — /subjects: a subject-only left panel beside the whole knowledge graph.
 * The connected container owns the library/progress fetches and the two persisted
 * preferences. The presentational view takes the graph as a slot, so it can be
 * static-rendered (no router, no WebGL, no browser) like the other UI views.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { EllipsisIcon, EyeIcon, EyeOffIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useServerEvent } from "@/components/server-events";
import { cn } from "@/lib/utils";
import { subjectColor, type Library, type MaterialProgress } from "@/src/core";
import { formatSubjectFileMeta, subjectFileTotals } from "@/src/core";
import { subjectActivation } from "@/src/core/graph-3d-focus.ts";
import { searchSubjects } from "@/src/core/study/subject-search.ts";
import { isHiddenInMap } from "@/src/core/study/model.ts";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
/** T166: only the selected graph view is downloaded; the 3D and 2D map
 *  stacks are mutually exclusive and both are heavy. */
import { useSnapshot } from "@/src/lib/use-snapshot";
/** T176: a chunk-loading graph slot paints cached content (or an honest empty
 *  slot), never a blank spinner/skeleton frame. */
function MapSlotFallback() {
	const cached = useSnapshot<Library>("library");
	const count = cached?.subjects.length ?? 0;
	return (
		<div className="flex h-full w-full items-center justify-center" data-testid="subjects-map-fallback">
			{count > 0 && <span className="text-xs text-muted-foreground">{count} subject{count === 1 ? "" : "s"} in your map</span>}
		</div>
	);
}
const Knowledge3D = dynamic(() => import("./knowledge-3d").then((mod) => mod.Knowledge3D), { ssr: false, loading: MapSlotFallback });
import { InlineAdd, useLibrary } from "./subject-panel";
import { subjectColorCss } from "./subject-color";
const SubjectMap = dynamic(() => import("./subject-map").then((mod) => mod.SubjectMap), { ssr: false, loading: MapSlotFallback });

const PANEL_KEY = "lh:subjects.panel-collapsed.v1";
const VIEW_KEY = "lh.subjects.graph-view.v1";
const NARROW = 720;
/** Review 02-T77: this page has no chat composer below the graph, so an empty
 *  graph points at the panel's + (unlike Home's "Start a chat below" copy). */
const GRAPH_EMPTY_COPY = "Nothing here yet. Add a subject with the + button in the panel on the left: subjects, their topics and key ideas grow here.";
type GraphView = "2d" | "3d";

/** T180: creating a subject returns the new library in the POST response.
 *  Applying that payload directly is what makes the row appear even when a
 *  separate library refresh fails or answers from a stale snapshot. Exported
 *  so the contract can be pinned without mounting Next's router/browser hooks. */
export type CreateSubjectResult = { ok: true; library: Library } | { ok: false; error: string };

export async function postCreateSubject(name: string, fetcher: typeof fetch = fetch): Promise<CreateSubjectResult> {
	try {
		const response = await fetcher("/api/study/library", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "create-subject", name }),
		});
		const data = await response.json() as { library?: Library; error?: string };
		if (!response.ok || !data.library) return { ok: false, error: data.error ?? "Could not add the subject." };
		return { ok: true, library: data.library };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : "Could not reach the app." };
	}
}

const GHOST =
	"lh-no-drag flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export async function postSubjectAction(body: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<CreateSubjectResult> {
	try {
		const response = await fetcher("/api/study/library", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
		const data = await response.json() as { library?: Library; error?: string };
		if (!response.ok || !data.library) return { ok: false, error: data.error ?? "That did not work." };
		return { ok: true, library: data.library };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : "Could not reach the app." };
	}
}

export interface SubjectsOverviewViewProps {
	library: Library;
	/** False until the first payload lands: the initial empty library is not "no subjects". */
	libraryLoaded: boolean;
	/** Per-subject progress keyed by subject id; a failed subject contributes []. */
	progress: Readonly<Record<string, readonly MaterialProgress[]>>;
	pathname: string;
	collapsed: boolean;
	/** Width transitions are gated on mount so there is no hydration flash. */
	mounted: boolean;
	narrow: boolean;
	view: GraphView;
	adding: boolean;
	/** A failed create keeps the draft open and explains why. */
	error?: string;
	/** The live graph is a slot (3D / 2D / a stub in static tests). */
	graph: ReactNode;
	onTogglePanel: () => void;
	onSelectView: (view: GraphView) => void;
	onAddSubject: () => void;
	onCancelAdd: () => void;
	onCreateSubject: (name: string) => void;
	/** 3D view: the subject currently framed by a first click (null = none). */
	focusedSubjectId?: string | null;
	/** 3D view: a first click frames the subject; a second click of the same one opens it. */
	onSubjectActivate?: (id: string) => void;
	/** 3D view: double-click opens the subject page straight away. */
	onSubjectOpen?: (id: string) => void;
	/** T184: the search field (filters instantly; Enter opens the first hit, Esc clears). */
	query?: string;
	onQueryChange?: (query: string) => void;
	onOpenFirst?: (id: string) => void;
	searchInputRef?: React.Ref<HTMLInputElement>;
	/** T184: hide/unhide a subject on the 3D map. */
	onToggleHidden?: (id: string, hidden: boolean) => void;
	/** T184: view-only reveal of hidden subjects on the map. */
	showHidden?: boolean;
	onShowHiddenChange?: (show: boolean) => void;
}

/** T184: "Show hidden (n)" control on the map; null when nothing is hidden. */
export function ShowHiddenControl({ count, showing, onChange }: { count: number; showing: boolean; onChange: (show: boolean) => void }) {
	if (count <= 0) return null;
	return (
		<button
			type="button"
			data-testid="show-hidden"
			aria-pressed={showing}
			onClick={() => onChange(!showing)}
			className="lh-no-drag absolute right-3 top-3 z-10 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			{showing ? <EyeOffIcon className="size-3.5" aria-hidden="true" /> : <EyeIcon className="size-3.5" aria-hidden="true" />}
			{showing ? "Hide hidden" : `Show hidden (${count})`}
		</button>
	);
}

/** The pure markup: one subject row per subject, no topics or chats nested here. */
export function SubjectsOverviewView({
	library,
	libraryLoaded,
	progress,
	pathname,
	collapsed,
	mounted,
	narrow,
	view,
	adding,
	error = "",
	graph,
	onTogglePanel,
	onSelectView,
	onAddSubject,
	onCancelAdd,
	onCreateSubject,
	focusedSubjectId,
	onSubjectActivate,
	onSubjectOpen,
	query = "",
	onQueryChange,
	onOpenFirst,
	searchInputRef,
	onToggleHidden,
	showHidden = false,
	onShowHiddenChange,
}: SubjectsOverviewViewProps) {
	const [menuId, setMenuId] = useState<string | null>(null);
	const hits = searchSubjects(library, query);
	const searching = query.trim().length > 0;
	const hiddenCount = library.subjects.filter(isHiddenInMap).length;
	return (
		<div
			data-testid="subjects-overview"
			className={cn("flex h-dvh min-w-0 bg-background text-foreground", narrow && "relative")}
		>
			<aside
				data-testid="subjects-panel"
				className={cn(
					"lh-no-drag shrink-0 overflow-hidden border-r border-border",
					collapsed ? "w-0 border-r-0" : "w-[244px]",
					narrow && !collapsed && "absolute left-0 top-0 z-20 h-full w-[244px] bg-background",
					mounted && "transition-[width] duration-200",
				)}
			>
				{/* Fixed inner width: the text never reflows while the wrapper animates. */}
				<div className="flex h-full w-[244px] flex-col">
					<header className="flex h-10 shrink-0 items-center gap-1 px-2.5">
						<h2 className="text-[11px] font-medium uppercase tracking-[.12em] text-muted-foreground">
							Subjects
						</h2>
						<button
							type="button"
							aria-label="New subject"
							title="New subject"
							onClick={onAddSubject}
							className={GHOST}
						>
							<PlusIcon className="size-3.5" aria-hidden="true" />
						</button>
						<button
							type="button"
							aria-label="Collapse panel"
							title="Collapse panel"
							onClick={onTogglePanel}
							className={cn(GHOST, "ml-auto")}
						>
							<PanelLeftCloseIcon className="size-3.5" aria-hidden="true" />
						</button>
					</header>

					{adding && (
						<InlineAdd placeholder="New subject name" onCancel={onCancelAdd} onAdd={onCreateSubject} />
					)}
					{error && <p role="alert" className="mx-2.5 mt-1 text-[11px] text-destructive">{error}</p>}

					<div className="lh-no-drag relative mx-2.5 mb-1 shrink-0">
						<SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
						<input
							ref={searchInputRef}
							type="search"
							data-testid="subjects-search"
							aria-label="Search subjects"
							placeholder="Search subjects (/)"
							value={query}
							onChange={(e) => onQueryChange?.(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") { e.preventDefault(); onQueryChange?.(""); }
								else if (e.key === "Enter" && searching && hits[0]) { e.preventDefault(); onOpenFirst?.(hits[0].subject.id); }
							}}
							className="lh-no-drag h-8 w-full rounded-md border border-border bg-transparent pl-7 pr-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
						/>
					</div>

					<div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-1">
						{/* Owner rule: never a loading state. The prerendered HTML
						    cannot know the library yet, so it paints the same honest
						    empty state the snapshot/first API answer replaces. */}
						{library.subjects.length === 0 && !adding && (
							<p
								role="status"
								data-testid="subjects-empty"
								className="px-0.5 py-2 text-xs text-muted-foreground"
							>
								No subjects yet — add one with +.
							</p>
						)}
						{searching && hits.length === 0 && (
							<p role="status" data-testid="subjects-no-match" className="px-0.5 py-2 text-xs text-muted-foreground">No subject matches.</p>
						)}
						{hits.map((hit) => {
							const s = hit.subject;
							const hidden = isHiddenInMap(s);
							const active = pathname === `/subjects/${s.id}`;
							const focused = view === "3d" && focusedSubjectId === s.id;
							const totals = subjectFileTotals(
								library.materials.filter((m) => m.scope.subjectId === s.id),
								progress[s.id] ?? [],
							);
							return (
								<div key={s.id} className="lh-no-drag group relative" onContextMenu={(e) => { e.preventDefault(); setMenuId(s.id); }}>
								<Link
									href={`/subjects/${s.id}`}
									aria-current={active ? "page" : undefined}
									data-testid={`subject-row-${s.id}`}
									data-focused={focused ? "true" : undefined}
									onClick={view === "3d" ? (e) => { e.preventDefault(); onSubjectActivate?.(s.id); } : undefined}
									onKeyDown={view === "3d" ? (e) => { if (e.key === "Enter") { e.preventDefault(); onSubjectActivate?.(s.id); } } : undefined}
									onDoubleClick={view === "3d" ? (e) => { e.preventDefault(); onSubjectOpen?.(s.id); } : undefined}
									className={cn(
										"lh-no-drag flex min-h-11 items-center gap-2 rounded-lg px-2.5 py-2 pr-8",
										hidden && "opacity-60",
										focused ? "bg-accent text-foreground" : active ? "bg-accent text-foreground" : "hover:bg-accent/60",
									)}
								>
									<span
										aria-hidden="true"
										className="size-[9px] shrink-0 rounded-full"
										style={{ background: subjectColorCss(subjectColor(library.subjects, s.id)) }}
									/>
									<span className="min-w-0 flex-1">
										<span className="flex min-w-0 items-center gap-1.5">
											<span className="min-w-0 truncate text-sm font-semibold leading-5">{s.name}</span>
											{hidden && <span data-testid={`subject-hidden-${s.id}`} className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">hidden</span>}
											{focused && <span className="shrink-0 text-[11px] text-muted-foreground">Click again to open</span>}
										</span>
										{s.instructor && <span data-testid={`subject-instructor-${s.id}`} className="block truncate text-xs text-muted-foreground">{s.instructor}</span>}
										{searching && hit.match.snippet && <span data-testid={`subject-match-${s.id}`} className="block truncate text-[11px] text-primary">{hit.match.snippet}</span>}
										<span className="block truncate text-xs text-muted-foreground">
											{formatSubjectFileMeta(totals)}
										</span>
									</span>
								</Link>
								<button
									type="button"
									aria-label={`Actions for ${s.name}`}
									data-testid={`subject-menu-${s.id}`}
									onClick={() => setMenuId(menuId === s.id ? null : s.id)}
									className={cn(GHOST, "absolute right-1 top-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100", menuId === s.id && "opacity-100")}
								>
									<EllipsisIcon className="size-3.5" aria-hidden="true" />
								</button>
								{menuId === s.id && (
									<div role="menu" className="lh-no-drag absolute right-1 top-9 z-30 w-40 rounded-lg border bg-card p-1 text-xs shadow-lg">
										<button
											type="button"
											role="menuitem"
											data-testid={`subject-toggle-hidden-${s.id}`}
											onClick={() => { setMenuId(null); onToggleHidden?.(s.id, !hidden); }}
											className="lh-no-drag flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-accent"
										>
											{hidden ? <EyeIcon className="size-3.5" aria-hidden="true" /> : <EyeOffIcon className="size-3.5" aria-hidden="true" />}
											{hidden ? "Unhide" : "Hide from map"}
										</button>
									</div>
								)}
								</div>
							);
						})}
					</div>
				</div>
			</aside>

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="lh-wco-gutter flex h-[60px] shrink-0 items-center gap-2 border-b border-border px-4">
					{collapsed && (
						<button
							type="button"
							aria-label="Show subjects"
							title="Show subjects"
							onClick={onTogglePanel}
							className={GHOST}
						>
							<PanelLeftOpenIcon className="size-3.5" aria-hidden="true" />
						</button>
					)}
					<h1 className="text-[19px] font-semibold leading-none">All subjects</h1>
					<div role="group" aria-label="View" className="lh-no-drag ml-auto flex items-center gap-0.5 rounded-md border border-border p-0.5">
						{(["2d", "3d"] as const).map((value) => (
							<button
								key={value}
								type="button"
								aria-pressed={view === value}
								title={`${value.toUpperCase()} view`}
								onClick={() => onSelectView(value)}
								className={cn(
									"flex size-6 items-center justify-center rounded text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
									view === value
										? "bg-primary text-primary-foreground"
										: "text-muted-foreground hover:bg-accent",
								)}
							>
								{value.toUpperCase()}
							</button>
						))}
					</div>
				</header>
				<div data-testid="subjects-graph-panel" className="flex-1 min-h-0 m-3 relative overflow-hidden rounded-lg border border-border bg-card">
					{graph}
					{view === "3d" && <ShowHiddenControl count={hiddenCount} showing={showHidden} onChange={(show) => onShowHiddenChange?.(show)} />}
					{libraryLoaded && library.subjects.length === 0 && (
						<div className="absolute inset-0 z-10 flex items-center justify-center px-6 text-center text-sm text-muted-foreground" data-testid="subjects-graph-empty">
							<p className="max-w-lg rounded-lg px-4 py-3">{GRAPH_EMPTY_COPY}</p>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

/** The connected page: library + per-subject progress, persisted panel/view preferences. */
export function SubjectsOverview() {
	const pathname = usePathname();
	const router = useRouter();
	const { library, refresh } = useLibrary();
	// useLibrary swaps its initial emptyLibrary() object on the first payload; identity is
	// the honest "loaded" signal (an empty library is a valid, loaded answer).
	const initialLibrary = useRef(library);
	const libraryLoaded = library !== initialLibrary.current;
	const [progress, setProgress] = useState<Record<string, readonly MaterialProgress[]>>({});
	const [collapsed, setCollapsed] = useState(false); // server renders expanded
	const [view, setView] = useState<GraphView>("3d");
	const [mounted, setMounted] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [adding, setAdding] = useState(false);
	/** T110: the subject focused by the first click (list row or 3D hub). A second
	 *  click of the same subject, or double-click / Enter again, opens its page. */
	const [focusedSubjectId, setFocusedSubjectId] = useState<string | null>(null);
	/** Monotonic token: every new focus (including re-focusing the same id after a clear)
	 *  gets a distinct value so the renderer's effect always runs. */
	const [focusToken, setFocusToken] = useState(0);
	/** A row double-click fires two click events before dblclick: the second click can open
	 *  the subject already, so both entry points share one 350ms guard (as the renderer does). */
	const lastRowOpenAt = useRef(0);
	const openSubject = useCallback((id: string) => {
		const now = performance.now();
		if (now - lastRowOpenAt.current < 350) return;
		lastRowOpenAt.current = now;
		router.push(`/subjects/${id}`);
	}, [router]);

	const onSubjectActivate = useCallback((id: string) => {
		// One decision for rows, hubs and hub labels: frame a different/first subject,
		// open this one only when it is still the focused subject.
		if (subjectActivation(focusedSubjectId, id, false) === "open") { openSubject(id); return; }
		setFocusedSubjectId(id);
		setFocusToken((n) => n + 1);
	}, [focusedSubjectId, openSubject]);
	const onSubjectOpen = useCallback((id: string) => {
		if (subjectActivation(focusedSubjectId, id, true) === "open") openSubject(id);
	}, [focusedSubjectId, openSubject]);
	/** The renderer syncs focus back: a hub click sets the subject, stage click/Escape clears it. */
	const onFocusChange = useCallback((id: string | null) => { setFocusedSubjectId(id); }, []);

	useEffect(() => {
		setMounted(true);
		const isNarrow = window.innerWidth < NARROW;
		setNarrow(isNarrow);
		try {
			setCollapsed(isNarrow || localStorage.getItem(PANEL_KEY) === "1");
			const savedView = localStorage.getItem(VIEW_KEY);
			if (savedView === "2d" || savedView === "3d") setView(savedView);
		} catch { /* best-effort preferences */ }
		const onResize = () => setNarrow(window.innerWidth < NARROW);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	// A source change invalidates the library; useLibrary's refresh replaces the object,
	// which in turn re-runs the progress fetch below.
	useServerEvent("sources-changed", refresh);

	useEffect(() => {
		if (!libraryLoaded) return;
		let cancelled = false;
		const ids = library.subjects.map((s) => s.id);
		void Promise.all(
			ids.map(async (id): Promise<[string, readonly MaterialProgress[]]> => {
				try {
					const res = await fetch(`/api/study/progress?subjectId=${encodeURIComponent(id)}`, { cache: "no-store" });
					if (!res.ok) return [id, []];
					const data = await res.json() as { materials?: MaterialProgress[] };
					return [id, Array.isArray(data.materials) ? data.materials : []];
				} catch {
					// One failed subject shows 0 read pages; never an invented number.
					return [id, []];
				}
			}),
		).then((rows) => {
			if (!cancelled) setProgress(Object.fromEntries(rows));
		});
		return () => { cancelled = true; };
	}, [library, libraryLoaded]);

	const togglePanel = useCallback(() => setCollapsed((cur) => {
		const next = !cur;
		try { localStorage.setItem(PANEL_KEY, next ? "1" : "0"); } catch { /* best-effort */ }
		return next;
	}), []);

	const selectView = useCallback((next: GraphView) => {
		setView(next);
		try { localStorage.setItem(VIEW_KEY, next); } catch { /* best-effort */ }
	}, []);

	const [createError, setCreateError] = useState("");
	const createSubject = useCallback((name: string) => {
		void postCreateSubject(name).then((result) => {
			// T180: keep the form open on failure so the name is not lost, and
			// never wait on a second GET: an earlier in-flight refresh can land
			// after the POST and put the pre-create list back into the snapshot.
			if (!result.ok) { setCreateError(result.error); return; }
			setCreateError("");
			writeSnapshot("library", result.library);
			setAdding(false);
		});
	}, []);

	const [query, setQuery] = useState("");
	const [showHidden, setShowHidden] = useState(false);
	const searchRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null;
			const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
			const ctrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
			if (!ctrlK && !(e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) return;
			e.preventDefault(); e.stopImmediatePropagation();
			searchRef.current?.focus(); searchRef.current?.select();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);
	const highlightSubjectIds = useMemo(
		() => query.trim() ? searchSubjects(library, query).map((h) => h.subject.id) : null,
		[library, query],
	);
	const toggleHidden = useCallback((id: string, hiddenInMap: boolean) => {
		void postSubjectAction({ action: "set-hidden-in-map", id, hiddenInMap }).then((result) => {
			if (result.ok) writeSnapshot("library", result.library);
		});
	}, []);

	const focusRequest = useMemo(
		() => focusedSubjectId ? { subjectId: focusedSubjectId, token: focusToken } : null,
		[focusedSubjectId, focusToken],
	);
	// An empty library has no graph to draw: the view's overlay owns the copy.
	// Not mounting SubjectMap here keeps its Home-only "Start a chat below"
	// overlay off this page (SubjectMap itself stays unchanged).
	const graph = useMemo(
		() => libraryLoaded && library.subjects.length === 0
			? null
			: view === "3d"
				? <Knowledge3D embedded focusRequest={focusRequest} focusedSubjectId={focusedSubjectId} onFocusChange={onFocusChange} library={library} showHidden={showHidden} highlightSubjectIds={highlightSubjectIds} />
				: <SubjectMap library={library} />,
		[libraryLoaded, library.subjects.length, view, focusRequest, focusedSubjectId, onFocusChange, library, showHidden, highlightSubjectIds],
	);

	return (
		<SubjectsOverviewView
			library={library}
			libraryLoaded={libraryLoaded}
			progress={progress}
			pathname={pathname ?? "/subjects"}
			collapsed={collapsed}
			mounted={mounted}
			narrow={narrow}
			view={view}
			adding={adding}
			error={createError}
			graph={graph}
			onTogglePanel={togglePanel}
			onSelectView={selectView}
			onAddSubject={() => setAdding(true)}
			onCancelAdd={() => setAdding(false)}
			onCreateSubject={createSubject}
			focusedSubjectId={focusedSubjectId}
			onSubjectActivate={onSubjectActivate}
			onSubjectOpen={onSubjectOpen}
			query={query}
			onQueryChange={setQuery}
			onOpenFirst={openSubject}
			searchInputRef={searchRef}
			onToggleHidden={toggleHidden}
			showHidden={showHidden}
			onShowHiddenChange={setShowHidden}
		/>
	);
}
