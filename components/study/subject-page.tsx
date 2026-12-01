"use client";

/**
 * The subject page (T78): a dense two-column shell — a 440px map + progress column on the left, and a
 * Files / Flashcards / Chats panel on the right. It shares the header mechanics with ScopePage (rename,
 * colour, "New chat here", "Add files", delete) but has no topics, notes or idea section of its own.
 * Topic pages keep using ScopePage unchanged.
 */
import { ProvenanceLegend } from "./provenance";
import { workspaceChatHref } from "@/components/study/workspace-chat-href";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EllipsisIcon, EyeIcon, EyeOffIcon, MessageSquarePlusIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import {
	ideaAction, materialsUnder, pickUps, progressTotals, subjectOf, timeAgo,
	type ChatListItem, type Library, type MapIdea, type MapSubject, type MapTopic, type Material, type MaterialProgress,
} from "@/src/core";
import { SessionStarter } from "@/components/start-session";
import { LAST_CHOICE_KEY, placementFromChoice } from "./placement";
import { ScopeTabs, tabFromHash } from "./scope-tabs";
import { SubjectFiles } from "./subject-files";
import { BatchUploadSheet } from "./batch-upload-sheet";
import { SubjectColor } from "./subject-color";
import { SubjectMap } from "./subject-map";
import { SubjectIdeaOverlay } from "./subject-idea-overlay";
import { useServerEvent } from "@/components/server-events";
import { CardsPanel } from "./cards-panel";
import { SubjectProgressCard } from "./subject-progress-card";
import { SubjectPageLeftColumn } from "./subject-page-layout";
import { TopicTree } from "./topic-tree";
import { RenameField } from "./rename-field";
import { InstructorField } from "./instructor-field";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";

const SUBJECT_TAB_IDS: readonly string[] = ["files", "flashcards", "chats"];
/** Captured before hydration: reading it inside the useState initializer would
 *  make the client's first render disagree with the prerendered shell. */
const INITIAL_HASH = typeof window === "undefined" ? "" : window.location.hash;

interface SubjectSnapshot {
	library: Library;
	chats: ChatListItem[];
	progress: MaterialProgress[];
}

