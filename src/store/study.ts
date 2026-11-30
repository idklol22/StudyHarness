/**
 * The Study storage adapter (Study overhaul, owner 2026-11-19). Layout under `<data>/study/`:
 *
 *   library.json                      subjects, topics, material references (core/study/model.ts)
 *   index.json / index.md             the global library catalogue + hash cache (02-T135)
  *   links.json                        cross-subject topic/idea links (01-T162; own file)
 *   materials/<sha256>.pdf            ONE managed copy per distinct file
 *   memory/<sha256>.json              the file's page memory (core/study/material-memory.ts)
 *   pages/<sha256>/<n>.<jpg|png>      rendered page images (cache; pruned, see prunePages)
 *   notes/<key>.json                  notebooks (topic or subject scope)
 *   cards/<key>.json                  flashcards per topic
 *
 * Every write is crash-safe (temp file + rename); the library write is atomic JSON. Hashes name files, so
 * names can never escape the folder. One backend process owns the files (no cross-process locking).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emptyLibrary, SHA256, type Library } from "../core/study/model.ts";
import { emptyLinks, parseLinks, type LinksFile } from "../core/study/links.ts";
import { migrateTopicParents } from "../core/study/topic-tree.ts";
import { MEDIA_EXTENSIONS, type MediaExtension } from "../core/study/media.ts";
import { emptyMemory, type MaterialMemory } from "../core/study/material-memory.ts";
import { parseNoteFile, serializeNoteFile, type NoteFileMeta } from "../core/study-space/note-save.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { emit } from "../core/events.ts";

const KEY = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_PAGE_IMAGES_PER_FILE = 240;
/** Extensions the study store manages: PDFs, text notes and filed media. */
const MATERIAL_EXTENSIONS = ["pdf", "txt", ...MEDIA_EXTENSIONS] as const;

