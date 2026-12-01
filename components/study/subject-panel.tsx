"use client";

/**
 * The sidebar's dedicated Subjects panel (Round 5 redesign): roomy subject rows with a colour dot,
 * quiet files/topics/chats counts, a chevron that reveals topics one level deep, and ALWAYS-VISIBLE
 * quick actions (new topic / new chat here / colour). Chats are NOT nested here — they live in the
 * flat Sessions list below. `useLibrary` stays exported from `subject-tree.tsx` (a re-export of the
 * hook below) because the graph view imports it from that path.
 *
 * The pure helpers (`subjectCounts`, `formatSubjectMeta`, `subjectRows`, `topicTreeRows`) and the
 * presentational `SubjectPanelView` are exported so the panel can be pinned with a static render.
 * Suggestions appear as faint inline ghost rows in the topic tree, behind a quiet pill.
 */
import Link from "next/link";
import { workspaceChatHref } from "@/components/study/workspace-chat-href";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronRightIcon, LightbulbIcon, MessageSquarePlusIcon, PlusIcon, XIcon } from "lucide-react";
import { emptyLibrary, linkLabel, subjectColor, topicTreeRows, topicsOf, type Library, type Subject, type Topic, type TopicTreeRow } from "@/src/core";
import { writeSnapshot } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
// The row builder is pure and lives in core; re-export it here for panel consumers/tests.
export { topicTreeRows };
import { cn } from "@/lib/utils";
import { groupChats, type ChatLike, type Grouped } from "./group-chats";
import { LAST_CHOICE_KEY } from "./placement";
import { SubjectColor, subjectColorCss } from "./subject-color";

const EXPANDED_KEY = "lh.sidebar.expanded.v1";
const GHOSTS_KEY = "lh.suggestions.visible.v1";

/** Focus must be applied in the same commit that mounts the input: a passive
 *  effect can land after the first keystroke was already sent to <body>. */
const useFocusOnMount = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The library for the sidebar; the caller refetches on `sources-changed`.
 *  T176: the fetched record goes into React state as well as the snapshot.
 *  Writing the snapshot alone only notified mounted screens after the debounce
 *  (and never on a device with no storage), so a fresh tile stayed on its
 *  empty first frame — the root cause of the missing slides view. */
export function useLibrary(): { library: Library; refresh: () => void } {
	const snapshot = useSnapshot<Library>("library");
	const [fetched, setFetched] = useState<Library | null>(null);
	// A committed snapshot is authoritative over an older GET (T180): the
	// add-subject POST writes the response library straight there, without a
	// second GET. Without this drop, `fetched` shadows it forever and the new
	// subject never appears.
	useEffect(() => { if (snapshot) setFetched(null); }, [snapshot]);
	const refresh = useCallback(() => {
		void fetch("/api/study/library", { cache: "no-store" })
			.then((r) => r.json() as Promise<{ library?: Library }>)
			.then((d) => {
				if (!d.library) return;
				setFetched(d.library);
				writeSnapshot("library", d.library);
			})
			.catch(() => {});
	}, []);
	useEffect(() => { refresh(); }, [refresh]);
	return { library: fetched ?? snapshot ?? emptyLibrary(), refresh };
}

function useExpanded(): [ReadonlySet<string>, (id: string) => void] {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		try {
			const raw = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]") as unknown;
			if (Array.isArray(raw)) setExpanded(new Set(raw.filter((v): v is string => typeof v === "string")));
		} catch { /* none */ }
	}, []);
	const toggle = useCallback((id: string) => setExpanded((cur) => {
		const next = new Set(cur);
		if (next.has(id)) next.delete(id); else next.add(id);
		try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next])); } catch { /* best-effort */ }
		return next;
	}), []);
	return [expanded, toggle];
}

/** Whether the inline suggestion ghosts are shown; survives reloads, never throws. */
function useGhostsVisible(): [boolean, () => void] {
	const [visible, setVisible] = useState(true);
	useEffect(() => {
		try {
			const raw = localStorage.getItem(GHOSTS_KEY);
			if (raw !== null) setVisible(raw !== "0" && raw !== "false");
		} catch { /* none */ }
	}, []);
	const toggle = useCallback(() => setVisible((v) => {
		const next = !v;
		try { localStorage.setItem(GHOSTS_KEY, next ? "1" : "0"); } catch { /* best-effort */ }
		return next;
	}), []);
	return [visible, toggle];
}

