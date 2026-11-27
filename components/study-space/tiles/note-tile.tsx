"use client";

/**
 * T145 — the Markdown note tile. The tile slot owns the surface (title bar,
 * border, focus ring); this renderer fills the body with the shared live-
 * preview editor. The tile keeps the `.md` material lifecycle: first edit
 * creates the file, later edits autosave through /api/study/note, and pasted
 * images go through /api/study/note-image. Wiki links open a library tile.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import {
	blocksToMarkdown,
	markdownToBlocks,
	type Library,
	type Material,
	type TileComponentProps,
	type TileRef,
} from "@/src/core";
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

export function NoteTile({ tile, setState, openTile, subject }: TileComponentProps) {
	const [markdown, setMarkdown] = useState<string>(() => readDraft(tile.state));
	const [status, setStatus] = useState<SaveStatus>("idle");
	const [notice, setNotice] = useState("");
	const markdownRef = useRef(markdown);
	markdownRef.current = markdown;
	const fileId = typeof tile.state?.fileId === "string" ? tile.state.fileId : undefined;
	const fileIdRef = useRef(fileId);
	fileIdRef.current = fileId;
	const creating = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const noticeTimer = useRef<number | undefined>(undefined);

	const library = subject as unknown as { library?: Library } | undefined;
	const candidates = useMemo(() => noteWikiCandidates(library?.library, tile.subjectId), [library?.library, tile.subjectId]);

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
		const id = await ensureFile();
		if (!id) { setStatus("error"); return; }
		setStatus("saving");
		try {
			const response = await fetch("/api/study/note", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ materialId: id, text: markdownRef.current }),
			});
			if (!response.ok) throw new Error("save failed");
			setStatus("saved");
		} catch {
			setStatus("error");
		}
	}, [ensureFile]);

	const commit = useCallback((next: string) => {
		markdownRef.current = next;
		setMarkdown(next);
		setState({ markdown: next });
		setStatus("idle");
		if (timer.current !== undefined) window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => { void saveNow(); }, AUTOSAVE_MS);
	}, [saveNow, setState]);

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

	return (
		<div className={styles.editor} data-testid="note-editor" onPointerDown={(event) => event.stopPropagation()}>
			{notice && <span className={styles.srOnly} role="status">{notice}</span>}
			<MarkdownEditor
				value={markdown}
				onChange={commit}
				subjectId={tile.subjectId}
				onWikiLink={onWikiLink}
				onImagePaste={onImagePaste}
				library={candidates}
				status={status}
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
