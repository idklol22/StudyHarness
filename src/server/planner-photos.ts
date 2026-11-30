/**
 * Planner note photos (UI3): turn inline `data:image/...` links in a handed-over
 * task note into real files under the study data root, and keep a small index
 * so the same photo is never written twice and the read route can find it.
 *
 * Layout: `subjects/<safe subject name>/photos/<stamp> <safe task title>.<ext>`.
 * The root and the clock are injected (tests use a temp dir and a fixed time);
 * nothing here touches the live data dir unless a caller opts into the default.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { NAME_MAX } from "../core/study/model.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { sha256Of } from "../store/study.ts";

export const PLANNER_PHOTOS_INDEX = "planner-photos.json";
export const MAX_PLANNER_PHOTO_BYTES = 15 * 1024 * 1024;

/** The only data-URL image types we file; SVG and everything else is left alone. */
export const PLANNER_PHOTO_MIME: Readonly<Record<string, "jpg" | "png" | "webp" | "gif">> = Object.freeze({
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"image/gif": "gif",
});
const MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
	jpg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	gif: "image/gif",
});

const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i;
const BASE64 = /^[A-Za-z0-9+/]+$/;
const DATA_TOKEN = /!\[([^\]\n]*)\]\((data:[^)\s]+)\)/g;
const ALT_STAMP = /(?:^|\b)photo[ _-]?(\d{4})-(\d{2})-(\d{2})[ T](\d{2})\.(\d{2})\.(\d{2})\b/i;
const HEX_SHA = /^[a-fA-F0-9]{64}$/;
/** Leave room for the ` (2)` clash suffix under the library's 120-char name limit. */
const PHOTO_TITLE_MAX = NAME_MAX - 32;

export type PlannerPhotoExt = "jpg" | "png" | "webp" | "gif";
/** subjectId → sha256 → path relative to the study root. */
export type PlannerPhotoIndex = Record<string, Record<string, string>>;

/** Only string → string → string entries survive a hand-edited index. */
export function parsePlannerPhotoIndex(raw: unknown): PlannerPhotoIndex {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: PlannerPhotoIndex = {};
	for (const [subjectId, entry] of Object.entries(raw)) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const hashes: Record<string, string> = {};
		for (const [sha, value] of Object.entries(entry)) if (typeof value === "string") hashes[sha] = value;
		if (Object.keys(hashes).length) out[subjectId] = hashes;
	}
	return out;
}

/** Windows/macOS-safe folder or file name. A bad/reserved name falls back to the id. */
export function safePlannerPhotoName(value: unknown, fallback: string, max = NAME_MAX): string {
	const id = String(fallback ?? "").replace(BAD_NAME, "").trim();
	let name = String(value ?? "").replace(BAD_NAME, "").replace(/\s+/g, " ").trim();
	name = name.replace(/^[. ]+|[. ]+$/g, "");
	if (!name || RESERVED_NAME.test(name)) name = id;
	if (!name) return "";
	const limit = Math.max(1, Math.min(max, NAME_MAX));
	if (name.length > limit) name = name.slice(0, limit).replace(/[. ]+$/g, "");
	return name || id || "photo";
}

const pad = (value: number, width: number) => String(value).padStart(width, "0");

/** `photo YYYY-MM-DD HH.mm.ss` in the alt text wins; otherwise the receive time (local). */
export function plannerPhotoStamp(alt: string, now: Date = new Date()): string {
	const match = ALT_STAMP.exec(String(alt ?? ""));
	if (match) {
		const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part));
		const real = new Date(Date.UTC(year!, month! - 1, day!));
		if (real.getUTCFullYear() === year && real.getUTCMonth() === month! - 1 && real.getUTCDate() === day
			&& hour! >= 0 && hour! < 24 && minute! >= 0 && minute! < 60 && second! >= 0 && second! < 60) {
			return `${pad(year!, 4)}-${pad(month!, 2)}-${pad(day!, 2)} ${pad(hour!, 2)}-${pad(minute!, 2)}-${pad(second!, 2)}`;
		}
	}
	const time = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
	return `${pad(time.getFullYear(), 4)}-${pad(time.getMonth() + 1, 2)}-${pad(time.getDate(), 2)} ${pad(time.getHours(), 2)}-${pad(time.getMinutes(), 2)}-${pad(time.getSeconds(), 2)}`;
}

export interface ParsedPlannerPhoto {
	sha: string;
	bytes: Buffer;
	ext: PlannerPhotoExt;
	mime: string;
}