/* ── Pure helpers (exported for tests) ── */

export interface SubjectCounts {
	files: number;
	topics: number;
	chats: number;
}

/** Quiet meta for a subject row: every subject chats count includes its topics' chats. */
export function subjectCounts(library: Library, grouped: Grouped<ChatLike>, subjectId: string): SubjectCounts {
	const group = grouped.subjects.find((g) => g.subject.id === subjectId);
	const chats = group ? new Set([...group.chats, ...group.topics.flatMap((t) => t.chats)].map((c) => c.id)).size : 0;
	return {
		files: library.materials.filter((m) => m.scope.subjectId === subjectId).length,
		topics: topicsOf(library, subjectId).length,
		chats,
	};
}

/** "1 file · 2 topics · 3 chats" — label formatting, pure and testable. */
export function formatSubjectMeta({ files, topics, chats }: SubjectCounts): string {
	const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
	return `${unit(files, "file")} · ${unit(topics, "topic")} · ${unit(chats, "chat")}`;
}

export interface SubjectRowData {
	subject: Subject;
	counts: SubjectCounts;
	topics: Array<{ topic: Topic; chatCount: number }>;
}

/** One row per subject, in the grouped display order (name order), with its counts and topics. */
export function subjectRows(library: Library, grouped: Grouped<ChatLike>): SubjectRowData[] {
	return grouped.subjects.map((g) => ({
		subject: g.subject,
		counts: subjectCounts(library, grouped, g.subject.id),
		topics: g.topics.map((t) => ({ topic: t.topic, chatCount: t.chats.length })),
	}));
}

/* ── Actions ── */

/** Returns the failure message, or "" on success. Callers must not clear a
 *  draft when the write did not land. */
async function act(body: unknown): Promise<string> {
	try {
		const response = await fetch("/api/study/library", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		if (!response.ok) return "Could not save that change.";
		const data = await response.json().catch(() => ({})) as { error?: unknown; library?: unknown };
		return typeof data.error === "string" && data.error ? data.error : data.library === undefined ? "Could not save that change." : "";
	} catch {
		return "Could not reach the app.";
	}
}

export function InlineAdd({ placeholder, onAdd, onCancel }: { placeholder: string; onAdd: (name: string) => void; onCancel: () => void }) {
	const [name, setName] = useState("");
	const input = useRef<HTMLInputElement>(null);
	// T180: `autoFocus` alone is racy in the packaged renderer — when the click
	// also activates the window, React's focus call lands before the window is
	// active and is discarded. The characters then go to <body>, Enter never
	// submits the form, and adding a subject silently does nothing. Re-focus on
	// mount so the input owns the keystrokes regardless of how it was opened.
	useFocusOnMount(() => { input.current?.focus(); }, []);
	return (
		<form
			onSubmit={(e) => { e.preventDefault(); if (name.trim()) onAdd(name.trim()); }}
			className="lh-no-drag px-2 py-1"
		>
			<input
				ref={input}
				autoFocus
				value={name}
				maxLength={120}
				aria-label={placeholder}
				placeholder={placeholder}
				onChange={(e) => setName(e.target.value)}
				onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}
				onBlur={() => { if (!name.trim()) onCancel(); }}
				className="lh-no-drag h-7 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:border-ring"
			/>
		</form>
	);
}

/* ── Presentational view (renderable with renderToStaticMarkup) ── */

