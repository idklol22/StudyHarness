"use client";

/**
 * T145 / 01-T149 — the Markdown note tile. The tile slot owns the surface
 * (title bar, border, focus ring); this renderer fills the body with the
 * shared live-preview editor.
 *
 * FIX B1 — a brand-new note is a LOCAL DRAFT (localStorage) until the learner
 * names it. No `window.prompt`, no untitled material, no autosave timer that
 * creates files while typing. Closing/⌘S opens an in-app dialog with name +
 * subject; one server call writes the library entry and the `.md` file.
 *
 * A tile backed by a library `.md` material keeps the reader's loader/save
 * route so the material keeps its id and its sha/bytes change in place.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	blocksToMarkdown,
	clearNoteDraft,
	defaultSubjectFromContext,
	markdownToBlocks,
	noteDraftStore,
	noteFileName,
	noteSaveDecision,
	readNoteDraft,
	sanitizeNoteName,
	uniqueNoteFileName,
	writeNoteDraft,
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
import { headingAnchor } from "@/src/core/study-space/wiki-links.ts";
import {
	MarkdownEditor,
	type NoteAttachment,
	type SaveStatus,
	type WikiCandidate,
} from "./note-editor.tsx";
import styles from "./note-tile.module.css";

const AUTOSAVE_MS = 600;

/** Shells dispatch this before closing a note tile; see the report for the patch. */
export const NOTE_SAVE_REQUEST_EVENT = "lh:note-save-request";
interface NoteSaveRequestDetail { tileId?: string; done?: (close: boolean) => void }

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
export function noteWikiCandidates(library: Library | undefined, _subjectId: string): WikiCandidate[] {
	if (!library) return [];
	return library.materials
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

/** Initial text: an in-flight localStorage draft wins only for a brand-new note. */
function initialMarkdown(tile: TileRef, hasFile: boolean): string {
	if (!hasFile) {
		const draft = readNoteDraft(noteDraftStore(), tile.id);
		if (draft !== undefined) return blocksToMarkdown(markdownToBlocks(draft));
	}
	return readDraft(tile.state);
}

/** Prefer the chat/topic the note was opened from, then the subject. */
function initialSubject(tile: TileRef, subject: Library["subjects"][number] | undefined, library: Library | undefined, store: ReturnType<typeof noteDraftStore>): string {
	const saved = readNoteDraft(store, `subject:${tile.id}`);
	if (saved !== undefined && saved) return saved;
	const state = isRecord(tile.state) ? tile.state : {};
	const topicId = typeof state.topicId === "string" ? state.topicId : undefined;
	const topic = topicId ? library?.topics.find((t) => t.id === topicId) : undefined;
	return defaultSubjectFromContext({
		...(typeof state.subjectName === "string" ? { subjectName: state.subjectName } : {}),
		...(typeof state.topicName === "string" ? { topicName: state.topicName } : {}),
		...(typeof state.chatTitle === "string" ? { chatTitle: state.chatTitle } : {}),
		...(topic ? { topicName: topic.name } : {}),
		...(subject ? { subjectName: subject.name } : {}),
		...(library && !subject ? { subjectName: library.subjects.find((s) => s.id === tile.subjectId)?.name } : {}),
	});
}

interface SaveDialog {
	name: string;
	subject: string;
	fileName: string;
	duplicate: boolean;
	folder: string;
	files: string[];
	date: string;
	saving: boolean;
	error: string;
}

/**
 * The registered renderer is a thin wrapper. The strip reuses one TileWindow
 * instance when the active tab changes, so WITHOUT the key the new tab would
 * inherit the previous note's `useState` text (the reported state-bleed bug).
 * Keying the surface makes every tile id a fresh component with fresh state.
 */
export function NoteTile(props: TileComponentProps) {
	return <NoteTileSurface key={props.tile.id} {...props} />;
}

function NoteTileSurface({ tile, setState, openTile, subject, library }: TileComponentProps) {
	const [markdown, setMarkdown] = useState<string>(() => initialMarkdown(tile, Boolean(tile.fileId || (isRecord(tile.state) && typeof tile.state.fileId === "string"))));
	const [status, setStatus] = useState<SaveStatus>("idle");
	const [notice, setNotice] = useState("");
	const [undo, setUndo] = useState<{ label?: string; onClick(): void } | undefined>();
	const [dialog, setDialog] = useState<SaveDialog | undefined>();
	/** FIX B2 — all note images stored on this device, for the attachment picker. */
	const [attachments, setAttachments] = useState<NoteAttachment[]>([]);
	useEffect(() => {
		let cancelled = false;
		void fetch("/api/note-attachments", { cache: "no-store" })
			.then((response) => response.ok ? response.json() : { attachments: [] })
			.then((data: { attachments?: NoteAttachment[] }) => {
				if (!cancelled) setAttachments(Array.isArray(data.attachments) ? data.attachments : []);
			})
			.catch(() => { /* session uploads still work without the folder listing */ });
		return () => { cancelled = true; };
	}, []);
	const stateFileId = typeof tile.state?.fileId === "string" ? tile.state.fileId : undefined;
	const tileFileId = typeof tile.fileId === "string" ? tile.fileId : undefined;
	const draftStore = useMemo(() => noteDraftStore(), []);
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
	/** A tile that points at a file autosaves even while that file is loading. */
	const hasFileRef = useRef(Boolean(tileFileId || stateFileId));
	/** Last text we believe is on disk — the baseline the guard protects. */
	const savedRef = useRef("");
	const clearedRef = useRef(false);
	/** Keystrokes made while a library load is in flight; promoted when it resolves. */
	const editedWhileLoading = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const noticeTimer = useRef<number | undefined>(undefined);
	const commitRef = useRef<(next: string) => void>(() => {});
	const closeDone = useRef<((close: boolean) => void) | undefined>(undefined);
	const dialogRef = useRef<SaveDialog | undefined>(undefined);
	dialogRef.current = dialog;

	const candidates = useMemo(() => noteWikiCandidates(library, tile.subjectId), [library, tile.subjectId]);

	const setNoticeFor = useCallback((message: string) => {
		setNotice(message);
		if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
		noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
	}, []);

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
		// A brand-new note has NO file: ⌘S opens the save dialog instead of
		// writing an untitled material behind the learner's back.
		if (!libraryId) { void openSaveDialog(); return; }
		setStatus("saving");
		try {
			const response = await fetch(noteTextSaveUrl(libraryId), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: next }),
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
	}, [setNoticeFor]);

	/** Recompute the previewed file name and the duplicate warning. */
	const previewName = useCallback((name: string, files: string[], date: string) => {
		const clean = sanitizeNoteName(name);
		const picked = uniqueNoteFileName(noteFileName(clean, date), files);
		setDialog((current) => current ? {
			...current,
			name: clean,
			fileName: picked.fileName,
			duplicate: !picked.unique,
			error: "",
		} : current);
	}, []);

	/** Open the in-app save dialog (no native prompt/confirm, ever). */
	const openSaveDialog = useCallback(async (seedName?: string) => {
		if (dialogRef.current?.saving) return;
		let folder = "";
		let files: string[] = [];
		try {
			const response = await fetch("/api/study/note", { cache: "no-store" });
			if (response.ok) {
				const data = await response.json() as { path?: string; files?: string[] };
				folder = typeof data.path === "string" ? data.path : "";
				files = Array.isArray(data.files) ? data.files.filter((name): name is string => typeof name === "string") : [];
			}
		} catch { /* a dialog still works without the folder listing */ }
		const date = new Date().toISOString().slice(0, 10);
		const firstLine = markdownRef.current.split("\n").find((line) => line.trim())?.replace(/^#{1,2}\s+/, "").trim() ?? "";
		const seeded = typeof seedName === "string" && seedName.trim() ? seedName : undefined;
		const name = sanitizeNoteName(seeded ?? (tile.title && tile.title !== "New note" ? tile.title : firstLine || "New note"));
		const picked = uniqueNoteFileName(noteFileName(name, date), files);
		setDialog({
			name: picked.fileName.slice(11, -3),
			subject: initialSubject(tile, subject, library, draftStore),
			fileName: picked.fileName,
			duplicate: !picked.unique,
			folder,
			files,
			date,
			saving: false,
			error: "",
		});
	}, [tile, subject, library, draftStore]);

	/** One call creates the material and the .md file, then the tile binds to it. */
	const confirmSave = useCallback(async () => {
		const current = dialogRef.current;
		if (!current || current.saving) return;
		const name = sanitizeNoteName(current.name);
		const picked = uniqueNoteFileName(noteFileName(name, current.date), current.files);
		setDialog({ ...current, saving: true, name, fileName: picked.fileName, duplicate: !picked.unique, error: "" });
		try {
			const response = await fetch("/api/study/note", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "create",
					subjectId: tile.subjectId,
					...(isRecord(tile.state) && typeof tile.state.topicId === "string" ? { topicId: tile.state.topicId } : {}),
					name,
					subject: current.subject,
					text: markdownRef.current,
				}),
			});
			const data = await response.json() as {
				error?: string; material?: { id?: string }; library?: Library; fileName?: string; duplicate?: boolean;
			};
			if (!response.ok || !data.material?.id) throw new Error(data.error ?? "Could not save the note.");
			const id = data.material.id;
			savedRef.current = markdownRef.current;
			sourceRef.current = id;
			setSourceMaterialId(id);
			hasFileRef.current = true;
			clearNoteDraft(draftStore, tile.id);
			clearNoteDraft(draftStore, `subject:${tile.id}`);
			setState({ fileId: id, markdown: markdownRef.current, fileName: data.fileName, subjectName: current.subject });
			setStatus("saved");
			setDialog(undefined);
			closeDone.current?.(true);
			closeDone.current = undefined;
		} catch (error) {
			setDialog((value) => value ? { ...value, saving: false, error: error instanceof Error ? error.message : "Could not save the note." } : value);
		}
	}, [tile, draftStore, setState]);

	/** Cancel keeps the draft in localStorage; the caller may still close the tile. */
	const cancelSave = useCallback(() => {
		writeNoteDraft(draftStore, `subject:${tile.id}`, dialogRef.current?.subject ?? "");
		setDialog(undefined);
		closeDone.current?.(true);
		closeDone.current = undefined;
	}, [draftStore, tile.id]);

	// A shell that wants to confirm unsaved notes before closing dispatches
	// NOTE_SAVE_REQUEST_EVENT with the tile id and an optional completion cb.
	useEffect(() => {
		const onRequest = (event: Event) => {
			const detail = (event as CustomEvent<NoteSaveRequestDetail>).detail;
			if (detail?.tileId && detail.tileId !== tile.id) return;
			if (sourceRef.current) {
				// A filed note may still have a pending autosave; flush it before
				// the tile unmounts or the last edits would be lost.
				if (timer.current !== undefined) {
					window.clearTimeout(timer.current);
					timer.current = undefined;
					void saveNow().finally(() => detail?.done?.(true));
				} else detail?.done?.(true);
				return;
			}
			closeDone.current = detail?.done;
			void openSaveDialog();
		};
		window.addEventListener(NOTE_SAVE_REQUEST_EVENT, onRequest);
		return () => window.removeEventListener(NOTE_SAVE_REQUEST_EVENT, onRequest);
	}, [openSaveDialog, saveNow, tile.id]);

	const commit = useCallback((next: string, meta?: { cleared?: boolean }) => {
		markdownRef.current = next;
		setMarkdown(next);
		setState({ markdown: next });
		clearedRef.current = meta?.cleared ?? false;
		setStatus("idle");
		setUndo(undefined);
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		if (hasFileRef.current) {
			// Filed notes autosave through the reader's route; the server mirrors
			// the text into the one notes folder.
			if (loadStateRef.current === "ready") timer.current = window.setTimeout(() => { void saveNow(); }, AUTOSAVE_MS);
			else editedWhileLoading.current = true;
		} else {
			// New notes stay local until the save dialog names them.
			writeNoteDraft(draftStore, tile.id, next);
		}
	}, [saveNow, setState, draftStore, tile.id]);
	commitRef.current = commit;

	/**
	 * Load a library-backed note with the reader's loader; otherwise adopt the
	 * state/localStorage draft. A failed load stays in error/loading — it never
	 * turns into an empty editor with an empty autosave baseline.
	 */
	useEffect(() => {
		const id = tileFileId ?? stateFileId;
		if (!id) {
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
					const stateDraft = markdownRef.current;
					const usable = text.trim() === "" && stateDraft.trim() !== "" ? stateDraft : text;
					savedRef.current = usable;
					if (editedWhileLoading.current) {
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
		if (!sourceRef.current && markdownRef.current.trim()) writeNoteDraft(draftStore, tile.id, markdownRef.current);
	}, [draftStore, tile.id]);

	const onImagePaste = useCallback(async (file: File): Promise<string | null> => {
		const form = new FormData();
		form.set("subjectId", tile.subjectId);
		if (sourceRef.current) form.set("materialId", sourceRef.current);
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
	}, [setNoticeFor, tile.subjectId]);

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

	// FIX B2 — a resolved wiki link opens the target tile and scrolls to the
	// verified heading anchor when one is available.
	const onWikiLinkResolved = useCallback((target: { materialId: string; subjectId: string; kind?: "pdf" | "slides" | "note" | "generated" }, heading?: string) => {
		openTile(wikiTileRef(
			{ id: target.materialId, fileName: target.materialId, subjectId: target.subjectId },
			{ materialId: target.materialId, subjectId: target.subjectId, kind: target.kind ?? "note" },
		), { focus: true });
		if (heading) requestAnimationFrame(() => {
			document.getElementById(headingAnchor(target.materialId, heading))?.scrollIntoView({ block: "start" });
		});
	}, [openTile]);

	const onCreateNote = useCallback((name: string) => { void openSaveDialog(name); }, [openSaveDialog]);

	const retryLoad = useCallback(() => { setLoadAttempt((attempt) => attempt + 1); }, []);

	// A failed load stays visible with a retry instead of looking like an empty
	// note. A *pending* load keeps the editor mounted with no visible wait: the
	// data-safety guard (noteSaveDecision + no autosave timer) keeps every
	// keystroke away from disk until the text arrives. T176: no "Loading…" line.
	if (loadError) return (
		<div className={styles.editor} role="alert" data-testid="note-load-error" onPointerDown={(event) => event.stopPropagation()}>
			<div className={styles.status}>{loadError}</div>
			<button type="button" data-testid="note-retry" className={styles.retry} onClick={retryLoad}>Retry</button>
		</div>
	);

	return (
		<div className={styles.editor} onPointerDown={(event) => event.stopPropagation()}>
			{!sourceMaterialId && !dialog && (
				<button
					type="button"
					data-testid="note-save-open"
					className={styles.retry}
					onClick={() => { void openSaveDialog(); }}
				>Save note…</button>
			)}
			<MarkdownEditor
				value={markdown}
				onChange={commit}
				subjectId={tile.subjectId}
				onWikiLink={onWikiLink}
				onWikiLinkResolved={onWikiLinkResolved}
				onCreateNote={onCreateNote}
				noteId={sourceRef.current ?? tile.fileId}
				wikiCandidates={candidates}
				onImagePaste={onImagePaste}
				attachments={attachments}
				library={candidates}
				status={status}
				notice={notice}
				undo={undo}
				onSave={() => { void saveNow(); }}
				compact
			/>
			{dialog && (
				<div className={styles.saveBackdrop} onPointerDown={(event) => event.stopPropagation()}>
					<div className={styles.saveDialog} role="dialog" aria-modal="true" aria-label="Save note">
						<div className={styles.saveTitle}>Save note</div>
						<label className={styles.saveRow}>
							<span>Name</span>
							<input
								data-testid="note-save-name"
								className={styles.saveInput}
								value={dialog.name}
								onChange={(event) => previewName(event.target.value, dialog.files, dialog.date)}
							/>
						</label>
						<label className={styles.saveRow}>
							<span>Subject</span>
							<input
								data-testid="note-save-subject"
								className={styles.saveInput}
								value={dialog.subject}
								onChange={(event) => setDialog((current) => current ? { ...current, subject: event.target.value } : current)}
							/>
						</label>
						<div className={styles.saveFile} data-testid="note-save-filename" title={dialog.folder}>{dialog.fileName}</div>
						{dialog.duplicate && (
							<div className={styles.saveWarning} data-testid="note-save-warning">
								A note with that name already exists — a unique suffix was added.
							</div>
						)}
						{dialog.folder && <div className={styles.saveFolder} data-testid="note-save-folder">{dialog.folder}</div>}
						{dialog.error && <div className={styles.saveError} role="alert">{dialog.error}</div>}
						<div className={styles.saveActions}>
							<button type="button" data-testid="note-save-cancel" className={styles.retry} onClick={cancelSave} disabled={dialog.saving}>Cancel</button>
							{/* T176 review: the label stays steady; the button is inert
							    via disabled + aria-busy. The outcome lands in the
							    error row above (or the editor's status row on success). */}
							<button type="button" data-testid="note-save-confirm" className={styles.saveConfirm} onClick={() => { void confirmSave(); }} disabled={dialog.saving} aria-busy={dialog.saving}>
								Save note
							</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

// Module side effect, never in a render body: last registration wins.
import { registerTileKind } from "../tile-registry.tsx";
registerTileKind("note", NoteTile);

// Keep the Material type referenced so the tile's library adapter stays typed.
export type NoteTileMaterial = Material;
