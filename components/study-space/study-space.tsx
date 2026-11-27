"use client";

/**
 * 01-T124 — the study-space shell. `StudySpaceView` is pure: it receives the
 * library, all Files-panel state and the open-file callback, so it can be
 * static-rendered without a router, a browser or a provider. `StudySpace` is
 * the connected container: it reads the library through the existing
 * `useLibrary()` hook (GET /api/study/library, refetched on `sources-changed`)
 * and persists the panel's width/collapsed under `lh.studyspace.v1`.
 *
 * T125 will extend the SAME stored record with columns/tiles and replace the
 * open-file stub with real tile insertion; this task only wires the seam.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { FolderOpenIcon } from "lucide-react";
import { useLibrary } from "@/components/study/subject-panel";
import { useServerEvent } from "@/components/server-events";
import type { Library, OnOpenFile } from "@/src/core";
import { FILES_DEFAULT_WIDTH, FilesPanel, type FilesPanelState } from "./files-panel";
import styles from "./study-space.module.css";

export const STUDY_SPACE_STORAGE_KEY = "lh.studyspace.v1";

/** useLibrary swallows a failed fetch; settle to the empty state instead of spinning forever. */
const LOADING_SETTLE_MS = 1200;

interface StoredFiles {
	width: number;
	collapsed: boolean;
}

const defaultFiles = (): StoredFiles => ({ width: FILES_DEFAULT_WIDTH, collapsed: false });

function readFiles(): StoredFiles {
	const fallback = defaultFiles();
	try {
		const raw: unknown = JSON.parse(localStorage.getItem(STUDY_SPACE_STORAGE_KEY) ?? "{}");
		const files = raw && typeof raw === "object" && !Array.isArray(raw)
			? (raw as { files?: unknown }).files
			: undefined;
		if (!files || typeof files !== "object" || Array.isArray(files)) return fallback;
		const width = (files as { width?: unknown }).width;
		const collapsed = (files as { collapsed?: unknown }).collapsed;
		return {
			width: typeof width === "number" && Number.isFinite(width) && width >= 220 && width <= 360 ? width : fallback.width,
			collapsed: typeof collapsed === "boolean" ? collapsed : fallback.collapsed,
		};
	} catch {
		return fallback;
	}
}

function writeFiles(files: StoredFiles): void {
	try {
		const raw: unknown = JSON.parse(localStorage.getItem(STUDY_SPACE_STORAGE_KEY) ?? "{}");
		const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
		localStorage.setItem(STUDY_SPACE_STORAGE_KEY, JSON.stringify({ ...record, files }));
	} catch {
		// Storage can be unavailable (private mode / SSR): never break the shell.
	}
}

export interface StudySpaceViewProps {
	library: Library;
	filesPanel: FilesPanelState;
	onOpenFile: OnOpenFile;
}

/** Pure shell — no hooks, no router, no browser access. */
export function StudySpaceView({ library, filesPanel, onOpenFile }: StudySpaceViewProps) {
	return (
		<div className={`flex h-dvh min-w-0 flex-col overflow-x-hidden bg-background text-foreground ${styles.shell}`}>
			<header className={`h-11 shrink-0 ${styles.header}`}>
				<h1 className={styles.headerTitle}>Workspace</h1>
			</header>
			<div className={`flex min-h-0 flex-1 ${styles.body}`}>
				<FilesPanel library={library} state={filesPanel} onOpenFile={onOpenFile} />
				<section className={`flex-1 min-w-0 ${styles.strip}`} aria-label="Workspace tiles">
					<FolderOpenIcon className={styles.stripIcon} aria-hidden="true" />
					<p className={styles.stripText}>No tiles open. Pick a file from Files.</p>
				</section>
			</div>
		</div>
	);
}

/** The connected container — the only StudySpace code that reads hooks/browser state. */
export function StudySpace() {
	const { library, refresh } = useLibrary();
	useServerEvent("sources-changed", refresh);

	const [files, setFiles] = useState<StoredFiles>(defaultFiles);
	const [query, setQuery] = useState("");
	const [loading, setLoading] = useState(true);
	const [narrow, setNarrow] = useState(false);

	// SSR renders the defaults; read localStorage only after mount so the first
	// client frame matches the server frame (no hydration warning / width flash).
	const filesLoaded = useRef(false);
	useEffect(() => {
		setFiles(readFiles());
		filesLoaded.current = true;
	}, []);
	useEffect(() => {
		if (!filesLoaded.current) return;
		writeFiles(files);
	}, [files]);

	// The library object changes once the first fetch lands (even for an empty
	// library). A timeout covers the silent-failure path so the panel shows its
	// empty state rather than a permanent "Loading files…".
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

	const onToggleCollapsed = useCallback(() => setFiles((f) => ({ ...f, collapsed: !f.collapsed })), []);
	const onResize = useCallback((width: number) => setFiles((f) => ({ ...f, width })), []);
	const onResetWidth = useCallback(() => setFiles((f) => ({ ...f, width: FILES_DEFAULT_WIDTH })), []);
	const onClose = useCallback(() => setFiles((f) => ({ ...f, collapsed: true })), []);

	// T125 replaces this stub with tile insertion / focus handling.
	const insertTile = useCallback<OnOpenFile>(() => {}, []);
	const onOpenFile = useCallback<OnOpenFile>((entry, opts) => {
		insertTile(entry, opts);
		if (narrow) onClose();
	}, [insertTile, narrow, onClose]);

	const filesPanel: FilesPanelState = {
		width: files.width,
		collapsed: files.collapsed,
		query,
		loading,
		narrow,
		onQueryChange: setQuery,
		onToggleCollapsed,
		onResize,
		onResetWidth,
		onClose,
	};

	return <StudySpaceView library={library} filesPanel={filesPanel} onOpenFile={onOpenFile} />;
}
