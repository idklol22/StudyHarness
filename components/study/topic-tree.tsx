"use client";

/**
 * 02-T161 — the subject/topic tree. Rows are the shared `TreeRow` / `TreeDisclosure` / `TreeGuide`
 * primitives (36px indent per depth), with collapse state per subject in localStorage and inline
 * create/rename/delete controls. The tree is display-only with respect to files and chats: it never
 * reorders or hides a topic when a file changes, because the order comes from `childrenOf`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { EllipsisIcon, GitBranchIcon, PlusIcon } from "lucide-react";
import {
	descendantTopicIds, materialsIn, topicBranch, topicDepth, topicsOf, topLevelTopicsOf,
	type Library, type Topic,
} from "@/src/core";
import { TreeDisclosure, TreeGuide, TreeRow, treeBranchLayout } from "@/components/tree-presentation";
import { ProvenanceLegend, provenanceProps } from "./provenance";
import { TopicDeleteDialog } from "./topic-delete-dialog";
import type { DeleteMode } from "@/src/core";

export interface TopicTreeProps {
	library: Library | null;
	subjectId: string;
	/** The open path is expanded by default and the row is marked current. */
	activeTopicId?: string;
	/** POST helper; the returned library (when present) is handed to `onLibrary`. */
	act: (body: unknown) => Promise<unknown>;
	onLibrary: (library: Library) => void;
	/** The legacy Topics tab keeps its own "Add topic" form. */
	showRootAdd?: boolean;
	compact?: boolean;
	className?: string;
}

const keyOf = (subjectId: string) => `lh.topictree.${subjectId}`;
const focusListeners = new Set<(subjectId: string, topicId: string) => void>();

/** Ask every mounted tree for this subject to expand and focus a newly created subtopic row. */
export function focusStudyTopic(subjectId: string, topicId: string): void {
	for (const listener of focusListeners) listener(subjectId, topicId);
}

/** Ancestors of a topic, root first — the default open path. */
function pathTo(library: Library | null, id: string | undefined): string[] {
	if (!library || !id) return [];
	const byId = new Map(library.topics.map((t) => [t.id, t]));
	const out: string[] = [];
	const seen = new Set<string>();
	let cur = byId.get(id);
	while (cur && !seen.has(cur.id)) {
		seen.add(cur.id);
		out.unshift(cur.id);
		cur = cur.parentId ? byId.get(cur.parentId) : undefined;
	}
	return out;
}