export function SubjectPanelView({
	rows,
	library,
	expanded,
	pathname,
	adding,
	onToggle,
	onAddSubject,
	onAddTopic,
	onNewChat,
	onCancelAdd,
	onCreateSubject,
	onCreateTopic,
	onChanged,
	ghostsVisible = true,
	onToggleGhosts = () => {},
	onAcceptSuggestion = () => {},
	onDismissSuggestion = () => {},
	onAcceptAll = () => {},
	onDismissAll = () => {},
	error = "",
}: {
	rows: SubjectRowData[];
	library: Library;
	expanded: ReadonlySet<string>;
	pathname: string;
	/** "" | "subject" | a subject id (new topic). */
	adding: string;
	onToggle: (id: string) => void;
	onAddSubject: () => void;
	onAddTopic: (subjectId: string) => void;
	onNewChat: (subjectId: string) => void;
	onCancelAdd: () => void;
	onCreateSubject: (name: string) => void;
	onCreateTopic: (subjectId: string, name: string) => void;
	onChanged: () => void;
	/** New props are optional so older presentational callers keep compiling. */
	ghostsVisible?: boolean;
	onToggleGhosts?: () => void;
	onAcceptSuggestion?: (suggestionId: string) => void | Promise<void>;
	onDismissSuggestion?: (suggestionId: string) => void | Promise<void>;
	onAcceptAll?: () => void | Promise<void>;
	onDismissAll?: () => void | Promise<void>;
	/** Shown inline so a failed create/rename keeps the learner's draft. */
	error?: string;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const [bulkBusy, setBulkBusy] = useState(false);
	const run = async (id: string, work: () => void | Promise<void>) => {
		setBusy(id);
		try { await work(); } finally { setBusy(null); }
	};
	const runBulk = async (work: () => void | Promise<void>) => {
		setBulkBusy(true);
		try { await work(); } finally { setBulkBusy(false); }
	};
	const suggestions = library.suggestions ?? [];
	const trees = new Map<string, TopicTreeRow[]>(rows.map((r) => [r.subject.id, topicTreeRows(library, r.subject.id, suggestions, new Map(r.topics.map((t) => [t.topic.id, t.chatCount])))]));
	const hiddenUnder = (tree: TopicTreeRow[], row: TopicTreeRow): boolean => {
		let parentId = row.parentId;
		const seen = new Set<string>();
		while (parentId && !seen.has(parentId)) {
			if (!expanded.has(parentId)) return true;
			seen.add(parentId);
			parentId = tree.find((r) => r.id === parentId)?.parentId ?? null;
		}
		return false;
	};
	return (
		<section data-testid="subjects-panel" className="shrink-0 border-b border-border/60 pb-2">
			{error && <p role="alert" className="mx-2 mt-1 rounded-md border border-destructive/40 px-2 py-1 text-[11px] text-destructive">{error}</p>}
			<div className="flex items-center justify-between gap-2 px-3 pb-1 pt-2">
				<h2 className="text-[11px] font-medium uppercase tracking-widest text-muted-foreground/70">Subjects</h2>
				<button
					type="button"
					data-testid="add-subject"
					aria-label="New subject"
					title="New subject"
					onClick={onAddSubject}
					className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<PlusIcon className="size-3" />
					New subject
				</button>
			</div>

			{suggestions.length > 0 && (
				<div className="flex min-w-0 flex-wrap items-center gap-1 px-3 pb-1">
					<button
						type="button"
						data-testid="suggestions-pill"
						aria-expanded={ghostsVisible}
						onClick={onToggleGhosts}
						className="inline-flex h-[22px] items-center rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
					>
						{suggestions.length} suggestion{suggestions.length === 1 ? "" : "s"}
					</button>
					{ghostsVisible && (
						<>
							<button
								type="button"
								data-testid="suggestions-add-all"
								disabled={bulkBusy}
								onClick={() => void runBulk(onAcceptAll)}
								className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
							>Add all</button>
							<button
								type="button"
								data-testid="suggestions-dismiss-all"
								disabled={bulkBusy}
								onClick={() => void runBulk(onDismissAll)}
								className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
							>Dismiss all</button>
						</>
					)}
				</div>
			)}

			{adding === "subject" && (
				<InlineAdd placeholder="New subject name" onCancel={onCancelAdd} onAdd={onCreateSubject} />
			)}

			{rows.length === 0 && adding !== "subject" && (
				<p className="px-3 py-2 text-xs text-muted-foreground">No subjects yet — add one above.</p>
			)}

			<div className="max-h-[45vh] overflow-y-auto px-2">
				{rows.map(({ subject, counts }) => {
					const open = expanded.has(subject.id);
					const active = pathname === `/subjects/${subject.id}`;
					return (
						<div key={subject.id} data-testid={`subject-${subject.id}`}>
							<div
								className={cn(
									"group flex min-h-10 items-center gap-1.5 rounded-lg px-2 py-1.5",
									active ? "bg-accent" : "hover:bg-accent/60",
								)}
							>
								<button
									type="button"
									aria-expanded={open}
									aria-label={open ? `Collapse ${subject.name}` : `Expand ${subject.name}`}
									onClick={() => onToggle(subject.id)}
									className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
								>
									<ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
								</button>
								<span
									aria-hidden
									className="size-2 shrink-0 rounded-full"
									style={{ background: subjectColorCss(subjectColor(library.subjects, subject.id)) }}
								/>
								<span className="flex min-w-0 flex-1 flex-col">
									<Link href={`/subjects/${subject.id}`} className="truncate text-sm font-medium leading-5 text-foreground">
										{subject.name}
									</Link>
									<span className="truncate text-[10px] leading-4 tabular-nums text-muted-foreground/70">
										{formatSubjectMeta(counts)}
									</span>
								</span>
								{/* Always visible — the hover-only actions were the old tree's problem. */}
								<span className="flex shrink-0 items-center gap-0.5">
									<button
										type="button"
										aria-label={`New topic in ${subject.name}`}
										title="New topic"
										onClick={() => onAddTopic(subject.id)}
										className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										<PlusIcon className="size-3.5" />
									</button>
									<button
										type="button"
										aria-label={`New chat in ${subject.name}`}
										title="New chat here"
										onClick={() => onNewChat(subject.id)}
										className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										<MessageSquarePlusIcon className="size-3.5" />
									</button>
									<SubjectColor subjectId={subject.id} color={subject.color} name={subject.name} onChanged={onChanged} />
								</span>
							</div>
							{/* The inline add lives outside the `open` gate so the always-visible New topic
							    action works while collapsed; topics themselves stay hidden until expanded. */}
							{(open || adding === subject.id) && (
								<div className="ml-5 flex flex-col gap-0.5 border-l border-border/60 pl-2">
									{adding === subject.id && (
										<InlineAdd placeholder="New topic name" onCancel={onCancelAdd} onAdd={(name) => onCreateTopic(subject.id, name)} />
									)}
									{open && (trees.get(subject.id) ?? []).map((row) => {
										const tree = trees.get(subject.id) ?? [];
										if (hiddenUnder(tree, row)) return null;
										const indent = row.depth ? row.depth * 16 : undefined;
										if (row.kind === "ghost") {
											if (!ghostsVisible || !row.suggestionId) return null;
											const suggestionId = row.suggestionId;
											const label = row.linkTo ? linkLabel(library, row.linkTo) : null;
											const accepting = () => void run(suggestionId, () => onAcceptSuggestion(suggestionId));
											const dismissing = () => void run(suggestionId, () => onDismissSuggestion(suggestionId));
											const quiet = "inline-flex h-5 w-5 items-center justify-center rounded p-0.5 text-muted-foreground opacity-0 transition-colors hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100 motion-reduce:transition-none disabled:opacity-50";
											return (
												<li
													key={row.id}
													data-testid="ghost-row"
													data-suggestion-id={suggestionId}
													tabIndex={0}
													title={row.reason}
													aria-busy={busy === suggestionId}
													onKeyDown={(e) => {
														if (e.target !== e.currentTarget) return; // child buttons own their keys
														if (e.key === "Enter") { e.preventDefault(); accepting(); }
														else if (e.key === "Delete") { e.preventDefault(); dismissing(); }
													}}
													className={cn(
														"group flex min-h-8 items-center gap-1.5 rounded-md border border-dashed border-border/70 px-2 py-1 text-[13px] text-muted-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
														row.depth > 0 && "ml-4",
													)}
													style={{ marginLeft: indent }}
												>
													<LightbulbIcon className="size-3 shrink-0" />
													<span className="min-w-0 flex-1 truncate" title={row.reason}>{row.name}</span>
													{label && <span className="shrink-0 rounded-full border px-1.5 text-[10px]">{label}</span>}
													<span className="flex shrink-0 items-center gap-0.5">
														<button type="button" aria-label={`Accept suggestion: ${row.name}`} data-testid="ghost-accept" disabled={busy === suggestionId} onClick={accepting} className={quiet}><CheckIcon className="size-3" /></button>
														<button type="button" aria-label={`Dismiss suggestion: ${row.name}`} data-testid="ghost-dismiss" disabled={busy === suggestionId} onClick={dismissing} className={quiet}><XIcon className="size-3" /></button>
													</span>
												</li>
											);
										}
										const topicActive = pathname === `/subjects/${subject.id}/${row.topicId}`;
										const hasChildren = tree.some((child) => child.parentId === row.id && (child.kind === "topic" || ghostsVisible));
										const childOpen = expanded.has(row.id);
										return (
											<div
												key={row.id}
												data-testid={`topic-${row.id}`}
												className={cn(
													"flex min-h-8 items-center gap-2 rounded-md px-2 py-1",
													topicActive ? "bg-accent" : "hover:bg-accent/50",
													row.depth > 0 && "ml-4",
												)}
												style={{ marginLeft: indent }}
											>
												{hasChildren ? (
													<button
														type="button"
														aria-expanded={childOpen}
														aria-label={childOpen ? `Collapse ${row.name}` : `Expand ${row.name}`}
														onClick={() => onToggle(row.id)}
														className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
													><ChevronRightIcon className={cn("size-3 transition-transform motion-reduce:transition-none", childOpen && "rotate-90")} /></button>
												) : <span className="w-3.5 shrink-0" aria-hidden />}
												<Link
													href={`/subjects/${subject.id}/${row.topicId}`}
													className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground hover:text-foreground"
												>
													{row.name}
												</Link>
												<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
													{row.chatCount} {row.chatCount === 1 ? "chat" : "chats"}
												</span>
											</div>
										);
									})}
								</div>
							)}
						</div>
					);
				})}
			</div>
		</section>
	);
}

/** The connected panel: owns collapse / inline-add state and wires the POST actions. */
export function SubjectsPanel({
	library,
	grouped,
	pathname,
	onChanged,
}: {
	library: Library;
	grouped: Grouped<ChatLike> | null;
	pathname: string;
	onChanged: () => void;
}) {
	const router = useRouter();
	const [expanded, toggle] = useExpanded();
	const [ghostsVisible, toggleGhosts] = useGhostsVisible();
	const [adding, setAdding] = useState("");
	const [actionError, setActionError] = useState("");
	const rows = useMemo(
		() => subjectRows(library, grouped ?? groupChats<ChatLike>(library, [])),
		[library, grouped],
	);
	const apply = (action: Record<string, unknown>) => {
		void act(action).then((error) => {
			if (error) { setActionError(error); return; }
			setActionError("");
			setAdding("");
			onChanged();
		});
	};
	// Same contract as the subject page's "New chat here" (scope-page.tsx): remember the placement,
	// then open Home, where the composer asks for the start mode before creating anything.
	const newChatHere = (subjectId: string) => {
		try { localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify({ subjectId, topicIds: [] })); } catch { /* best-effort */ }
		router.push(workspaceChatHref(subjectId, undefined));
	};
	return (
		<SubjectPanelView
			rows={rows}
			library={library}
			expanded={expanded}
			pathname={pathname}
			adding={adding}
			onToggle={toggle}
			onAddSubject={() => setAdding("subject")}
			onAddTopic={(subjectId) => setAdding(subjectId)}
			onCancelAdd={() => { setActionError(""); setAdding(""); }}
			onNewChat={newChatHere}
			onCreateSubject={(name) => apply({ action: "create-subject", name })}
			onCreateTopic={(subjectId, name) => apply({ action: "create-topic", subjectId, name })}
			onChanged={onChanged}
			error={actionError}
			ghostsVisible={ghostsVisible}
			onToggleGhosts={toggleGhosts}
			onAcceptSuggestion={(id) => apply({ action: "accept-suggestion", id })}
			onDismissSuggestion={(id) => apply({ action: "dismiss-suggestion", id })}
			onAcceptAll={() => apply({ action: "accept-all-suggestions" })}
			onDismissAll={() => apply({ action: "dismiss-all-suggestions" })}
		/>
	);
}
