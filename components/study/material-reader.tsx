"use client";

/**
 * The subject material reader wrapper. Normal materials go straight to the
 * PDF reader; a filed Markdown note renders its prose + inline media, a filed
 * image opens the viewer, and filed audio gets a centred player card.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { PdfReader } from "./pdf-reader";
import { NoteContent } from "./note-content";
import { AudioPlayer } from "./audio-player";
import { ImageViewer } from "./image-viewer";
import { materialTitle, mediaType, noteMediaUrl, noteSaveDecision, resolveWikiLink, type Library, type Material, type NoteMediaInfo, type NoteMediaLookup, type NoteMediaValue, type WikiCandidate } from "@/src/core";
import { keyedSnapshot, writeSnapshot, type KeyedValue } from "@/src/lib/snapshot-cache";
import { useSnapshot } from "@/src/lib/use-snapshot";
import { loadNoteText } from "@/lib/note-text";
import { MarkdownEditor, type SaveStatus } from "@/components/study-space/tiles/note-editor";

const backHref = (subjectId: string) => `/subjects/${encodeURIComponent(subjectId)}#files`;

/** A hand-edited library can carry a bad timestamp; never render "Invalid Date". */
const recordedOn = (iso: string): string => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? "Date unknown" : d.toLocaleDateString();
};

/** Library-backed lookup: a token is media only when this subject owns that sha. */
function mediaLookupFor(library: Library, subjectId: string): NoteMediaLookup {
	const bySha = new Map<string, NoteMediaInfo>();
	for (const m of library.materials) {
		if (m.scope.subjectId !== subjectId || !m.phone) continue;
		const type = mediaType(m.fileName, m.phone.mime);
		if (!type) continue;
		bySha.set(m.sha256, {
			name: m.fileName,
			mime: m.phone.mime,
			type,
			...(typeof m.phone.durationSec === "number" ? { durationSec: m.phone.durationSec } : {}),
			...(m.phone.transcript ? { transcript: m.phone.transcript } : {}),
		});
	}
	return (sha) => bySha.get(sha);
}

/** Normalize any accepted lookup value to the full info shape. */
export function noteMediaInfoOf(value: NoteMediaValue | undefined): NoteMediaInfo | undefined {
	if (value == null) return undefined;
	if (typeof value === "string") return { name: value, mime: value };
	return value && typeof value.name === "string" ? value : undefined;
}