export function TopicTree({ library, subjectId, activeTopicId, act, onLibrary, showRootAdd = true, compact = false, className }: TopicTreeProps) {
	const root = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState<Set<string>>(() => new Set(pathTo(library, activeTopicId)));
	const [hydrated, setHydrated] = useState(false);
	const [focusedId, setFocusedId] = useState<string | null>(activeTopicId ?? null);
	const [addingUnder, setAddingUnder] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [menuId, setMenuId] = useState<string | null>(null);
	const [movingId, setMovingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
	const [error, setError] = useState("");

	const topics = useMemo(() => (library ? topicsOf(library, subjectId) : []), [library, subjectId]);
	const byId = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
	const roots = useMemo(() => (library ? topLevelTopicsOf(library, subjectId) : []), [library, subjectId]);
	const children = useCallback((parentId: string | null) => {
		if (!library) return [];
		return topics.filter((t) => (t.parentId ?? null) === parentId);
	}, [library, topics]);
	const visible = useMemo(() => {
		const out: Array<{ topic: Topic; depth: number }> = [];
		const walk = (list: Topic[], depth: number) => {
			for (const t of list) {
				out.push({ topic: t, depth });
				if (open.has(t.id)) walk(children(t.id), depth + 1);
			}
		};
		walk(roots, 0);
		return out;
	}, [roots, open, children]);

	// Per-subject persistence; a stored empty list is a real "all collapsed" choice.
	useEffect(() => {
		setHydrated(false);
		try {
			const raw = localStorage.getItem(keyOf(subjectId));
			if (raw) {
				const ids: unknown = JSON.parse(raw);
				if (Array.isArray(ids)) setOpen(new Set(ids.filter((id): id is string => typeof id === "string")));
			}
		} catch { /* private mode / corrupt data: keep the default path */ }
		setHydrated(true);
	}, [subjectId]);
	useEffect(() => {
		if (!hydrated) return;
		try { localStorage.setItem(keyOf(subjectId), JSON.stringify([...open])); } catch { /* best effort */ }
	}, [hydrated, open, subjectId]);
	const libraryRef = useRef(library);
	libraryRef.current = library;
	useEffect(() => {
		if (!activeTopicId) return;
		// Only a new active path (or subject) re-expands. A background file/chat refresh
		// must not undo a manual collapse.
		setOpen((prev) => new Set([...prev, ...pathTo(libraryRef.current, activeTopicId)]));
	}, [activeTopicId, subjectId]);

	const toggle = useCallback((id: string, force?: boolean) => setOpen((prev) => {
		const next = new Set(prev);
		const value = force ?? !next.has(id);
		if (value) next.add(id); else next.delete(id);
		return next;
	}), []);
	const rows = useCallback(() => Array.from(root.current?.querySelectorAll<HTMLElement>("[data-topic-id]") ?? []), []);
	const focusRow = useCallback((id: string) => {
		setFocusedId(id);
		// Defer to the frame after the row is painted; browser-only so headless markup stays inert.
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => { rows().find((el) => el.dataset.topicId === id)?.focus?.(); });
	}, [rows]);

	// A promoted idea's new subtopic gets focus in the tree (IdeasSection calls focusStudyTopic).
	useEffect(() => {
		const listener = (sid: string, topicId: string) => {
			if (sid !== subjectId) return;
			setOpen((prev) => new Set([...prev, ...pathTo(library, topicId)]));
			focusRow(topicId);
		};
		focusListeners.add(listener);
		return () => { focusListeners.delete(listener); };
	}, [subjectId, library, focusRow]);

	const send = async (body: unknown): Promise<{ library?: Library; error?: string; topic?: Topic } | undefined> => {
		setError("");
		const r = await act(body);
		if (r && typeof r === "object") {
			const result = r as { library?: Library; error?: string; topic?: Topic };
			if (result.error) { setError(result.error); return result; }
			if (result.library) onLibrary(result.library);
			return result;
		}
		return undefined;
	};

	const creating = useRef(false);
	const create = async (parentId: string | null, value = name) => {
		const clean = value.trim();
		if (!clean || creating.current) return;
		creating.current = true;
		let r: Awaited<ReturnType<typeof send>>;
		try { r = await send({ action: "create-topic", subjectId, name: clean, ...(parentId ? { parentId } : {}) }); }
		finally { creating.current = false; }
		if (r?.error) return;
		setName(""); setAddingUnder(null);
		if (r?.topic) { if (parentId) setOpen((prev) => new Set([...prev, parentId])); focusRow(r.topic.id); }
	};
	const startAdd = (parentId: string | null) => { setName(""); setAddingUnder(parentId ?? "__root__"); queueMicrotask(() => inputRef.current?.focus?.()); };

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		// The inline input, move select, action buttons and the nested link own their keys:
		// Enter there creates/cancels/navigates instead of toggling this row, and arrows
		// must move the caret, not the tree focus.
		if ((event.target as HTMLElement | null)?.closest("input, select, button, a")) return;
		const list = visible.map((v) => v.topic.id);
		const at = focusedId ? list.indexOf(focusedId) : -1;
		const current = focusedId ? byId.get(focusedId) : undefined;
		if (event.key === "ArrowDown" && list.length) { event.preventDefault(); focusRow(list[Math.min(list.length - 1, at + 1)]!); }
		else if (event.key === "ArrowUp" && list.length) { event.preventDefault(); focusRow(list[Math.max(0, at - 1)]!); }
		else if (event.key === "ArrowRight" && current) { event.preventDefault(); setOpen((prev) => new Set([...prev, current.id])); }
		else if (event.key === "ArrowLeft" && current) {
			event.preventDefault();
			if (open.has(current.id)) toggle(current.id, false);
			else if (current.parentId) focusRow(current.parentId);
		} else if (event.key === "Enter" && current) { event.preventDefault(); toggle(current.id); }
	};

	const moveOptions = topics.filter((t) => {
		if (!movingId || t.id === movingId) return false;
		return !descendantTopicIds(library ?? { version: 1, subjects: [], topics: [], materials: [] }, movingId).includes(t.id);
	});
	// Roving tabindex: with nothing focused the first visible row is the tab stop.
	const firstVisibleId = visible[0]?.topic.id;

	return (
		<div className={className}>
			<div ref={root} role="tree" aria-label="Topics" data-testid="topic-tree"
				className="flex min-w-0 flex-col font-ui text-sm outline-none" onKeyDown={onKeyDown}>
				<ProvenanceLegend lib={library} subjectId={subjectId} />
				{!topics.length && <p data-testid="topic-tree-empty" className="px-1 text-xs text-muted-foreground">No topics yet.</p>}
				{visible.map(({ topic, depth }) => {
					const kids = children(topic.id);
					const expanded = open.has(topic.id);
					const fileCount = library ? materialsIn(library, { subjectId, topicId: topic.id }).length : 0;
					return (
						<div key={topic.id} {...treeBranchLayout()}>
							<TreeRow depth={depth} role="treeitem" aria-label={topic.name} {...provenanceProps(library, topic.id)} aria-expanded={kids.length ? expanded : undefined}
								data-topic-id={topic.id} data-depth={depth}
								tabIndex={focusedId ? (focusedId === topic.id ? 0 : -1) : (firstVisibleId === topic.id ? 0 : -1)}
								className={`group min-h-7 cursor-pointer rounded outline-none text-[14px] focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-[859px]:min-h-10 ${compact ? "py-1" : ""} ${activeTopicId === topic.id ? "bg-accent/40" : ""}`}
								onFocus={() => setFocusedId(topic.id)}
								onClick={() => { setFocusedId(topic.id); if (kids.length) toggle(topic.id); }}
								selectionColumn={false}
								disclosure={kids.length ? <TreeDisclosure aria-label={`Toggle ${topic.name}`} className="motion-reduce:transition-none [&>svg]:motion-reduce:transition-none" open={expanded}
									onClick={(e) => { e.stopPropagation(); toggle(topic.id); }} /> : <span aria-hidden="true" className="h-5 w-3.5 shrink-0" />}
								trailing={<span className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
									<span className="text-[11px] text-muted-foreground" data-testid="topic-file-count">{fileCount}</span>
									<button type="button" aria-label={`Add subtopic to ${topic.name}`} data-testid="topic-add-subtopic"
										onClick={(e) => { e.stopPropagation(); startAdd(topic.id); }} className="flex size-6 items-center justify-center rounded hover:bg-accent"><PlusIcon className="size-3.5" /></button>
									<button type="button" aria-label={`More options for ${topic.name}`} data-testid="topic-menu"
										onClick={(e) => { e.stopPropagation(); setMenuId(menuId === topic.id ? null : topic.id); }} className="flex size-6 items-center justify-center rounded hover:bg-accent"><EllipsisIcon className="size-3.5" /></button>
								</span>}>
								<Link href={`/subjects/${subjectId}/${topic.id}`} onClick={(e) => e.stopPropagation()}
									className={`block min-w-0 truncate ${activeTopicId === topic.id ? "font-medium text-foreground" : "text-foreground/90"}`}>
									{topic.name}
								</Link>
							</TreeRow>
							{menuId === topic.id && (
								<div role="menu" data-testid="topic-menu-panel" className="ml-9 flex flex-col rounded-md border bg-card p-1 text-xs shadow-sm">
									<button type="button" role="menuitem" data-testid="topic-move" onClick={() => { setMovingId(topic.id); setMenuId(null); }} className="rounded px-2 py-1 text-left hover:bg-accent">Move to…</button>
									<button type="button" role="menuitem" data-testid="topic-delete" onClick={() => { setDeleting({ id: topic.id, name: topic.name }); setMenuId(null); }} className="rounded px-2 py-1 text-left text-destructive hover:bg-accent">Delete…</button>
								</div>
							)}
							{movingId === topic.id && (
								<select aria-label="Move to" data-testid="topic-move-select" value="" className={`${inputClass} ml-9`}
									onChange={(e) => { const pid = e.target.value || null; void send({ action: "move-topic", id: topic.id, parentId: pid }); setMovingId(null); }}>
									<option value="">Top level</option>
									{moveOptions.map((t) => <option key={t.id} value={t.id}>{"— ".repeat(Math.max(0, topicDepth(library ?? { version: 1, subjects: [], topics: [], materials: [] }, t.id) - 1))}{t.name}</option>)}
								</select>
							)}
							{expanded && kids.length > 0 && <TreeGuide selectionColumn={false} depth={depth} aria-hidden="true" />}
							{addingUnder === topic.id && (
								<input ref={inputRef} value={name} data-testid="subtopic-name" aria-label={`Subtopic name under ${topic.name}`} maxLength={120}
									placeholder="Subtopic name" className={`${inputClass} ml-9`}
									onChange={(e) => setName(e.target.value)}
									onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const typed = inputRef.current?.value ?? name; setName(typed); void create(topic.id, typed); } else if (e.key === "Escape") { e.preventDefault(); setAddingUnder(null); } }} />
							)}
						</div>
					);
				})}
				{showRootAdd && !topics.length && addingUnder === "__root__" && (
					<input ref={inputRef} value={name} data-testid="topic-name" aria-label="New topic name" maxLength={120} placeholder="New topic"
						className={inputClass}
						onChange={(e) => setName(e.target.value)}
						onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const typed = inputRef.current?.value ?? name; setName(typed); void create(null, typed); } else if (e.key === "Escape") { e.preventDefault(); setAddingUnder(null); } }} />
				)}
			</div>
			{showRootAdd && addingUnder !== "__root__" && (
				<button type="button" data-testid="topic-tree-add" aria-label="Add topic"
					onClick={() => startAdd(null)} className="mt-1 inline-flex h-7 items-center gap-1 rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"><PlusIcon className="size-3.5" />Add topic</button>
			)}
			{error && <p role="alert" data-testid="topic-tree-error" className="px-1 text-xs text-destructive">{error}</p>}
			<TopicDeleteDialog topic={deleting} {...(deleting && library ? {
				subtopics: Math.max(0, topicBranch(library, deleting.id).topicIds.length - 1),
				files: topicBranch(library, deleting.id).materials.length,
			} : {})} onClose={() => setDeleting(null)} onDeleted={(_id, _mode: DeleteMode, lib) => onLibrary(lib as Library)} />
		</div>
	);
}

const inputClass = "h-7 w-[240px] max-w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus-visible:border-ring";

/** Small badge used by hosts that want an explicit icon next to the tree heading. */
export function TopicTreeHeadingIcon() { return <GitBranchIcon className="size-4 text-muted-foreground" />; }