/** Decode a supported image data URL, or return null for anything we must leave untouched. */
export function parsePlannerPhotoDataUrl(src: string): ParsedPlannerPhoto | null {
	const match = DATA_URL.exec(String(src ?? ""));
	if (!match) return null;
	const mime = match[1]!.toLowerCase();
	const raw = match[2]!;
	// Accept padded or unpadded base64, but nothing that is not canonical base64.
	const unpadded = raw.replace(/=+$/, "");
	if (!BASE64.test(unpadded) || unpadded.length % 4 === 1) return null;
	const base64 = unpadded + "=".repeat((4 - unpadded.length % 4) % 4);
	const bytes = Buffer.from(base64, "base64");
	if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== unpadded) return null;
	if (bytes.length > MAX_PLANNER_PHOTO_BYTES) return null;
	const ext = PLANNER_PHOTO_MIME[mime];
	if (!ext) return null;
	return { sha: sha256Of(bytes), bytes, ext, mime };
}

/** The subject-scoped read URL stored in the note. */
export function plannerPhotoUrl(subjectId: string, sha: string): string {
	return `/api/study/subjects/${encodeURIComponent(subjectId)}/photos/${sha}`;
}

export interface PlannerPhotosOptions {
	/** Study data root; defaults to the live study dir. */
	root?: string;
	/** Alias for `root`, for callers that name the seam after the hand-off. */
	photosRoot?: string;
	/** Test seam for the fallback timestamp. */
	now?: () => Date;
}

export interface PlannerPhotoInput {
	markdown: string;
	subjectId: string;
	subjectName?: string;
	title: string;
	/** The library's subjects, used to keep colliding safe folder names apart. */
	subjects?: readonly { id: string; name: string }[];
}

export interface PlannerPhotoSaved {
	sha: string;
	alt: string;
	relativePath: string;
	url: string;
}

export interface PlannerPhotoRewrite {
	markdown: string;
	photos: PlannerPhotoSaved[];
}

export interface PlannerPhotoFile {
	bytes: Buffer;
	mime: string;
	relativePath: string;
}

export interface PlannerPhotoStore {
	root: string;
	indexFile: string;
	readIndex(): PlannerPhotoIndex;
	writeIndex(index: PlannerPhotoIndex): void;
	/** File every accepted data URL and rewrite those links; leave rejected links byte-for-byte. */
	save(input: PlannerPhotoInput): PlannerPhotoRewrite;
	/** Bytes of one indexed photo of this subject; null for any invalid or unsafe request. */
	find(subjectId: string, sha: string): PlannerPhotoFile | null;
}

export interface PlannerPhotoDeps extends PlannerPhotosOptions {
	/** A ready-made store; takes precedence over `root`. */
	photos?: PlannerPhotoStore;
}

const insideRoot = (root: string, target: string): boolean => {
	const inside = path.relative(root, target);
	return !!inside && inside !== ".." && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside);
};

const isSafeRelative = (root: string, relative: unknown): relative is string => {
	if (typeof relative !== "string" || !relative || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) return false;
	if (relative.split(/[\\/]+/).some((part) => !part || part === "." || part === "..")) return false;
	return insideRoot(root, path.resolve(root, relative));
};