async function act(body: unknown): Promise<{ library?: Library; error?: string; topic?: { id: string; name: string } }> {
	try {
		const res = await fetch("/api/study/library", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
		return await res.json() as { library?: Library; error?: string; topic?: { id: string; name: string } };
	} catch { return { error: "Could not reach the app." }; }
}

export function SubjectPage({ subjectId }: { subjectId: string }) {
	const router = useRouter();
	/** Recent subject pages paint from the last API response immediately.
	 *  useSyncExternalStore keeps hydration's first render empty (like the
	 *  prerendered HTML) and swaps in the saved data right afterwards. */
	const snapshot = useSnapshot<SubjectSnapshot>(`subject:${subjectId}`);
	// T176: the sidebar's shared library snapshot is a second warm source for
	// a first visit to a subject from a deep link.
	const sharedLibrary = useSnapshot<Library>("library");
	const [fetchedLibrary, setFetchedLibrary] = useState<Library | null>(null);
	const library = fetchedLibrary ?? snapshot?.library ?? sharedLibrary;
	const commitLibrary = useCallback((next: Library) => {
		setFetchedLibrary(next);
		writeSnapshot("library", next);
	}, []);
	const [chats, setChats] = useState<ChatListItem[]>(snapshot?.chats ?? []);
	const [progress, setProgress] = useState<MaterialProgress[]>(snapshot?.progress ?? []);
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState(false);
	const [batchFiles, setBatchFiles] = useState<File[] | null>(null);
	const [renaming, setRenaming] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	// The prerendered shell always shows the fallback tab. Read the real hash in
	// a mount effect so hydration matches; ScopeTabs then syncs it back.
	const [activeTab, setActiveTab] = useState("files");
	useEffect(() => {
		const fromHash = tabFromHash(INITIAL_HASH, SUBJECT_TAB_IDS, "files");
		if (fromHash !== "files") setActiveTab(fromHash);
	}, []);
	const [filesTrigger, setFilesTrigger] = useState(false);
	const [pickedIdea, setPickedIdea] = useState<{ idea: MapIdea; subject: MapSubject; topic?: MapTopic } | null>(null);
	const [startingIdeaChat, setStartingIdeaChat] = useState(false);
	const picker = useRef<HTMLInputElement>(null);
	const filesPanel = useRef<HTMLDivElement>(null);
	const ideaStarter = useRef(new SessionStarter());
	const action = pickedIdea ? ideaAction(pickedIdea) : null;
	const highlightMaterialId = action?.materialId ?? "";
	const onIdeaPick = useCallback((picked: { idea: MapIdea; subject: MapSubject; topic?: MapTopic } | null) => {
		setPickedIdea(picked);
	}, []);

	const load = useCallback(async () => {
		try {
			const [lib, list, prog] = await Promise.all([
				fetch("/api/study/library", { cache: "no-store" }).then((r) => r.json() as Promise<{ library: Library }>),
				fetch("/api/chats", { cache: "no-store" }).then((r) => r.json() as Promise<{ chats: ChatListItem[] }>).catch(() => ({ chats: [] as ChatListItem[] })),
				fetch(`/api/study/progress?subjectId=${encodeURIComponent(subjectId)}`, { cache: "no-store" })
					.then((r) => r.json() as Promise<{ materials?: MaterialProgress[] }>).catch(() => ({ materials: [] as MaterialProgress[] })),
			]);
			const current: SubjectSnapshot = {
				library: lib.library,
				chats: list.chats ?? [],
				progress: prog.materials ?? [],
			};
			writeSnapshot(`subject:${subjectId}`, current);
			commitLibrary(current.library);
			setChats(current.chats);
			setProgress(current.progress);
		} catch { setMessage("Could not load this page."); }
	}, [subjectId]);
	useEffect(() => { void load(); }, [load]);
	useServerEvent("sources-changed", () => { void load(); });

	useEffect(() => {
		if (activeTab !== "files" || !filesTrigger) return;
		// The picker lives on the Files tab; open it only once that tab is visible.
		picker.current?.focus();
		picker.current?.click();
		setFilesTrigger(false);
	}, [activeTab, filesTrigger]);

	// A picked idea's file is highlighted on the Files tab, where its card is visible.
	useEffect(() => {
		if (highlightMaterialId) setActiveTab("files");
	}, [highlightMaterialId]);
	useEffect(() => {
		if (!highlightMaterialId || activeTab !== "files") return;
		const cards = filesPanel.current?.querySelectorAll<HTMLElement>("[data-material-id]");
		const card = cards && Array.from(cards).find((el) => el.dataset.materialId === highlightMaterialId);
		card?.scrollIntoView?.({ block: "nearest" });
	}, [highlightMaterialId, activeTab]);

	// T176: a cold first read paints an honest empty state, never a wait. An
	// actual error keeps its role="alert" and retry hint.
	if (!library) return <div className="p-6 text-sm text-muted-foreground" role={message ? "alert" : "status"}>{message || "No subjects yet — add one with +."}{message ? " Refresh to retry." : ""}</div>;
	const subject = subjectOf(library, subjectId);
	if (!subject) {
		return <div className="p-6 text-sm"><p>That subject no longer exists.</p><Link href="/" className="mt-2 inline-block underline">Back to home</Link></div>;
	}
	const title = subject.name;
	const files: Material[] = materialsUnder(library, { subjectId });
	const active = SUBJECT_TAB_IDS.includes(activeTab) ? activeTab : "files";
	const tabs = [
		{ id: "files", label: `Files (${files.length})` },
		{ id: "flashcards", label: "Flashcards" },
		{ id: "chats", label: "Chats" },
	] as const;
	const totals = progressTotals(files, progress);
	const pick = pickUps(library, chats, progress, Date.now(), subjectId);
	const here = chats
		.filter((c) => c.placement?.subjectId === subjectId)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));

	const upload = async (list: FileList | File[]) => {
		const pdfs = Array.from(list).filter((f) => /\.(pdf|md|markdown|txt)$/i.test(f.name) || f.type === "application/pdf");
		if (!pdfs.length) { setMessage("Only PDF, Markdown (.md) and text (.txt) files can be added. Export slides (PowerPoint, Keynote) to PDF first."); return; }
		if (busy) return;
		if (pdfs.length > 1) { setBatchFiles(pdfs); return; }
		setBusy(true); setMessage("");
		const body = new FormData();
		body.set("subjectId", subjectId);
		for (const f of pdfs) body.append("files", f, f.name);
		try {
			const res = await fetch("/api/study/materials", { method: "POST", body });
			const data = await res.json() as { library?: Library; errors?: Array<{ fileName: string; error: string }>; error?: string; materials?: Array<{ alreadyStored: boolean; created: boolean }> };
			if (data.library) commitLibrary(data.library);
			const errors = data.errors?.map((e) => `${e.fileName}: ${e.error}`) ?? (data.error ? [data.error] : []);
			const same = data.materials?.filter((m) => !m.created).length ?? 0;
			setMessage([...errors, same ? `${same} file${same === 1 ? " was" : "s were"} already here.` : ""].filter(Boolean).join(" "));
		} catch { setMessage("Could not upload."); }
		setBusy(false);
	};
	const run = async (body: unknown, after?: (lib: Library) => void) => {
		const r = await act(body);
		if (r.error || !r.library) { setMessage(r.error ?? "That did not work."); return r; }
		commitLibrary(r.library); setMessage(""); after?.(r.library);
		return r;
	};
	const newChatHere = () => {
		try { localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify({ subjectId, topicIds: [] })); } catch { /* best-effort */ }
		router.push(workspaceChatHref(subjectId, undefined));
	};
	const addFiles = () => { setFilesTrigger(true); setActiveTab("files"); };
	const closeIdea = () => setPickedIdea(null);
	const openIdeaFile = () => {
		if (!action?.materialId) return;
		setActiveTab("files");
		// A stale idea link must not open a reader route for a file no longer here.
		if (!files.some((m) => m.id === action.materialId)) return;
		router.push(`/subjects/${subjectId}/read/${action.materialId}?page=${action.firstPage ?? 1}`);
	};
	const askAboutIdea = async () => {
		if (!action || startingIdeaChat) return;
		const placement = placementFromChoice(library, { subjectId, topicIds: action.topicIds, startMode: "scratch" });
		if (!placement) { setMessage("Couldn't start a chat about this idea."); return; }
		const prompt = action.prompt;
		setStartingIdeaChat(true); setMessage("");
		try {
			const href = await ideaStarter.current.start({ title: prompt, placement }, fetch);
			router.push(href);
		} catch {
			// Keep the overlay open: no half-created chat is navigated to.
			setMessage("Couldn't start a chat about this idea.");
		} finally { setStartingIdeaChat(false); }
	};
	const deleteSubject = () => {
		setMenuOpen(false);
		if (!confirm(`Delete the subject “${subject.name}” with all its topics, its files and notes? Linked Planner tasks are deleted too. Chats are kept but become unfiled. This cannot be undone.`)) return;
		void run({ action: "delete-subject", id: subject.id }, () => router.push("/"));
	};

	const btn = "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs transition-colors hover:bg-accent disabled:opacity-50";
	return (
		<div className="flex h-dvh min-w-0 flex-col">
			<TopBar>
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<div className="min-w-0 flex-1">
						{renaming ? (
							<RenameField
								title={title}
								onCommit={(name) => { void run({ action: "rename-subject", id: subject.id, name }, () => setRenaming(false)); }}
								onCancel={() => setRenaming(false)}
							/>
						) : (
							<h1 className="truncate font-title text-xl tracking-tight"><button type="button" onClick={() => setRenaming(true)} title="Rename" className="max-w-full truncate rounded-md px-1.5 -mx-1.5 text-left hover:bg-accent">{title}</button></h1>
						)}
						<InstructorField
							key={subject.instructor ?? ""}
							value={subject.instructor ?? ""}
							onCommit={(instructor) => { void run({ action: "set-instructor", id: subject.id, instructor: instructor || null }); }}
						/>
						<ProvenanceLegend lib={library} subjectId={subjectId} />
					</div>
					<SubjectColor subjectId={subjectId} color={subject.color} name={subject.name} onChanged={() => { void load(); }} />
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<button type="button" className={btn} disabled={busy} aria-busy={busy} onClick={addFiles} data-testid="header-add-files"><UploadIcon className="size-3.5" />Add files</button>
					<button type="button" className={btn} onClick={newChatHere} data-testid="new-chat-here"><MessageSquarePlusIcon className="size-3.5" />New chat here</button>
					<div className="relative">
						<button type="button" aria-label="More actions" aria-expanded={menuOpen} data-testid="scope-more" onClick={() => setMenuOpen((o) => !o)} className="inline-flex size-8 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"><EllipsisIcon className="size-4" /></button>
						{menuOpen && (
							<div className="absolute right-0 top-full z-30 mt-1 w-44 rounded-lg border bg-card p-1 text-xs shadow-lg">
								<button type="button" data-testid="toggle-hidden" onClick={() => { setMenuOpen(false); void run({ action: "set-hidden-in-map", id: subject.id, hiddenInMap: subject.hiddenInMap !== true }); }} className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-accent">{subject.hiddenInMap === true ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}{subject.hiddenInMap === true ? "Unhide from map" : "Hide from map"}</button>
								<button type="button" onClick={deleteSubject} data-testid="delete-scope" className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-destructive hover:bg-accent"><Trash2Icon className="size-3.5" />Delete subject</button>
							</div>
						)}
					</div>
				</div>
			</TopBar>
			<div
				className="relative flex min-h-0 flex-1 gap-3 overflow-x-hidden overflow-y-auto p-3 max-lg:flex-col"
				onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
				onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
				onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files); } }}
			>
				{message && <p role="status" className="absolute bottom-3 left-3 z-20 max-w-[calc(100%-1.5rem)] rounded-md border bg-card px-3 py-2 text-xs shadow-lg">{message}</p>}
				<SubjectPageLeftColumn
					map={
						<>
							<span className="absolute left-[14px] top-[12px] z-[2] text-[11px] uppercase tracking-widest text-muted-foreground">Map</span>
							<SubjectMap subjectId={subjectId} compact onIdeaPick={onIdeaPick} hideIdeaCard />
							{pickedIdea && action && (
								<SubjectIdeaOverlay
									name={pickedIdea.idea.name}
									action={action}
									starting={startingIdeaChat}
									onOpen={openIdeaFile}
									onAsk={() => { void askAboutIdea(); }}
									onClose={closeIdea}
								/>
							)}
						</>
					}
					progress={<SubjectProgressCard totals={totals} pick={pick} />}
					tree={
						<>
							<h2 className="mb-1 text-[11px] font-medium uppercase tracking-widest text-muted-foreground">Topics</h2>
							<TopicTree library={library} subjectId={subjectId} act={(body) => run(body)} onLibrary={commitLibrary} />
						</>
					}
				/>
				<div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card max-lg:min-h-[480px]">
					<ScopeTabs panel tabs={tabs} active={active} onChange={setActiveTab} />
					{active === "files" && (
						<div ref={filesPanel} className="flex min-h-0 flex-1 flex-col" data-testid="materials-section">
							<SubjectFiles
								library={library}
								subjectId={subjectId}
								files={files}
								progress={progress}
								highlightMaterialId={highlightMaterialId}
								onAddFiles={addFiles}
								onSetTags={(ids, tags) => { void run({ action: "set-tags", ids, tags }); }}
								onRetryTopics={(id) => { void run({ action: "understand-material", id }, () => setMessage("Looking for topics again — watch the activity panel.")); }}
								onRemove={(id) => { void run({ action: "remove-material", id }); }}
								onRescan={(id) => { void run({ action: "understand-material", id }, () => setMessage("Rescanning — watch the activity panel.")); }}
								busy={busy}
							/>
						</div>
					)}
					{active === "flashcards" && (
						<div className="min-h-0 flex-1 overflow-y-auto p-[18px]">
							<CardsPanel subjectId={subjectId} />
						</div>
					)}
					{active === "chats" && (
						<div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-3" data-testid="chats-section">
							{here.length === 0 ? <p className="py-3 text-[12.5px] text-muted-foreground">No chats here yet.</p> : (
								<ul className="flex flex-col">
									{here.map((c) => (
										<li key={c.id}>
											<Link href={`/chat/${c.id}`} className="flex min-h-[50px] items-center gap-3 border-b outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring">
												<span className="min-w-0 flex-1 truncate text-sm">{c.title}</span>
												<span className="shrink-0 text-[12.5px] text-muted-foreground">{timeAgo(c.updatedAt)}</span>
											</Link>
										</li>
									))}
								</ul>
							)}
						</div>
					)}
					{batchFiles && <BatchUploadSheet subjectId={subjectId} files={batchFiles} onClose={() => setBatchFiles(null)} onLibrary={commitLibrary} />}
					<input ref={picker} type="file" accept=".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain" multiple hidden data-testid="material-input" onChange={(e) => { const list = e.currentTarget.files; if (list?.length) void upload(list); e.currentTarget.value = ""; }} />
				</div>
				{dragging && <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/85 text-sm">Drop files to add them to {title}</div>}
			</div>
		</div>
	);
}
