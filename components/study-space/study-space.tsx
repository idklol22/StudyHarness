"use client";

/**
 * 03-T125 — the connected study-space shell. One persisted `StudySpaceState`
 * (under the single `lh.studyspace.v1` key) drives the Files panel and the
 * scrolling tile strip. All layout rules live in the pure core module; this
 * file only wires library data, browser state, persistence and shortcuts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
	makeTileId,
	readStudySpace,
	readingOrder,
	STUDY_SPACE_STORAGE_KEY,
	studySpaceReducer,
	visibleContext,
	writeStudySpace,
	type FileEntry,
	type Library,
	type OpenTileOptions,
	type StudySpaceAction,
	type StudySpaceApi,
	type StudySpaceState,
	type TileRef,
} from "@/src/core";
import { useLibrary } from "@/components/study/subject-panel";
import { useServerEvent } from "@/components/server-events";
import { FILES_DEFAULT_WIDTH, FilesPanel, type FilesPanelState } from "./files-panel";
import { StudySpaceProvider } from "./tile-registry.tsx";
import { TileStrip } from "./tile-strip.tsx";
import type { DragDescriptor } from "./tile-strip.tsx";
import "./tiles/placeholder-tile.tsx";
import styles from "./study-space.module.css";

export { STUDY_SPACE_STORAGE_KEY };

/** useLibrary swallows a failed fetch; settle to the empty state instead of spinning forever. */
const LOADING_SETTLE_MS = 1200;

const isTypingTarget = (target: EventTarget | null): boolean => {
	const element = target as HTMLElement | null;
	if (!element || typeof element.tagName !== "string") return false;
	const tag = element.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return element.isContentEditable || element.getAttribute("contenteditable") === "true";
};

export interface StudySpaceViewProps {
	library: Library;
	state: StudySpaceState;
	filesPanel: FilesPanelState;
	dragging: DragDescriptor | null;
	pendingColumnId: string | null;
	onOpenFile: (entry: FileEntry, opts?: { newColumn?: boolean; focus?: boolean }) => void;
	onFocusColumn: (id: string) => void;
	onSetState: (id: string, partial: Record<string, unknown>) => void;
	onOpenTile: (ref: TileRef, opts?: OpenTileOptions) => void;
	onDispatch: (action: StudySpaceAction) => void;
	onDraggingChange: (next: DragDescriptor | null) => void;
}

/** Pure shell: no hooks, no router, no browser access beyond the strip itself. */
export function StudySpaceView({
	library,
	state,
	filesPanel,
	dragging,
	pendingColumnId,
	onOpenFile,
	onFocusColumn,
	onSetState,
	onOpenTile,
	onDispatch,
	onDraggingChange,
}: StudySpaceViewProps) {
	const api: StudySpaceApi = {
		tiles: readingOrder(state).map((id) => state.tiles[id]!).filter((tile): tile is TileRef => Boolean(tile)),
		openTile: onOpenTile,
		closeTile: (id) => onDispatch({ type: "close", id }),
		focusTile: (id) => onDispatch({ type: "focus", id }),
		visibleContext: () => visibleContext(state),
	};
	return (
		<div className={`flex h-dvh min-w-0 flex-col overflow-x-hidden bg-background text-foreground ${styles.shell}`}>
			<header className={`h-11 shrink-0 ${styles.header}`}>
				<h1 className={styles.headerTitle}>Workspace</h1>
			</header>
			<div className={`flex min-h-0 flex-1 ${styles.body}`}>
				<FilesPanel library={library} state={filesPanel} onOpenFile={onOpenFile} />
				<StudySpaceProvider value={api}>
					<TileStrip
						state={state}
						library={library}
						pendingColumnId={pendingColumnId}
						dragging={dragging}
						onDispatch={onDispatch}
						onSetState={onSetState}
						onFocusColumn={onFocusColumn}
						onDraggingChange={onDraggingChange}
					/>
				</StudySpaceProvider>
			</div>
			{state.overviewOpen && (
				<div className={styles.overview} data-testid="study-overview">
					<div className={styles.overviewCard} role="dialog" aria-label="Workspace overview">
						<p className={styles.overviewTitle}>Overview</p>
						{api.tiles.length === 0 ? (
							<p className={styles.overviewEmpty}>No tiles open.</p>
						) : (
							api.tiles.map((tile) => (
								<button
									type="button"
									key={tile.id}
									className={styles.overviewRow}
									onClick={() => {
										onDispatch({ type: "focus", id: tile.id });
										onDispatch({ type: "setOverview", open: false });
									}}
								>
									<span className={styles.overviewKind}>{tile.kind}</span>
									<span className={styles.overviewName}>{tile.title}</span>
								</button>
							))
						)}
					</div>
				</div>
			)}
		</div>
	);
}