/** Write a brand-new photo file; never overwrite another photo (or a hand-edited file). */
function writePhoto(file: string, bytes: Buffer, sha: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	try {
		fs.writeFileSync(file, bytes, { flag: "wx" });
		return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	// Unindexed leftover from an earlier hand-off: identical bytes are the same photo.
	if (sha256Of(fs.readFileSync(file)) === sha) return;
	throw new Error(`Planner photo name is already taken: ${path.basename(file)}.`);
}

/** The folder for a subject; colliding safe names are separated by their id. */
export function plannerPhotoFolder(name: string, id: string, subjects: readonly { id: string; name: string }[] = []): string {
	const base = safePlannerPhotoName(name, id);
	const taken = subjects.some((other) => other.id !== id && safePlannerPhotoName(other.name, other.id).toLowerCase() === base.toLowerCase());
	if (!taken) return base;
	const suffix = safePlannerPhotoName(id, id, 40);
	const head = base.slice(0, Math.max(1, NAME_MAX - suffix.length - 1)).replace(/[. ]+$/g, "");
	return `${head}-${suffix}`;
}

/** A clash suffix goes before the extension without breaking the name limit. */
function clashName(base: string, number: number): string {
	if (number === 1) return base;
	const dot = base.lastIndexOf(".");
	const stem = dot > 0 ? base.slice(0, dot) : base;
	const ext = dot > 0 ? base.slice(dot) : "";
	const suffix = ` (${number})`;
	return `${stem.slice(0, NAME_MAX - suffix.length - ext.length)}${suffix}${ext}`;
}

export function createPlannerPhotos(options: PlannerPhotosOptions = {}): PlannerPhotoStore {
	const root = path.resolve(/* turbopackIgnore: true */ options.root ?? options.photosRoot ?? PATHS.study);
	const indexFile = path.join(root, PLANNER_PHOTOS_INDEX);

	function readIndex(): PlannerPhotoIndex {
		try { return parsePlannerPhotoIndex(JSON.parse(fs.readFileSync(indexFile, "utf8"))); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
	}

	function writeIndex(index: PlannerPhotoIndex): void {
		fs.mkdirSync(root, { recursive: true });
		writeFileAtomicSync(indexFile, JSON.stringify(index, null, "\t") + "\n");
	}

	function directoryFor(input: PlannerPhotoInput): string {
		const name = input.subjectName ?? input.subjectId;
		return plannerPhotoFolder(name, input.subjectId, input.subjects);
	}

	function save(input: PlannerPhotoInput): PlannerPhotoRewrite {
		const source = String(input.markdown ?? "");
		const token = new RegExp(DATA_TOKEN);
		if (!token.test(source)) return { markdown: source, photos: [] };
		token.lastIndex = 0;

		const index = readIndex();
		const byHash = index[input.subjectId] ?? {};
		const folder = directoryFor(input);
		const title = safePlannerPhotoName(input.title, input.subjectId, PHOTO_TITLE_MAX);
		/** Paths already spoken for in this subject (other shas included). */
		const used = new Set(Object.values(byHash));
		const photos: PlannerPhotoSaved[] = [];

		const markdown = source.replace(token, (whole: string, alt: string, src: string) => {
			const photo = parsePlannerPhotoDataUrl(src);
			if (!photo) return whole; // SVG, unsupported mime, bad base64 or too big: unchanged
			let relative = byHash[photo.sha];
			if (relative && isSafeRelative(root, relative)) {
				// An indexed file that went missing is restored at its original name.
				if (!fs.existsSync(path.resolve(root, relative))) writePhoto(path.resolve(root, relative), photo.bytes, photo.sha);
			} else {
				const base = `${plannerPhotoStamp(alt, options.now?.())} ${title}.${photo.ext}`;
				for (let number = 1; ; number++) {
					const candidate = `subjects/${folder}/photos/${clashName(base, number)}`;
					if (used.has(candidate)) continue;
					const file = path.resolve(root, candidate);
					if (fs.existsSync(file) && sha256Of(fs.readFileSync(file)) !== photo.sha) continue;
					relative = candidate;
					break;
				}
				writePhoto(path.resolve(root, relative), photo.bytes, photo.sha);
				used.add(relative);
				byHash[photo.sha] = relative;
				index[input.subjectId] = byHash;
			}
			const url = plannerPhotoUrl(input.subjectId, photo.sha);
			photos.push({ sha: photo.sha, alt, relativePath: relative, url });
			return `![${alt}](${url})`;
		});

		if (photos.length) writeIndex(index);
		return { markdown, photos };
	}

	function find(subjectId: string, sha: string): PlannerPhotoFile | null {
		if (typeof subjectId !== "string" || !subjectId || typeof sha !== "string" || !HEX_SHA.test(sha)) return null;
		// Nothing is read from disk until both path inputs are validated.
		const relative = readIndex()[subjectId]?.[sha.toLowerCase()];
		if (!isSafeRelative(root, relative)) return null;
		const file = path.resolve(root, relative);
		try {
			// Symlinks in an index must not lead out of the study root either.
			if (!insideRoot(fs.realpathSync(root), fs.realpathSync(file))) return null;
			const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
			const mime = MIME_BY_EXT[ext];
			if (!mime) return null;
			return { bytes: fs.readFileSync(file), mime, relativePath: relative };
		} catch {
			return null;
		}
	}

	return { root, indexFile, readIndex, writeIndex, save, find };
}

/** The live store, rooted where the study store lives. No IO at module load. */
export const plannerPhotos = createPlannerPhotos();

export function savePlannerNotePhotos(input: PlannerPhotoInput, deps: PlannerPhotoDeps = {}): PlannerPhotoRewrite {
	return (deps.photos ?? createPlannerPhotos(deps)).save(input);
}

export function findPlannerPhoto(subjectId: string, sha: string, deps: PlannerPhotoDeps = {}): PlannerPhotoFile | null {
	return (deps.photos ?? createPlannerPhotos(deps)).find(subjectId, sha);
}
