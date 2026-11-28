"use client";

/**
 * T145 / 01-T149 — the Markdown note tile. The tile slot owns the surface
 * (title bar, border, focus ring); this renderer fills the body with the
 * shared live-preview editor.
 *
 * A tile backed by a library `.md` material loads its text with the reader's
 * own loader (`lib/note-text.ts`) and saves through the reader's text route,
 * so the material keeps its id and its sha/bytes change in place. Notes whose
 * text lives in the tile state (the notes folder, generated notes, and the
 * first edit of a brand-new note) keep their original lifecycle.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	blocksToMarkdown,
	markdownToBlocks,
	noteSaveDecision,
	type Library,
	type Material,
	type NoteLoadState,
	type TileComponentProps,
	type TileRef,
} from "@/src/core";
import {
	findMarkdownMaterial,
	loadNoteText,
	markdownMaterialIn,
	noteTextSaveUrl,
} from "@/lib/note-text";
import {
	MarkdownEditor,
	type SaveStatus,
	type WikiCandidate,
} from "./note-editor.tsx";
import styles from "./note-tile.module.css";

const AUTOSAVE_MS = 600;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The draft is persisted with the layout; anything malformed resets to one empty paragraph. */
function readDraft(state: unknown): string {
	const raw = isRecord(state) ? state.markdown : undefined;
	return blocksToMarkdown(markdownToBlocks(typeof raw === "string" ? raw : ""));
}

const fileExtension = (name: string) => name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";

/** Library entries become the autocomplete/resolution candidates for `[[…]]`. */
export function noteWikiCandidates(library: Library | undefined, subjectId: string): WikiCandidate[] {
	if (!library) return [];
	return library.materials
		.filter((m) => m.scope.subjectId === subjectId)
		.map((m) => ({
			id: m.id,
			fileName: m.fileName,
			...(m.meta?.title ? { title: m.meta.title } : {}),
			subjectId: m.scope.subjectId,
		}));
}

/** Pure wire-shape adapter, exported for tests that exercise wiki navigation. */
export function wikiTileRef(
	candidate: WikiCandidate,
	target: { materialId: string; subjectId: string; kind: "pdf" | "slides" | "note" | "generated" },
): TileRef {
	return {
		id: `tile_${target.materialId}`,
		kind: target.kind,
		subjectId: target.subjectId,
		fileId: target.materialId,
		title: candidate.title || candidate.fileName.replace(/\.md$/i, ""),
		state: {},
	};
}

