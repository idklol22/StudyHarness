/**
 * Pure rules for study media attachments (images and audio) stored in the
 * subject library. Browser-safe: no IO, no React. The serving route owns the
 * filesystem read; this module only classifies names/MIME and builds fallback
 * file names and date labels.
 *
 * The historic `phone://<sha>` and `/api/phone/file/<sha>` spellings are still
 * accepted when resolving links in already-filed notes; they are legacy data
 * formats, not a feature.
 */
import { NAME_MAX } from "./model.ts";

export type MediaType = "image" | "audio";
export type MediaExtension = "m4a" | "mp3" | "wav" | "ogg" | "webm" | "png" | "jpg" | "gif" | "webp";

export const MEDIA_EXTENSIONS: readonly MediaExtension[] = ["m4a", "mp3", "wav", "ogg", "webm", "png", "jpg", "gif", "webp"];

const AUDIO_EXTS = new Set(["m4a", "mp3", "wav", "ogg", "webm"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
/** Canonical stored extension for a media MIME (jpeg → jpg). */
const CANONICAL: Readonly<Record<string, MediaExtension>> = {
	m4a: "m4a", mp4: "m4a", xm4a: "m4a", mp3: "mp3", mpeg: "mp3", mpg: "mp3",
	wav: "wav", xwav: "wav", wave: "wav", ogg: "ogg", webm: "webm",
	png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp",
};

const extensionOf = (name: string): string => {
	const base = name.replace(/^.*[\\/]/, "");
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
};

/**
 * The media kind of a file, from BOTH its name and MIME: the extension's group
 * and the MIME prefix must agree. Case-insensitive; unknown extensions
 * (including executables) are never media.
 */
export function mediaType(name: string, mime: string): MediaType | null {
	const ext = extensionOf(String(name ?? ""));
	const prefix = String(mime ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
	if (IMAGE_EXTS.has(ext)) return prefix.startsWith("image/") ? "image" : null;
	if (AUDIO_EXTS.has(ext)) return prefix.startsWith("audio/") ? "audio" : null;
	return null;
}

/** Alias kept for callers that name the classifier by what it does. */
export const mediaTypeOfName = mediaType;

/** Canonical lowercase extension used in `<data>/study/materials/<sha>.<ext>`. */
export function mediaExtension(mime: string): MediaExtension | null {
	const raw = String(mime ?? "").toLowerCase().split(";")[0]?.trim().replace(/^.*\//, "") ?? "";
	return CANONICAL[raw] ?? null;
}

const safeStamp = (sentAt: string): Date => {
	const at = new Date(sentAt);
	return Number.isFinite(at.getTime()) ? at : new Date(0);
};
const pad = (n: number) => String(n).padStart(2, "0");

/** `DD Mon` in local device time — the date shown on a file card. */
export const fileDateLabel = (sentAt: string): string => {
	const d = safeStamp(sentAt);
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	return `${pad(d.getDate())} ${months[d.getMonth()] ?? "Jan"}`;
};

/** Local device date/time, `YYYYMMDD-HHmm` (no seconds) — the fallback name's stamp. */
const fileStamp = (sentAt: string): string => {
	const d = safeStamp(sentAt);
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
};

/** Keep a safe basename (including its real extension); fall back to a dated media prefix. */
export function filedMediaName(name: string, sentAt: string, type: MediaType): string {
	const ext = extensionOf(String(name ?? ""));
	const group = type === "audio" ? AUDIO_EXTS : IMAGE_EXTS;
	const keptExt = group.has(ext) ? (ext === "jpeg" ? "jpg" : ext) : type === "audio" ? "m4a" : "jpg";
	const raw = String(name ?? "").replace(/^.*[\\/]/, "").trim();
	// Strip control characters and Windows/Unix-hostile path characters; keep dots and spaces.
	const clean = raw.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim();
	if (!clean || /^\.+$/.test(clean)) {
		return `${type === "audio" ? "voice" : "image"}-${fileStamp(sentAt)}.${keptExt}`;
	}
	// Keep the real basename but rewrite its extension to the canonical one (jpeg → jpg,
	// a missing/unsafe extension → the type's default).
	const dot = clean.lastIndexOf(".");
	const base = dot > 0 ? clean.slice(0, dot) : clean;
	const withExt = `${base}.${keptExt}`;
	// The library's cleanName cap is 120; keep room for the extension.
	return (withExt.length > NAME_MAX ? withExt.slice(0, NAME_MAX - keptExt.length - 1) + `.${keptExt}` : withExt);
}
