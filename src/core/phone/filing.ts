/**
 * T132 — pure rules for filing subject-tagged phone messages into the Study library.
 *
 * A phone message that carries a `subjectId` files each supported image/audio attachment as a
 * `phone` material of that subject (deduplicated by SHA-256) and its text as a Markdown note whose
 * body embeds the images and links the audio with `phone://<sha>` tokens. No IO, no React: the
 * server layer (src/server/phone/filing.ts) owns the disk and hub work.
 */
import { addMaterial, checkScope, NAME_MAX, type Library, type Material, type StudyScope } from "../study/model.ts";

export type PhoneMediaType = "image" | "audio";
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
 * The media kind of an attachment, from BOTH its name and MIME: the extension's group and the MIME
 * prefix must agree. Case-insensitive; unknown extensions (including executables) are never media.
 */
export function phoneMediaType(name: string, mime: string): PhoneMediaType | null {
	const ext = extensionOf(String(name ?? ""));
	const prefix = String(mime ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
	if (IMAGE_EXTS.has(ext)) return prefix.startsWith("image/") ? "image" : null;
	if (AUDIO_EXTS.has(ext)) return prefix.startsWith("audio/") ? "audio" : null;
	return null;
}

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

/** Local device date/time, `YYYYMMDD-HHmm` (no seconds) — the fallback name's stamp. */
const fileStamp = (sentAt: string): string => {
	const d = safeStamp(sentAt);
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
};

/** `DD Mon` in local device time — the date shown on a file card. */
export const fileDateLabel = (sentAt: string): string => {
	const d = safeStamp(sentAt);
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	return `${pad(d.getDate())} ${months[d.getMonth()] ?? "Jan"}`;
};

/** Keep a safe basename (including its real extension); fall back to a dated phone prefix. */
export function filedMediaName(name: string, sentAt: string, type: PhoneMediaType): string {
	const ext = extensionOf(String(name ?? ""));
	const group = type === "audio" ? AUDIO_EXTS : IMAGE_EXTS;
	const keptExt = group.has(ext) ? (ext === "jpeg" ? "jpg" : ext) : type === "audio" ? "m4a" : "jpg";
	const raw = String(name ?? "").replace(/^.*[\\/]/, "").trim();
	// Strip control characters and Windows/Unix-hostile path characters; keep dots and spaces.
	const clean = raw.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim();
	if (!clean || /^\.+$/.test(clean)) {
		return `${type === "audio" ? "phone-voice" : "phone-image"}-${fileStamp(sentAt)}.${keptExt}`;
	}
	// Keep the real basename but rewrite its extension to the canonical one (jpeg → jpg,
	// a missing/unsafe extension → the type's default).
	const dot = clean.lastIndexOf(".");
	const base = dot > 0 ? clean.slice(0, dot) : clean;
	const withExt = `${base}.${keptExt}`;
	// The library's cleanName cap is 120; keep room for the extension.
	return (withExt.length > NAME_MAX ? withExt.slice(0, NAME_MAX - keptExt.length - 1) + `.${keptExt}` : withExt);
}

/** `YYYY-MM-DD HH-mm Phone note.md`, in local device time (no seconds). */
export function phoneNoteName(sentAt: string): string {
	const d = safeStamp(sentAt);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())} Phone note.md`;
}

/** One attachment from a phone note — the note builder only needs these fields. */
export interface PhoneNoteAttachment {
	sha256: string;
	name: string;
	mime: string;
}

/** The note body: the message text unchanged, then one media token per supported attachment. */
export function phoneNoteMarkdown(
	row: { text: string; attachments: readonly PhoneNoteAttachment[]; createdAt?: string },
	link: (sha: string) => string = (sha) => `phone://${sha}`,
): string {
	const text = String(row.text ?? "");
	const lines: string[] = [];
	for (const a of row.attachments ?? []) {
		const type = phoneMediaType(a.name, a.mime);
		if (!type) continue;
		const name = filedMediaName(a.name, row.createdAt ?? "", type);
		lines.push(type === "image" ? `![${name}](${link(a.sha256)})` : `[${name}](${link(a.sha256)})`);
	}
	return lines.length ? `${text}${text ? "\n" : ""}${lines.join("\n")}` : text;
}

/** The metadata attached to a phone material. */
export interface PhoneMaterialMeta {
	mime: string;
	durationSec?: number;
	messageId: string;
	sentAt: string;
	transcript?: string;
}

export interface PhoneMediaInput extends PhoneMaterialMeta {
	sha256: string;
	fileName: string;
	scope: StudyScope;
	/** Byte length; optional so callers using the documented shape still work. */
	bytes?: number;
}

/**
 * Attach a phone image/audio to a scope via the existing `addMaterial`, with `pageCount: 1` and
 * `phone` metadata. A second message with the same sha/scope returns the first material unchanged
 * (`created: false`), so the first `sentAt`/`durationSec` wins.
 */
export function upsertPhoneMediaMaterial(
	lib: Library,
	input: PhoneMediaInput,
	make?: () => { id: string; at: string },
): { library: Library; material: Material; created: boolean; shared: boolean } {
	const scope = checkScope(lib, input.scope);
	const r = addMaterial(lib, {
		sha256: input.sha256,
		fileName: filedMediaName(input.fileName, input.sentAt, phoneMediaType(input.fileName, input.mime) ?? "image"),
		pageCount: 1,
		bytes: Number.isFinite(input.bytes) ? input.bytes! : 0,
		scope,
	}, make);
	if (!r.created) return r;
	const phone: PhoneMaterialMeta = {
		mime: input.mime,
		messageId: input.messageId,
		sentAt: input.sentAt,
		...(typeof input.durationSec === "number" ? { durationSec: input.durationSec } : {}),
		...(typeof input.transcript === "string" && input.transcript.trim() ? { transcript: input.transcript } : {}),
	};
	const material: Material = { ...r.material, phone };
	return {
		library: { ...r.library, materials: r.library.materials.map((m) => (m.id === material.id ? material : m)) },
		material,
		created: true,
		shared: r.shared,
	};
}