export function NoteTile({ tile, setState, openTile, library }: TileComponentProps) {
	const [markdown, setMarkdown] = useState<string>(() => readDraft(tile.state));
	const [status, setStatus] = useState<SaveStatus>("idle");
	const [notice, setNotice] = useState("");
	const [undo, setUndo] = useState<{ label?: string; onClick(): void } | undefined>();
	const stateFileId = typeof tile.state?.fileId === "string" ? tile.state.fileId : undefined;
	const tileFileId = typeof tile.fileId === "string" ? tile.fileId : undefined;
	// A tile with a file reference starts in `loading`: no autosave may go out
	// until the library pages (or the state-carried note) have been resolved.
	const [loadState, setLoadState] = useState<NoteLoadState>(() => tileFileId || stateFileId ? "loading" : "ready");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [loadAttempt, setLoadAttempt] = useState(0);
	const [sourceMaterialId, setSourceMaterialId] = useState<string | undefined>();

	const markdownRef = useRef(markdown);
	markdownRef.current = markdown;
	const loadStateRef = useRef(loadState);
	loadStateRef.current = loadState;
	const sourceRef = useRef(sourceMaterialId);
	sourceRef.current = sourceMaterialId;
	/** Last text we believe is on disk — the baseline the guard protects. */
	const savedRef = useRef("");
	const clearedRef = useRef(false);
	/** Keystrokes made while a library load is in flight; promoted when it resolves. */
	const editedWhileLoading = useRef(false);
	const createdHere = useRef(false);
	const fileIdRef = useRef(tileFileId ?? stateFileId);
	fileIdRef.current = tileFileId ?? stateFileId;
	const creating = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const noticeTimer = useRef<number | undefined>(undefined);
	const commitRef = useRef<(next: string) => void>(() => {});

	const candidates = useMemo(() => noteWikiCandidates(library, tile.subjectId), [library, tile.subjectId]);

	const setNoticeFor = useCallback((message: string) => {
		setNotice(message);
		if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
		noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
	}, []);

	/** Create the `.md` material on first edit. A failed attempt keeps the draft and retries next edit. */
	const ensureFile = useCallback(async (): Promise<string | null> => {
		if (fileIdRef.current) return fileIdRef.current;
		if (creating.current) return null;
		creating.current = true;
		try {
			const title = typeof window.prompt === "function" ? (window.prompt("Note title", "New note") || "New note").trim() || "New note" : "New note";
			const date = new Date().toISOString().slice(0, 10);
			const form = new FormData();
			form.set("subjectId", tile.subjectId);
			const file = new File([markdownRef.current], `${date} ${title}.md`, { type: "text/markdown" });
			form.append("files", file, file.name);
			const created = await fetch("/api/study/materials", { method: "POST", body: form });
			if (!created.ok) throw new Error("create failed");
			const data = await created.json() as { materials?: Array<{ material?: { id?: string } }> };
			const id = data.materials?.[0]?.material?.id;
			if (!id) throw new Error("no material id");
			try {
				await fetch("/api/study/library", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "set-meta", id, meta: { source: "notes", kind: "other", title } }),
				});
			} catch { /* the note is already saved; metadata is cosmetic */ }
			createdHere.current = true;
			fileIdRef.current = id;
			setState({ fileId: id, markdown: markdownRef.current });
			return id;
		} catch {
			return null;
		} finally {
			creating.current = false;
		}
	}, [setState, tile.subjectId]);

	const saveNow = useCallback(async () => {
		if (timer.current !== undefined) { window.clearTimeout(timer.current); timer.current = undefined; }
		const next = markdownRef.current;
		const decision = noteSaveDecision({
			loadState: loadStateRef.current,
			saved: savedRef.current,
			next,
			explicitClear: clearedRef.current,
		});
		clearedRef.current = false;
		if (!decision.save) {
			setStatus("idle");
			if (decision.reason === "empty-overwrite") setNoticeFor("Blank note was not saved — select all and delete to clear it.");
			return;
		}
		const libraryId = sourceRef.current;
		const id = libraryId ?? await ensureFile();
		if (!id) { setStatus("error"); return; }
		setStatus("saving");
		try {
			const response = libraryId
				? await fetch(noteTextSaveUrl(id), {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ text: next }),
				})
				: await fetch("/api/study/note", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ materialId: id, text: next }),
				});
			if (!response.ok) throw new Error("save failed");
			savedRef.current = next;
			const previous = decision.undo;
			setUndo(previous === undefined ? undefined : {
				label: "Undo clear",
				onClick: () => { if (previous !== undefined) commitRef.current(previous); },
			});
			setStatus("saved");
		} catch {
			setStatus("error");
		}
	}, [ensureFile, setNoticeFor]);

	const commit = useCallback((next: string, meta?: { cleared?: boolean }) => {
		markdownRef.current = next;
		setMarkdown(next);
		setState({ markdown: next });
		clearedRef.current = meta?.cleared ?? false;
		setStatus("idle");
		setUndo(undefined);
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		// Loading drafts are kept in the layout but never saved yet. Remember
		// that the learner edited so the resolved load can promote the draft
		// instead of replacing those keystrokes with the fetched text.
		if (loadStateRef.current === "ready") timer.current = window.setTimeout(() => { void saveNow(); }, AUTOSAVE_MS);
		else editedWhileLoading.current = true;
	}, [saveNow, setState]);
	commitRef.current = commit;

	/**
	 * Load a library-backed note with the reader's loader; otherwise adopt the
	 * state draft. The shell already hands us the library for wiki links, so a
	 * tile with that prop resolves in memory and only falls back to a network
	 * fetch when the prop is absent. A failed load stays in error/loading — it
	 * never turns into an empty editor with an empty autosave baseline.
	 */
	useEffect(() => {
		const id = tileFileId ?? stateFileId;
		if (!id || createdHere.current) {
			savedRef.current = markdownRef.current;
			setLoadError(null);
			setLoadState("ready");
			return;
		}
		let cancelled = false;
		setLoadError(null);
		setLoadState("loading");
		void (async () => {
			try {
				const material = library
					? markdownMaterialIn(library, id)
					: await findMarkdownMaterial(id);
				if (cancelled) return;
				if (material) {
					const text = await loadNoteText(material);
					if (cancelled) return;
					sourceRef.current = material.id;
					setSourceMaterialId(material.id);
					// A filed note with no page memory yet still keeps a draft that
					// arrived in tile state (the notes folder / generated notes).
					const stateDraft = markdownRef.current;
					const usable = text.trim() === "" && stateDraft.trim() !== "" ? stateDraft : text;
					// The fetched text seeds the guard even when the learner typed
					// during the load: a blank draft must not overwrite the file.
					savedRef.current = usable;
					if (editedWhileLoading.current) {
						// The draft typed while loading is authoritative. Keep it in
						// the editor and persist it now that the guard can allow a
						// write; the on-disk baseline stays the fetched text.
						editedWhileLoading.current = false;
						loadStateRef.current = "ready";
						void saveNow();
						setLoadState("ready");
						return;
					}
					markdownRef.current = usable;
					setMarkdown(usable);
					setLoadState("ready");
					return;
				}
				// Notes-folder and generated notes carry their text in tile state.
				if (markdownRef.current.trim() !== "") {
					savedRef.current = markdownRef.current;
					if (editedWhileLoading.current) {
						editedWhileLoading.current = false;
						loadStateRef.current = "ready";
						void saveNow();
					}
					setLoadState("ready");
					return;
				}
				if (!cancelled) setLoadError("Could not load note");
			} catch {
				if (!cancelled) setLoadError("Could not load note");
			}
		})();
		return () => { cancelled = true; };
	}, [tileFileId, stateFileId, library, loadAttempt]);

	useEffect(() => () => {
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
	}, []);

	const onImagePaste = useCallback(async (file: File): Promise<string | null> => {
		const form = new FormData();
		form.set("subjectId", tile.subjectId);
		const materialId = fileIdRef.current ?? await ensureFile();
		if (!materialId) { setNoticeFor("Could not paste image — draft kept."); return null; }
		form.set("materialId", materialId);
		form.append("image", file, file.name || "pasted-image");
		try {
			const response = await fetch("/api/study/note-image", { method: "POST", body: form });
			if (!response.ok) throw new Error("upload failed");
			const data = await response.json() as { url?: string };
			return data.url ?? null;
		} catch {
			setNoticeFor("Could not paste image — draft kept.");
			return null;
		}
	}, [ensureFile, setNoticeFor, tile.subjectId]);

	const onWikiLink = useCallback((name: string, heading?: string) => {
		const normalized = name.replace(/\.md$/i, "").toLowerCase();
		const candidate = candidates.find((item) =>
			item.fileName.replace(/\.md$/i, "").toLowerCase() === normalized
			|| (item.title ?? "").replace(/\.md$/i, "").toLowerCase() === normalized);
		if (!candidate) return; // unresolved links stay plain text
		const ext = fileExtension(candidate.fileName);
		const kind: "pdf" | "slides" | "note" | "generated" = ext === "pdf" ? "pdf"
			: ["ppt", "pptx", "odp"].includes(ext) ? "slides"
			: ext === "md" ? "note" : "generated";
		openTile(wikiTileRef(candidate, { materialId: candidate.id, subjectId: candidate.subjectId, kind }), { focus: true });
	}, [candidates, openTile]);

	const retryLoad = useCallback(() => { setLoadAttempt((attempt) => attempt + 1); }, []);

	// A failed load stays visible with a retry instead of looking like an empty
	// note. A *pending* load, however, no longer unmounts the editor: the data-
	// safety guard (noteSaveDecision + no autosave timer) already keeps every
	// keystroke made while loading away from disk. Gating the whole surface on
	// the load state made every note look uneditable whenever the handshake
	// stalled, which is the T157 regression.
	if (loadError) return (
		<div className={styles.editor} role="alert" data-testid="note-load-error" onPointerDown={(event) => event.stopPropagation()}>
			<div className={styles.status}>{loadError}</div>
			<button type="button" data-testid="note-retry" className={styles.retry} onClick={retryLoad}>Retry</button>
		</div>
	);

	return (
		<div className={styles.editor} onPointerDown={(event) => event.stopPropagation()}>
			{loadState === "loading" && <div className={styles.status} data-testid="note-loading">Loading…</div>}
			<MarkdownEditor
				value={markdown}
				onChange={commit}
				subjectId={tile.subjectId}
				onWikiLink={onWikiLink}
				onImagePaste={onImagePaste}
				library={candidates}
				status={status}
				notice={notice}
				undo={undo}
				onSave={() => { void saveNow(); }}
				compact
			/>
		</div>
	);
}

// Module side effect, never in a render body: last registration wins.
import { registerTileKind } from "../tile-registry.tsx";
registerTileKind("note", NoteTile);

// Keep the Material type referenced so the tile's library adapter stays typed.
export type NoteTileMaterial = Material;