/** The Edit toggle, rendered view and autosaving editor for a filed note. */
function NoteView({ subjectId, material, text, library, lookup, onText }: {
	subjectId: string;
	material: Material;
	text: string;
	library: Library;
	lookup: NoteMediaLookup;
	onText: (text: string) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(text);
	const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
	const [notice, setNotice] = useState("");
	const [undo, setUndo] = useState<{ label?: string; onClick(): void } | undefined>();
	const [loadState, setLoadState] = useState<"loading" | "ready">("loading");
	const loadStateRef = useRef(loadState);
	loadStateRef.current = loadState;
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const saveRef = useRef<() => void>(() => {});
	const saveValueRef = useRef<(value: string) => void>(() => {});
	/** Last on-disk text and the text at the start of this edit session. */
	const savedRef = useRef(text);
	const baselineRef = useRef(text);
	const clearedRef = useRef(false);
	/** Non-empty text to restore after a deliberate clear — survives the empty write. */
	const recoverableRef = useRef(text);
	const candidates = useMemo<WikiCandidate[]>(
		() => library.materials
			.filter((item) => item.scope.subjectId === subjectId)
			.map((item) => ({ id: item.id, fileName: item.fileName, title: item.meta?.title, subjectId: item.scope.subjectId })),
		[library, subjectId],
	);
	const onNavigate = useCallback((name: string, heading?: string) => {
		const target = resolveWikiLink(name, candidates);
		if (!target || typeof window === "undefined") return;
		const suffix = heading ? `#${encodeURIComponent(heading)}` : "";
		window.location.assign(`/subjects/${encodeURIComponent(target.subjectId)}/read/${encodeURIComponent(target.materialId)}${suffix}`);
	}, [candidates]);

	useEffect(() => {
		if (editing) setLoadState("ready");
		else {
			setLoadState("loading");
			setDraft(text);
			savedRef.current = text;
			if (text.trim() !== "") recoverableRef.current = text;
		}
	}, [editing, text]);
	// Leaving the reader (Back, soft navigation, tab close) must not discard a
	// pending autosave: flush the debounced write instead of only cancelling it.
	// `saveRef` is refreshed on every render, so it always carries the latest draft.
	useEffect(() => () => {
		if (timer.current) {
			clearTimeout(timer.current);
			timer.current = null;
			saveRef.current();
		}
	}, []);

	/** Restore the last non-empty text after a clear, from either edit or read view. */
	const undoClear = useCallback(() => {
		const previous = recoverableRef.current;
		if (previous.trim() === "") return;
		setUndo(undefined);
		setNotice("");
		setDraft(previous);
		// An explicit recovery is a user action, not an autosave of stale text.
		loadStateRef.current = "ready";
		saveValueRef.current(previous);
	}, []);

	const save = useCallback(async (value: string, finish: boolean) => {
		if (timer.current) { clearTimeout(timer.current); timer.current = null; }
		const decision = noteSaveDecision({
			loadState: loadStateRef.current,
			saved: savedRef.current,
			next: value,
			explicitClear: clearedRef.current,
		});
		clearedRef.current = false;
		if (!decision.save) {
			setStatus("idle");
			if (decision.reason === "empty-overwrite") setNotice("Blank note was not saved — select all and delete to clear it.");
			if (finish) setEditing(false);
			return;
		}
		setStatus("saving");
		try {
			const response = await fetch(`/api/study/materials/${encodeURIComponent(material.id)}/text`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: value }),
			});
			if (!response.ok) throw new Error("Could not save this note.");
			savedRef.current = value;
			if (value.trim() !== "") recoverableRef.current = value;
			onText(value);
			setStatus("saved");
			if (decision.undo !== undefined) {
				recoverableRef.current = decision.undo;
				setUndo({ label: "Undo clear", onClick: undoClear });
			} else setUndo(undefined);
			if (finish) setEditing(false);
		} catch {
			setStatus("error");
		}
	}, [material.id, onText, undoClear]);

	// Autosave 600 ms after typing stops. The status line keeps its height so
	// saving never shifts the rendered column.
	useEffect(() => {
		if (!editing || draft === text) return;
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => { void save(draft, false); }, 600);
		return () => { if (timer.current) clearTimeout(timer.current); };
	}, [draft, editing, save, text]);

	const cancel = useCallback(() => {
		if (timer.current) { clearTimeout(timer.current); timer.current = null; }
		// Undo anything autosaved while editing, then return to the rendered view.
		const baseline = baselineRef.current;
		setUndo(undefined);
		if (draft !== baseline || savedRef.current !== baseline) void save(baseline, true);
		else setEditing(false);
	}, [draft, save]);

	saveRef.current = () => { void save(draft, true); };
	saveValueRef.current = (value: string) => { void save(value, false); };

	/** Reader image paste: store it as a note image, not as a study material.
	 *  /api/study/materials only accepts PDFs and text, so image uploads there
	 *  were always rejected (and would never carry `phone` for the media route). */
	const onImagePaste = useCallback(async (file: File): Promise<string | null> => {
		try {
			const form = new FormData();
			form.set("subjectId", subjectId);
			form.append("image", file, file.name || "pasted-image");
			const response = await fetch("/api/study/note-image", { method: "POST", body: form });
			if (!response.ok) return null;
			const data = await response.json() as { url?: string };
			return typeof data.url === "string" ? data.url : null;
		} catch {
			return null;
		}
	}, [subjectId]);

	// Escape leaves edit mode even when a toolbar control has focus; typing in
	// the editor is exempt from the player's shortcuts (see AudioPlayer).
	useEffect(() => {
		if (!editing) return;
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); cancel(); } };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [editing, cancel]);

	const toolbar = (
		<>
			<Link href={backHref(subjectId)} aria-label="Back to subject" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeftIcon className="size-3.5" />Back</Link>
			<h1 className="min-w-0 flex-1 truncate font-title text-base tracking-tight" title={material.fileName}>{materialTitle(material)}</h1>
			{editing ? (
				<>
					<button type="button" data-testid="note-save" onClick={() => void save(draft, true)} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">Save</button>
					<button type="button" data-testid="note-cancel" onClick={cancel} className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">Cancel</button>
				</>
			) : (
				<>
					{notice && <span data-testid="note-notice" className="min-w-0 truncate text-xs text-muted-foreground">{notice}</span>}
					{undo && (
						<button
							type="button"
							data-testid="note-undo-clear"
							onClick={undo.onClick}
							className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						>{undo.label ?? "Undo clear"}</button>
					)}
					<button
						type="button"
						data-testid="note-edit"
						onClick={() => { baselineRef.current = text; setDraft(text); setEditing(true); }}
						className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					>Edit</button>
				</>
			)}
		</>
	);

	return (
		<div className="flex h-dvh min-w-0 flex-col bg-background text-foreground" data-testid="pdf-reader">
			<TopBar>{toolbar}</TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{editing ? (
					<div className="h-full">
						<MarkdownEditor
							value={draft}
							onChange={(value, meta) => { setDraft(value); clearedRef.current = meta?.cleared ?? false; }}
							subjectId={subjectId}
							onWikiLink={onNavigate}
							onImagePaste={onImagePaste}
							library={candidates}
							status={status}
							notice={notice}
							undo={undo}
							onSave={() => { void save(draft, true); }}
						/>
					</div>
				) : (
					<NoteContent text={text} subjectId={subjectId} fileName={material.fileName} mediaOf={lookup} />
				)}
			</div>
		</div>
	);
}

