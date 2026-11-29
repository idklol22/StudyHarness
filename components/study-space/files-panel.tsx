"use client";

/**
 * 01-T124 — presentational Files panel. Every value (including the callbacks)
 * arrives as a prop; the connected StudySpace owns persistence and fetching.
 * Subject folders come from the pure helpers in `@/src/core`.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
	ChevronDownIcon,
	ChevronRightIcon,
	FilePlus2Icon,
	FileTextIcon,
	LayersIcon,
	MessageSquarePlusIcon,
	PanelLeftCloseIcon,
	PanelLeftOpenIcon,
	PlusIcon,
	PresentationIcon,
	SearchIcon,
} from "lucide-react";
import {
	filterFiles,
	groupFilesBySubject,
	pageCountLabel,
	subjectColor,
	type FileEntry,
	type FileKind,
	type Library,
	type OnOpenFile,
} from "@/src/core";
import { subjectColorCss } from "@/components/study/subject-color";
import { searchNotes, type NoteDocument, type NoteSearchResult } from "@/src/core/study-space/note-search.ts";
import { BUILTIN_TEMPLATES, renderTemplate, type NoteTemplate } from "@/src/core/study-space/note-templates.ts";
import styles from "./study-space.module.css";
import noteStyles from "./tiles/note-tile.module.css";

/** Width limits and the double-click reset, shared with the container's stored state. */
export const FILES_MIN_WIDTH = 220;
export const FILES_MAX_WIDTH = 360;
export const FILES_DEFAULT_WIDTH = 280;

/** Everything the panel needs; the pure StudySpaceView passes it straight through. */
export interface FilesPanelState {
	width: number;
	collapsed: boolean;
	query: string;
	loading: boolean;
	narrow: boolean;
	onQueryChange: (value: string) => void;
	onToggleCollapsed: () => void;
	onResize: (width: number) => void;
	onResetWidth: () => void;
	onClose: () => void;
	/** T129 — create a new note in this subject folder (also used by the toolbar). */
	onNewNote: (subjectId: string) => void;
	/** FIX B2 — create a note already seeded with a template's Markdown. */
	onNewNoteFromTemplate?: (subjectId: string, template: NoteTemplate, markdown: string) => void;
	/** FIX B2 — highlight the subject (and optional tag) the learner is in. */
	currentSubjectId?: string;
	currentTag?: string;
}

function KindIcon({ kind }: { kind: FileKind }) {
	const Icon = kind === "slides" ? PresentationIcon : kind === "generated" ? LayersIcon : FileTextIcon;
	return <Icon className={styles.fileIcon} aria-hidden="true" />;
}

export interface FilesPanelProps {
	library: Library;
	state: FilesPanelState;
	onOpenFile: OnOpenFile;
	/** Opens a Workspace chat tile (T130, 01-T146). The folder's subject is a
	 *  tile hint only — the chat itself starts unplaced and infers its scope. */
	onOpenChat?: (subjectId: string | undefined, opts?: { newColumn?: boolean; focus?: boolean }) => void;
	/** FIX B2 — loaded note texts for title/body search. */
	notes?: NoteDocument[];
	/** FIX B2 — user templates from the caller's templates folder. */
	userTemplates?: NoteTemplate[];
	/** FIX B2 — optional server-side note search; falls back to local `notes`. */
	onNoteSearch?: (query: string) => Promise<NoteSearchResult[]>;
}