/** The connected container — the only StudySpace code that reads hooks/browser state. */
export function StudySpace() {
	const { library, refresh } = useLibrary();
	useServerEvent("sources-changed", refresh);

	const [state, setState] = useState<StudySpaceState>(() => readStudySpace());
	const [filter, setFilter] = useState("");
	const [dragging, setDragging] = useState<DragDescriptor | null>(null);
	const [pendingColumnId, setPendingColumnId] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [narrow, setNarrow] = useState(false);
	const stateRef = useRef(state);
	stateRef.current = state;

	const dispatch = useCallback((action: StudySpaceAction) => {
		setState((current) => studySpaceReducer(current, action));
	}, []);

	// Debounced persistence: a change cancels the previous pending write, and
	// unmount clears the last one.
	useEffect(() => {
		const timer = window.setTimeout(() => writeStudySpace(state), 250);
		return () => window.clearTimeout(timer);
	}, [state]);

	// One capture-phase listener: the global registry in KeyboardShortcuts is a
	// bubble listener, so the chords below never reach it. The `?` cheat sheet
	// and all `ws-*` mod+alt chords stay owned by that global registry.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (isTypingTarget(event.target)) return;
			const mod = event.ctrlKey || event.metaKey;
			const key = event.key.toLowerCase();
			const current = stateRef.current;
			if (mod && !event.altKey && (key === "arrowleft" || key === "arrowright")) {
				event.preventDefault();
				event.stopPropagation();
				const direction = key === "arrowleft" ? -1 : 1;
				dispatch(event.shiftKey ? { type: "moveFocusedColumn", direction } : { type: "moveFocus", direction });
				return;
			}
			if (mod && !event.shiftKey && !event.altKey && key === "r") {
				event.preventDefault();
				event.stopPropagation();
				const focused = current.focusedTileId;
				const column = focused ? current.columns.find((candidate) => candidate.tileIds.includes(focused)) : undefined;
				if (column) dispatch({ type: "cycleWidth", columnId: column.id });
				return;
			}
			if (mod && !event.shiftKey && !event.altKey && key === "o") {
				event.preventDefault();
				event.stopPropagation();
				dispatch({ type: "setOverview", open: !current.overviewOpen });
				return;
			}
			if (event.key === "Escape" && current.overviewOpen) {
				event.preventDefault();
				event.stopPropagation();
				dispatch({ type: "setOverview", open: false });
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [dispatch]);

	const firstLibrary = useRef(library);
	useEffect(() => {
		if (library !== firstLibrary.current) {
			setLoading(false);
			return;
		}
		const timer = window.setTimeout(() => setLoading(false), LOADING_SETTLE_MS);
		return () => window.clearTimeout(timer);
	}, [library]);

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia("(max-width: 719px)");
		const update = () => setNarrow(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);

	const onFocusColumn = useCallback((id: string) => setPendingColumnId(id), []);

	const onOpenFile = useCallback<NonNullable<StudySpaceViewProps["onOpenFile"]>>((entry, opts) => {
		const current = stateRef.current;
		const existing = Object.values(current.tiles).find((tile) => tile.fileId === entry.id);
		const ref: TileRef = {
			id: existing?.id ?? makeTileId(),
			kind: entry.kind,
			subjectId: entry.subjectId,
			fileId: entry.id,
			title: entry.title,
		};
		dispatch({
			type: "open",
			tile: ref,
			opts: {
				columnId: pendingColumnId ?? undefined,
				newColumn: opts?.newColumn,
				focus: opts?.focus,
			},
		});
		setPendingColumnId(null);
		if (narrow && !current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
	}, [dispatch, narrow, pendingColumnId]);

	/** Renderers never mutate a tile: a patch produces a fresh tile object. */
	const onSetState = useCallback((id: string, partial: Record<string, unknown>) => {
		setState((current) => {
			const tile = current.tiles[id];
			if (!tile) return current;
			return {
				...current,
				tiles: {
					...current.tiles,
					[id]: { ...tile, state: { ...(tile.state ?? {}), ...partial } },
				},
			};
		});
	}, []);

	const onOpenTile = useCallback((ref: TileRef, opts?: OpenTileOptions) => {
		const current = stateRef.current;
		if (opts?.stackOn) {
			dispatch({ type: "stackTile", id: ref.id, ontoId: opts.stackOn });
			return;
		}
		const columnId = typeof opts?.column === "number" ? current.columns[opts.column]?.id : undefined;
		dispatch({ type: "open", tile: ref, opts: { columnId, focus: opts?.focus } });
	}, [dispatch]);

	const filesPanel: FilesPanelState = {
		width: state.filesWidth,
		collapsed: state.filesCollapsed,
		query: filter,
		loading,
		narrow,
		onQueryChange: setFilter,
		onToggleCollapsed: () => dispatch({ type: "toggleFilesCollapsed" }),
		onResize: (width) => dispatch({ type: "setFilesWidth", width }),
		onResetWidth: () => dispatch({ type: "setFilesWidth", width: FILES_DEFAULT_WIDTH }),
		onClose: () => {
			if (!stateRef.current.filesCollapsed) dispatch({ type: "toggleFilesCollapsed" });
		},
	};

	return (
		<StudySpaceView
			library={library}
			state={state}
			filesPanel={filesPanel}
			dragging={dragging}
			pendingColumnId={pendingColumnId}
			onOpenFile={onOpenFile}
			onFocusColumn={onFocusColumn}
			onSetState={onSetState}
			onOpenTile={onOpenTile}
			onDispatch={dispatch}
			onDraggingChange={setDragging}
		/>
	);
}