/** Replace a binary file crash-safely (the shared text writer cannot carry bytes). */
function writeBytesAtomic(file: string, bytes: Uint8Array): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.tmp-${randomUUID()}`;
	try {
		const fd = fs.openSync(tmp, "wx", 0o666);
		try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
		fs.renameSync(tmp, file);
	} catch (error) {
		fs.rmSync(tmp, { force: true });
		throw error;
	}
}

export const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export interface PageImage { bytes: Buffer; mimeType: "image/jpeg" | "image/png"; width: number; height: number }

/** `notesDir` is injectable so tests can keep the user-visible folder in a temp dir. */
export function createStudyStore(root: string, announce: () => void = () => {}, notesDir: string = PATHS.notes) {
	const dir = (...parts: string[]) => path.join(root, ...parts);
	const libraryFile = dir("library.json");
	const indexJsonFile = dir("index.json");
	const sha = (value: string) => { if (!SHA256.test(value)) throw new Error("Invalid file hash."); return value; };
	const key = (value: string) => { if (!KEY.test(value)) throw new Error("Invalid key."); return value; };
	const readJson = <T>(file: string, fallback: T): T => {
		try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw error; }
	};
	const writeJson = (file: string, value: unknown) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, JSON.stringify(value, null, "\t") + "\n");
	};

	return {
		root,
		/** Absolute path under the store root (note-image route needs it for streaming). */
		path: (...parts: string[]) => dir(...parts),

		// ── Library ────────────────────────────────────────────────────────────
		readLibrary(): Library {
			const raw = readJson<Partial<Library> | null>(libraryFile, null);
			if (!raw) return emptyLibrary();
			if (raw.version !== 1) throw new Error("This Study library was written by a newer version of the app.");
			const library: Library = { version: 1, subjects: raw.subjects ?? [], topics: raw.topics ?? [], materials: raw.materials ?? [], ...(raw.suggestions?.length ? { suggestions: raw.suggestions } : {}), ...(raw.deadlines?.length ? { deadlines: raw.deadlines } : {}), ...(raw.ideaRedirects && Object.keys(raw.ideaRedirects).length ? { ideaRedirects: raw.ideaRedirects } : {}) };
			// 01-T160: old topics have no parentId; normalise on read. No version bump, no write here.
			return migrateTopicParents(library);
		},
		writeLibrary(library: Library): void {
			writeJson(libraryFile, library);
			removeLeftoverTemps(libraryFile);
			announce();
		},

		// ── Cross-subject links (T162) ─────────────────────────────────────────
		/** The links file is separate from library.json (never embedded in a subject/topic/idea). */
		linksFile: () => dir("links.json"),
		/** Corrupt, missing or wrong-version links.json behaves as empty — never throws. */
		readLinks(): LinksFile {
			try { return parseLinks(fs.readFileSync(dir("links.json"), "utf8")); }
			catch { return emptyLinks(); }
		},
		writeLinks(file: LinksFile): void { writeJson(dir("links.json"), file); announce(); },

		// ── Library index (T135) ───────────────────────────────────────────────
		/** Path of one index file: `index.json` (machine, with cache) or `index.md` (human). */
		indexFile: (ext: "json" | "md" = "json") => dir(`index.${ext}`),
		/** Raw index.json text; "" when it does not exist yet (the adapter parses it defensively). */
		readIndex(): string {
			try { return fs.readFileSync(indexJsonFile, "utf8"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
		},
		/** Replace both index files crash-safely. The cache stays machine-only in index.json. */
		writeIndex(json: string, markdown: string): void {
			for (const [file, text] of [[indexJsonFile, json], [dir("index.md"), markdown]] as const) {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				writeFileAtomicSync(file, text);
			}
		},

		// ── Managed PDF copies ─────────────────────────────────────────────────
		materialPath: (hash: string, ext: "pdf" | "txt" = "pdf") => dir("materials", `${sha(hash)}.${ext}`),
		mediaPath: (hash: string, ext: MediaExtension) => dir("materials", `${sha(hash)}.${ext}`),
		hasMaterial: (hash: string) => fs.existsSync(dir("materials", `${sha(hash)}.pdf`)) || fs.existsSync(dir("materials", `${sha(hash)}.txt`)),
		readText: (hash: string): string => fs.readFileSync(dir("materials", `${sha(hash)}.txt`), "utf8"),
		/** Store the file once. Returns false when the identical copy already existed (nothing written). Text files are kept as .txt. */
		saveMaterial(hash: string, bytes: Uint8Array, ext: "pdf" | "txt" = "pdf"): boolean {
			const file = dir("materials", `${sha(hash)}.${ext}`);
			if (fs.existsSync(file)) return false;
			if (sha256Of(bytes) !== hash) throw new Error("File contents do not match their hash.");
			writeBytesAtomic(file, bytes);
			return true;
		},
		/** Store a filed image/audio under its hash. Verify the bytes before writing; text/PDF names are untouched. */
		saveMedia(hash: string, bytes: Uint8Array, ext: MediaExtension): boolean {
			const file = dir("materials", `${sha(hash)}.${ext}`);
			if (fs.existsSync(file)) return false;
			if (sha256Of(bytes) !== hash) throw new Error("File contents do not match their hash.");
			writeBytesAtomic(file, bytes);
			return true;
		},

		// ── User-visible notes: ONE Markdown folder (FIX B1) ─────────────────────
		/** The resolved notes folder (`<data dir>/notes`) — expose in Settings/UI. */
		notesDir: (): string => notesDir,
		/** A validated file name never escapes the notes folder. */
		notePath: (fileName: string): string => {
			if (typeof fileName !== "string" || !/^[^\\/:*?"<>|\u0000-\u001f]{1,130}\.md$/i.test(fileName)
				|| fileName.includes("..") || fileName.startsWith(".")) throw new Error("Invalid note file name.");
			return path.join(notesDir, fileName);
		},
		writeNote(fileName: string, text: string): void {
			const file = this.notePath(fileName);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			writeFileAtomicSync(file, text);
		},
		readNote(fileName: string): string {
			try { return fs.readFileSync(this.notePath(fileName), "utf8"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
		},
		noteNames(): string[] {
			try { return fs.readdirSync(notesDir).filter((name) => /\.md$/i.test(name)).sort(); }
			catch { return []; }
		},
		deleteNote(fileName: string): void { fs.rmSync(this.notePath(fileName), { force: true }); },
		/** User templates live in `<notes>/templates/` so they never appear as notes. */
		templatesDir(): string { return path.join(notesDir, "templates"); },
		templatePath(fileName: string): string {
			if (typeof fileName !== "string" || !/^[^\\/:*?"<>|\u0000-\u001f]{1,130}\.md$/i.test(fileName)
				|| fileName.includes("..") || fileName.startsWith(".")) throw new Error("Invalid template file name.");
			return path.join(this.templatesDir(), fileName);
		},
		templateNames(): string[] {
			try { return fs.readdirSync(this.templatesDir()).filter((name) => /\.md$/i.test(name)).sort(); }
			catch { return []; }
		},
		readTemplate(fileName: string): string {
			try { return fs.readFileSync(this.templatePath(fileName), "utf8"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
		},
		/**
		 * Compat/migration: every note material already in the library gets a real
		 * `.md` file in the one notes folder. Idempotent — an existing file is never
		 * overwritten (it may carry hand edits the library does not know about).
		 */
		ensureNoteFiles(library: Library): string[] {
			const created: string[] = [];
			const subjectName = (id: string) => library.subjects.find((s) => s.id === id)?.name ?? "";
			for (const material of library.materials) {
				if (material.kind !== "text" || !/\.md$/i.test(material.fileName)) continue;
				if (!material.meta?.source || material.meta.source !== "notes") continue;
				const fileName = path.basename(material.fileName);
				if (fs.existsSync(this.notePath(fileName))) continue;
				let body = "";
				try { body = this.readText(material.sha256); } catch { /* hash blob missing: still write the file */ }
				const parsed = parseNoteFile(body);
				const meta: NoteFileMeta = {
					subject: parsed.meta.subject ?? subjectName(material.scope.subjectId),
					title: parsed.meta.title ?? material.meta.title ?? fileName.replace(/\.md$/i, ""),
					date: parsed.meta.date ?? material.meta.date ?? material.addedAt.slice(0, 10),
				};
				this.writeNote(fileName, serializeNoteFile(meta, parsed.body));
				created.push(fileName);
			}
			return created;
		},

		// ── Note images (binary blobs shared by Markdown notes) ──────────────────
		/** Path of a note image by its content hash. No user input reaches a path: the caller validates the hash. */
		noteImagePath: (hash: string, ext: string) => dir("note-images", `${sha(hash)}.${ext}`),
		/** Store a pasted image crash-safely. Returns false when the identical copy already existed. */
		saveNoteImage: (hash: string, ext: string, bytes: Uint8Array): boolean => {
			const file = dir("note-images", `${sha(hash)}.${ext}`);
			if (fs.existsSync(file)) return false;
			if (sha256Of(bytes) !== hash) throw new Error("Image contents do not match their hash.");
			writeBytesAtomic(file, bytes);
			return true;
		},
		/** All stored note images (by content hash), for the attachment picker. */
		noteImageNames(): string[] {
			try {
				return fs.readdirSync(dir("note-images"))
					.filter((name) => /^[a-f0-9]{64}\.[a-z0-9]+$/i.test(name)).sort();
			} catch { return []; }
		},
		/** Read by hash alone: probe the supported extensions so the URL needs no extension. */
		readNoteImage: (hash: string, exts: readonly string[]): { bytes: Buffer; ext: string } | null => {
			for (const ext of exts) {
				const file = dir("note-images", `${sha(hash)}.${ext}`);
				try { return { bytes: fs.readFileSync(file), ext }; }
				catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
			}
			return null;
		},

	// ── Page memory ────────────────────────────────────────────────────────
		readMemory: (hash: string): MaterialMemory => ({ ...emptyMemory(), ...readJson<Partial<MaterialMemory>>(dir("memory", `${sha(hash)}.json`), {}) }),
		writeMemory: (hash: string, memory: MaterialMemory): void => writeJson(dir("memory", `${sha(hash)}.json`), memory),

		// ── Retrieval seam (T136) ──────────────────────────────────────────────
		/**
		 * Stored text for a section's page range, `"from-to"` (1-based, inclusive).
		 * Resolves the file id through the library so no caller can reach a path:
		 * the id → hash lookup is library-owned and the hash is validated by sha().
		 * Only pages already in memory are concatenated; capped so a whole file
		 * can never leak into the chat. "" means "no extracted text yet".
		 */
		sectionText: (fileId: string, sectionOrPages: string): string => {
			const library = readJson<Library>(libraryFile, emptyLibrary());
			const material = library.materials.find((m) => m.id === fileId);
			if (!material) return "";
			const match = String(sectionOrPages ?? "").match(/^(\d+)\s*(?:-|–)\s*(\d+)$/);
			if (!match) return "";
			const from = Math.max(1, Number(match[1])), to = Math.max(from, Number(match[2]));
			const memory: MaterialMemory = { ...emptyMemory(), ...readJson<Partial<MaterialMemory>>(dir("memory", `${sha(material.sha256)}.json`), {}) };
			const text: string[] = [];
			let used = 0;
			for (let n = from; n <= to && used < 12000; n++) {
				const page = memory.pages[n];
				if (typeof page !== "string" || !page) continue;
				const piece = page.slice(0, 12000 - used);
				text.push(piece);
				used += piece.length;
			}
			return text.join("\n").slice(0, 12000);
		},

		// ── Page images (a cache) ──────────────────────────────────────────────
		savePage(hash: string, n: number, image: PageImage): void {
			if (!Number.isInteger(n) || n < 1) throw new Error("Bad page number.");
			const ext = image.mimeType === "image/png" ? "png" : "jpg";
			const folder = dir("pages", sha(hash));
			for (const other of ["png", "jpg"]) if (other !== ext) fs.rmSync(path.join(folder, `${n}.${other}`), { force: true });
			writeBytesAtomic(path.join(folder, `${n}.${ext}`), image.bytes);
			writeJson(path.join(folder, `${n}.json`), { width: image.width, height: image.height, mimeType: image.mimeType });
		},
		readPage(hash: string, n: number): PageImage | null {
			const folder = dir("pages", sha(hash));
			const meta = readJson<{ width: number; height: number; mimeType: PageImage["mimeType"] } | null>(path.join(folder, `${n}.json`), null);
			if (!meta) return null;
			try {
				const bytes = fs.readFileSync(path.join(folder, `${n}.${meta.mimeType === "image/png" ? "png" : "jpg"}`));
				return { bytes, ...meta };
			} catch { return null; }
		},
		hasPage: (hash: string, n: number): boolean => fs.existsSync(dir("pages", sha(hash), `${n}.json`)),
		/** Keep every pinned page (used in notes) and the newest others, up to a cap; delete the rest. */
		prunePages(hash: string, pinned: ReadonlySet<number>, max = MAX_PAGE_IMAGES_PER_FILE): number {
			const folder = dir("pages", sha(hash));
			let names: string[];
			try { names = fs.readdirSync(folder).filter((n) => /^\d+\.json$/.test(n)); } catch { return 0; }
			const entries = names.map((name) => ({ n: Number(name.slice(0, -5)), mtime: fs.statSync(path.join(folder, name)).mtimeMs }));
			const loose = entries.filter((e) => !pinned.has(e.n)).sort((a, b) => b.mtime - a.mtime);
			const room = Math.max(0, max - entries.filter((e) => pinned.has(e.n)).length);
			let removed = 0;
			for (const e of loose.slice(room)) {
				for (const ext of ["json", "jpg", "png"]) fs.rmSync(path.join(folder, `${e.n}.${ext}`), { force: true });
				removed++;
			}
			return removed;
		},

		/** Remove everything stored for a file nothing references any more: its PDF/text/media copy, memory and page images. */
		deleteFile(hash: string): void {
			for (const ext of MATERIAL_EXTENSIONS) fs.rmSync(dir("materials", `${sha(hash)}.${ext}`), { force: true });
			fs.rmSync(dir("memory", `${sha(hash)}.json`), { force: true });
			fs.rmSync(dir("pages", sha(hash)), { recursive: true, force: true });
		},

		// ── Notebooks and cards (opaque JSON documents keyed by scope) ──────────
		readDoc<T>(kind: "notes" | "cards", id: string, fallback: T): T { return readJson<T>(dir(kind, `${key(id)}.json`), fallback); },
		writeDoc(kind: "notes" | "cards", id: string, value: unknown): void { writeJson(dir(kind, `${key(id)}.json`), value); if (kind === "notes") announce(); },
		deleteDoc(kind: "notes" | "cards", id: string): void {
			const file = dir(kind, `${key(id)}.json`);
			fs.rmSync(file, { force: true });
			removeLeftoverTemps(file);
		},
		listDocs(kind: "notes" | "cards"): string[] {
			try { return fs.readdirSync(dir(kind)).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)); } catch { return []; }
		},

		/** Delete stored files no library material references (startup/after deletes): the safety net. */
		sweepUnreferenced(library: Library): string[] {
			const kept = new Set(library.materials.map((m) => m.sha256));
			const removed: string[] = [];
			let names: string[] = [];
			try { names = fs.readdirSync(dir("materials")); } catch { /* none yet */ }
			for (const name of names) {
				const hash = name.replace(/\.(pdf|txt|m4a|mp3|wav|ogg|webm|png|jpg|gif|webp)$/, "");
				if (SHA256.test(hash) && !kept.has(hash)) { this.deleteFile(hash); removed.push(hash); }
			}
			return removed;
		},
	};
}

export type StudyStore = ReturnType<typeof createStudyStore>;

/** The app's store: `<data>/study`, announcing changes on the event bus. */
export const studyStore: StudyStore = createStudyStore(PATHS.study, () => emit("sources-changed", {}));