export function FilesPanel({ library, state, onOpenFile, onOpenChat, notes, userTemplates, onNoteSearch }: FilesPanelProps) {
	const groups = useMemo(
		() => filterFiles(groupFilesBySubject(library), state.query),
		[library, state.query],
	);
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
	const [noteQuery, setNoteQuery] = useState("");
	const [templateMenu, setTemplateMenu] = useState<string | null>(null);
	const drag = useRef<{ startX: number; startWidth: number } | null>(null);
	const searching = state.query.trim() !== "";
	const expanded = (key: string) => searching || !collapsed.has(key);
	const toggle = (key: string) => setCollapsed((old) => {
		const next = new Set(old);
		if (next.has(key)) next.delete(key); else next.add(key);
		return next;
	});
	const [remoteResults, setRemoteResults] = useState<NoteSearchResult[] | null>(null);
	useEffect(() => {
		const query = noteQuery.trim();
		if (!query || !onNoteSearch) { setRemoteResults(null); return; }
		let cancelled = false;
		void onNoteSearch(query)
			.then((rows) => { if (!cancelled) setRemoteResults(rows); })
			.catch(() => { if (!cancelled) setRemoteResults(null); });
		return () => { cancelled = true; };
	}, [noteQuery, onNoteSearch]);
	const results = useMemo(() => remoteResults ?? searchNotes(notes ?? [], noteQuery), [remoteResults, notes, noteQuery]);
	const templates = useMemo(() => [...BUILTIN_TEMPLATES, ...(userTemplates ?? [])], [userTemplates]);

	const fileRow = (entry: FileEntry) => (
		<button
			key={entry.id}
			type="button"
			className={styles.file}
			title={entry.title}
			onClick={(event) => open(entry, event)}
		>
			<KindIcon kind={entry.kind} />
			<span className={styles.fileName}>{entry.title}</span>
			<span className={styles.pages}>{pageCountLabel(entry)}</span>
		</button>
	);

	const open = (entry: FileEntry, event: ReactMouseEvent<HTMLButtonElement>) => {
		if (event.ctrlKey || event.metaKey) onOpenFile(entry, { newColumn: true, focus: false });
		else onOpenFile(entry);
		// A narrow overlay must get out of the way once a file is chosen.
		if (state.narrow) state.onClose();
	};

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		event.preventDefault();
		drag.current = { startX: event.clientX, startWidth: state.width };
		event.currentTarget.setPointerCapture(event.pointerId);
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!drag.current) return;
		const next = drag.current.startWidth + (event.clientX - drag.current.startX);
		state.onResize(Math.max(FILES_MIN_WIDTH, Math.min(FILES_MAX_WIDTH, Math.round(next))));
	};

	const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		drag.current = null;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
	};

	if (state.collapsed) {
		return (
			<aside className={`${styles.panel} ${styles.collapsed}`} aria-label="Files">
				<button
					type="button"
					aria-label="Open files"
					className={styles.collapsedButton}
					onClick={state.onToggleCollapsed}
				>
					<PanelLeftOpenIcon size={20} aria-hidden="true" />
				</button>
				<span className={styles.verticalLabel}>Files</span>
			</aside>
		);
	}

	return (
		<aside
			className={`${styles.panel} ${styles.expanded}`}
			// In narrow mode the media query owns the overlay width.
			style={state.narrow ? undefined : { width: state.width }}
			aria-label="Files"
		>
			<div className={styles.panelHeader}>
				<span className={styles.panelTitle}>FILES</span>
				<button
					type="button"
					aria-label="Collapse files"
					className={styles.collapseButton}
					onClick={state.onToggleCollapsed}
				>
					<PanelLeftCloseIcon size={14} aria-hidden="true" />
				</button>
			</div>

			<label className={styles.search}>
				<SearchIcon size={14} aria-hidden="true" />
				<input
					type="search"
					className={styles.searchInput}
					placeholder="Filter files"
					aria-label="Filter files"
					value={state.query}
					onChange={(event) => state.onQueryChange(event.target.value)}
				/>
			</label>
			<label className={styles.search}>
				<SearchIcon size={14} aria-hidden="true" />
				<input
					type="search"
					className={styles.searchInput}
					placeholder="Search notes"
					aria-label="Search notes"
					data-testid="note-search-input"
					value={noteQuery}
					onChange={(event) => setNoteQuery(event.target.value)}
				/>
			</label>
			{noteQuery.trim() !== "" && (
				<div className={styles.noteResults} data-testid="note-search-results" role="list">
					{!notes?.length && <p className={styles.empty}>No notes are open to search.</p>}
					{results.length === 0 && notes?.length ? <p className={styles.empty}>No matching notes.</p> : null}
					{results.map((result) => (
						<button key={result.id} type="button" role="listitem" className={styles.noteResult}
							title={`${result.title} — ${result.snippet}`}
							onClick={(event) => open({
								id: result.id, subjectId: result.subjectId, title: result.title,
								kind: "note", pageCount: 0,
							}, event)}>
							<span className={styles.fileName}>{result.title}</span>
							<span className={styles.searchSnippet}>{result.snippet}</span>
							<span className={styles.searchSubject}>
								{library.subjects.find((subject) => subject.id === result.subjectId)?.name ?? result.subjectId}
							</span>
						</button>
					))}
				</div>
			)}

			<div className={styles.folders}>
				{state.loading ? (
					<p className={styles.loading}>Loading files…</p>
				) : groups.length === 0 ? (
					<p className={styles.empty}>No files yet. Add subjects and materials from Subjects.</p>
				) : (
					groups.map((group) => {
						const subjectKey = `subject:${group.subjectId}`;
						const topics = library.topics.filter((topic) => topic.subjectId === group.subjectId);
						const topicFiles = new Map<string, FileEntry[]>();
						const looseFiles: FileEntry[] = [];
						for (const entry of group.files) {
							const topicId = library.materials.find((material) => material.id === entry.id)?.scope.topicId;
							if (topicId && topics.some((topic) => topic.id === topicId)) {
								topicFiles.set(topicId, [...(topicFiles.get(topicId) ?? []), entry]);
							} else looseFiles.push(entry);
						}
						return (
							<section key={group.subjectId} className={styles.folder} aria-label={group.name}>
								<div className={styles.subject}>
									<button
										type="button"
										className={styles.treeToggle}
										aria-label={`Toggle ${group.name}`}
										aria-expanded={expanded(subjectKey)}
										onClick={() => toggle(subjectKey)}
									>
										{expanded(subjectKey) ? <ChevronDownIcon size={12} aria-hidden="true" /> : <ChevronRightIcon size={12} aria-hidden="true" />}
									</button>
									<span
										aria-hidden="true"
										className={styles.dot}
										style={{ background: subjectColorCss(subjectColor(library.subjects, group.subjectId)) }}
									/>
									<span className={styles.subjectName}>{group.name}</span>
									{state.currentSubjectId === group.subjectId && <span className={styles.currentChip}>Current</span>}
									{state.currentTag && <span className={styles.currentChip}>{state.currentTag}</span>}
									<span className={styles.count}>{group.files.length}</span>
									<button
										type="button"
										className={noteStyles.newNoteButton}
										aria-label={`New note in ${group.name}`}
										title="New note"
										onClick={() => state.onNewNote(group.subjectId)}
									>
										<PlusIcon size={14} aria-hidden="true" />
									</button>
									<button
										type="button"
										className={noteStyles.newNoteButton}
										aria-label={`New note from template in ${group.name}`}
										data-testid="new-note-template"
										title="New note from template"
										aria-expanded={templateMenu === group.subjectId}
										onClick={() => setTemplateMenu(templateMenu === group.subjectId ? null : group.subjectId)}
									>
										<FilePlus2Icon size={14} aria-hidden="true" />
									</button>
									{templateMenu === group.subjectId && (
										<div className={styles.templateMenu} role="menu" aria-label="Note templates" data-testid="template-menu">
											{templates.map((template) => (
												<button key={template.id} type="button" role="menuitem" data-testid="template-option"
													onClick={() => {
														const markdown = renderTemplate(template);
														if (state.onNewNoteFromTemplate) state.onNewNoteFromTemplate(group.subjectId, template, markdown);
														else state.onNewNote(group.subjectId);
														setTemplateMenu(null);
													}}>
													<span>{template.label}</span>
													<small>{template.description}</small>
												</button>
											))}
										</div>
									)}
									{onOpenChat && (
										<button
											type="button"
											className={styles.folderChatButton}
											aria-label={`New chat in ${group.name}`}
											title="New chat here"
											onClick={(event) => { event.stopPropagation(); onOpenChat(group.subjectId, { focus: true }); if (state.narrow) state.onClose(); }}
										>
											<MessageSquarePlusIcon size={13} aria-hidden="true" />
										</button>
									)}
								</div>
								{expanded(subjectKey) && (
									<div className={styles.treeChildren}>
										{topics.map((topic) => {
											const topicKey = `topic:${topic.id}`;
											const files = topicFiles.get(topic.id) ?? [];
											if (searching && !files.length) return null;
											return (
												<div key={topic.id} className={styles.topic}>
													<button type="button" className={styles.topicRow} data-testid="topic-node"
														aria-label={`Toggle ${topic.name}`} aria-expanded={expanded(topicKey)}
														onClick={() => toggle(topicKey)}>
														{expanded(topicKey) ? <ChevronDownIcon size={11} aria-hidden="true" /> : <ChevronRightIcon size={11} aria-hidden="true" />}
														<LayersIcon size={12} className={styles.fileIcon} aria-hidden="true" />
														<span className={styles.topicName}>{topic.name}</span>
														<span className={styles.count}>{files.length}</span>
													</button>
													{expanded(topicKey) && files.map(fileRow)}
												</div>
											);
										})}
										{looseFiles.map(fileRow)}
									</div>
								)}
							</section>
						);
					})
				)}
			</div>

			<div
				className={styles.dividerPanel}
				role="separator"
				aria-orientation="vertical"
				aria-label="Resize files panel"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
				onDoubleClick={state.onResetWidth}
			/>
		</aside>
	);
}