/**
 * Loads the library, then picks the right view. Loading and error states are
 * deliberately muted; Retry re-fetches the library.
 */
export function MaterialReader({ subjectId, materialId, startPage }: { subjectId: string; materialId: string; startPage?: number }) {
	// T176: snapshot-first — a returning reader paints the real library and
	// note body on frame one; the GETs only revalidate them quietly.
	const cachedLibrary = useSnapshot<Library>("library");
	const [fetchedLibrary, setFetchedLibrary] = useState<Library | null>(null);
	const library = fetchedLibrary ?? cachedLibrary;
	const noteKey = `note:${materialId}`;
	const cachedNote = useSnapshot<string>(noteKey);
	// 01-T176 review: fetched text and local edits both carry the material id
	// they belong to. On a material switch neither can flash the old note body.
	const [fetchedNote, setFetchedNote] = useState<KeyedValue<string> | null>(null);
	const [editedNote, setEditedNote] = useState<KeyedValue<string> | null>(null);
	const noteText = keyedSnapshot(editedNote, noteKey, null) ?? keyedSnapshot(fetchedNote, noteKey, cachedNote) ?? "";
	const [error, setError] = useState<string | null>(null);
	const [viewer, setViewer] = useState<string | null>(null);
	const [viewerDismissed, setViewerDismissed] = useState(false);
	const load = useCallback(() => {
		setError(null);
		void fetch("/api/study/library", { cache: "no-store" })
			.then((r) => r.ok ? r.json() as Promise<{ library: Library }> : Promise.reject(new Error("Could not load the library.")))
			.then((d) => {
				setFetchedLibrary(d.library);
				writeSnapshot("library", d.library);
			})
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load this page."));
	}, []);
	useEffect(() => { load(); }, [load]);

	const material = library?.materials.find((m) => m.id === materialId);
	const lookup = useMemo(() => library ? mediaLookupFor(library, subjectId) : () => undefined, [library, subjectId]);
	const mediaImage = material?.phone && mediaType(material.fileName, material.phone.mime) === "image" ? material : null;
	const imageSrc = mediaImage ? noteMediaUrl(mediaImage.sha256, subjectId) : null;

	// An image attachment opens straight into the viewer; closing it falls back
	// to the small preview card rather than reopening the viewer immediately.
	useEffect(() => {
		if (imageSrc && !viewerDismissed) setViewer(imageSrc);
	}, [imageSrc, viewerDismissed]);

	useEffect(() => {
		if (!material || material.kind !== "text" || !material.fileName.toLowerCase().endsWith(".md")) return;
		let cancelled = false;
		if (cachedNote !== null) return; // the current key's snapshot already paints
		void loadNoteText(material)
			.then((text) => {
				if (cancelled) return;
				setFetchedNote({ key: noteKey, value: text });
				writeSnapshot(noteKey, text);
			})
			.catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load this note."); });
		return () => { cancelled = true; };
	}, [cachedNote, material?.id, material?.kind, material?.pageCount, material?.fileName, noteKey]);

	if (error) return (
		<div className="flex h-dvh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
			<span>{error}</span>
			<button type="button" onClick={load} data-testid="reader-retry" className="rounded-md border border-border px-3 py-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">Retry</button>
		</div>
	);
	if (!library) return (
		// T176: a cold reader paints an honest empty state, never a loading line.
		<div className="flex h-dvh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
			<p>No files here yet.</p>
			<Link href={backHref(subjectId)} className="rounded-md border border-border px-3 py-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">Back to subject</Link>
		</div>
	);
	// A stale reader URL (deleted file, wrong subject) must end in a real state.
	if (!material) return (
		<div className="flex h-dvh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
			<p>That file no longer exists.</p>
			<Link href={backHref(subjectId)} className="rounded-md border border-border px-3 py-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">Back to subject</Link>
		</div>
	);

	// Filed image: open the viewer directly (a reader page with a single image).
	if (material.phone && mediaType(material.fileName, material.phone.mime) === "image") {
		const src = noteMediaUrl(material.sha256, subjectId);
		return (
			<div className="flex h-dvh flex-col bg-background text-foreground">
				<TopBar>
					<Link href={backHref(subjectId)} aria-label="Back to subject" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeftIcon className="size-3.5" />Back</Link>
					<h1 className="min-w-0 flex-1 truncate font-title text-base">{materialTitle(material)}</h1>
					<button type="button" onClick={() => setViewer(src)} className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">View</button>
				</TopBar>
				<button type="button" onClick={() => setViewer(src)} aria-label="Open image" className="flex min-h-0 flex-1 items-center justify-center">
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img src={src} alt={materialTitle(material)} className="max-w-[92vw] max-h-[88vh] object-contain" />
				</button>
				{viewer && <ImageViewer src={viewer} alt={materialTitle(material)} onClose={() => { setViewer(null); setViewerDismissed(true); }} />}
			</div>
		);
	}

	// Filed audio: a centred player card, title and date.
	if (material.phone && mediaType(material.fileName, material.phone.mime) === "audio") {
		return (
			<div className="flex h-dvh flex-col bg-background text-foreground">
				<TopBar>
					<Link href={backHref(subjectId)} aria-label="Back to subject" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeftIcon className="size-3.5" />Back</Link>
					<h1 className="min-w-0 flex-1 truncate font-title text-base">{materialTitle(material)}</h1>
				</TopBar>
				<div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-5 py-8">
					<div className="w-full max-w-[640px] rounded-[10px] border border-border bg-card p-5" data-testid="audio-card">
						<h2 className="truncate text-[15px] font-semibold">{materialTitle(material)}</h2>
						<p className="mb-4 text-xs text-muted-foreground">{recordedOn(material.phone.sentAt)}</p>
						<AudioPlayer
							wide
							name={materialTitle(material)}
							src={noteMediaUrl(material.sha256, subjectId)}
							durationSec={material.phone.durationSec}
							transcript={material.phone.transcript}
						/>
					</div>
				</div>
			</div>
		);
	}

	// Note: the library must be loaded for the media lookup; render prose once
	// its pages arrive. Media with no text still renders (as an empty note body).
	if (material.kind === "text" && material.fileName.toLowerCase().endsWith(".md")) {
		// A cold note paints as an empty, editable page — real content, no wait.
		return <NoteView subjectId={subjectId} material={material} text={noteText} library={library} lookup={lookup} onText={(text) => setEditedNote({ key: noteKey, value: text })} />;
	}

	return <PdfReader subjectId={subjectId} materialId={materialId} startPage={startPage} />;
}
