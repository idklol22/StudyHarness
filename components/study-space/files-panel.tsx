"use client";

/**
 * 01-T124 — presentational Files panel. Every value (including the callbacks)
 * arrives as a prop; the connected StudySpace owns persistence and fetching.
 * Subject folders come from the pure helpers in `@/src/core`.
 */
import { useMemo, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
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
}

export function FilesPanel({ library, state, onOpenFile, onOpenChat }: FilesPanelProps) {
	const groups = useMemo(
		() => filterFiles(groupFilesBySubject(library), state.query),
		[library, state.query],
	);
	const drag = useRef<{ startX: number; startWidth: number } | null>(null);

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

			<div className={styles.folders}>
				{state.loading ? (
					<p className={styles.loading}>Loading files…</p>
				) : groups.length === 0 ? (
					<p className={styles.empty}>No files yet. Add subjects and materials from Subjects.</p>
				) : (
					groups.map((group) => (
						<section key={group.subjectId} className={styles.folder} aria-label={group.name}>
							<div className={styles.subject}>
								<span
									aria-hidden="true"
									className={styles.dot}
									style={{ background: subjectColorCss(subjectColor(library.subjects, group.subjectId)) }}
								/>
								<span className={styles.subjectName}>{group.name}</span>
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
							{group.files.map((entry) => (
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
							))}
						</section>
					))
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
