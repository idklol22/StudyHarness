/**
 * T133 — pure rules for turning a filed phone note's Markdown into ordered
 * view segments. Only whole media-link tokens are split out; every other byte
 * of prose (headings, '#', fences, tables, task lists) is kept unchanged.
 *
 * Browser-safe: no IO, no React. The reader passes a `mediaOf` lookup backed
 * by the library so a `phone://<sha>` token is only treated as media when that
 * subject actually owns a phone material with that sha.
 */
import { SHA256 } from "../study/model.ts";
import { phoneMediaType, type PhoneMediaType } from "./filing.ts";

export type NoteSegment =
	| { kind: "markdown"; text: string }
	| { kind: "image"; sha: string; alt: string }
	| { kind: "audio"; sha: string; name: string };

/** The library facts a media token needs. `type` is derived from name/mime when absent. */
export interface NoteMediaInfo {
	name: string;
	mime: string;
	type?: PhoneMediaType;
	durationSec?: number;
	transcript?: string;
}

/** A lookup can return the full info, or just a canonical file name (mime inferred from it). */
export type NoteMediaValue = NoteMediaInfo | string;
export type NoteMediaLookup = (sha: string) => NoteMediaValue | undefined;

/** The subject-scoped URL the served-file route exposes (sha is validated hex; no path input). */
export function noteMediaUrl(sha: string, subjectId: string): string {
	return `/api/study/subjects/${encodeURIComponent(subjectId)}/files/${sha}`;
}

/**
 * Resolve a note's media source to the subject-scoped served URL. Accepts the
 * `phone://<sha>` token T132 writes, the older `/api/phone/file/<sha>` link,
 * and an already-served URL (re-checked). Anything with a path, a query, an
 * absolute URL or a non-hex sha is rejected — the returned string is always
 * `noteMediaUrl(sha, subjectId)`.
 */
export function resolveNoteMediaUrl(src: string, subjectId: string): string | null {
	const raw = String(src ?? "").trim();
	if (!raw || /[?#]/.test(raw)) return null;
	let sha: string | null = null;
	if (raw.toLowerCase().startsWith("phone://")) sha = raw.slice("phone://".length);
	else if (raw.startsWith("/api/phone/file/")) sha = raw.slice("/api/phone/file/".length);
	else if (raw.startsWith("/api/study/subjects/")) {
		const parts = raw.split("/");
		// /api/study/subjects/<subjectId>/files/<sha>
		if (parts.length === 7 && parts[5] === "files") sha = parts[6] ?? null;
	}
	if (!sha || !SHA256.test(sha)) return null;
	// No path segments, dot segments or encoded tricks may survive.
	if (sha !== raw.slice(raw.lastIndexOf("/") + 1)) return null;
	return noteMediaUrl(sha, subjectId);
}

const shaOf = (src: string): string | null => resolveNoteMediaUrl(src, "s")?.split("/").pop() ?? null;

const infoOf = (value: NoteMediaValue | undefined): NoteMediaInfo | undefined => {
	if (value == null) return undefined;
	if (typeof value === "string") {
		const name = value;
		// A bare string is a file name (or a mime). Infer a compatible mime so
		// the media kind is still known when the caller only supplies a name.
		const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
		const mime = /^(image|audio)\//i.test(name)
			? name.toLowerCase()
			: /^(png|jpe?g|gif|webp)$/.test(ext) ? `image/${ext === "jpg" ? "jpeg" : ext}`
			: /^(m4a|mp3|wav|ogg|webm)$/.test(ext) ? `audio/${ext}` : "";
		return { name, mime };
	}
	if (typeof value !== "object") return undefined;
	const record = value as { name?: unknown; mime?: unknown; type?: unknown };
	const mime = typeof record.mime === "string" ? record.mime : "";
	const name = typeof record.name === "string" ? record.name : mime;
	if (!name) return undefined;
	return {
		name,
		mime,
		...(record.type === "image" || record.type === "audio" ? { type: record.type } : {}),
	};
};

const mediaTypeOf = (info: NoteMediaInfo): PhoneMediaType | null =>
	info.type ?? phoneMediaType(info.name, info.mime)
	?? (/^image\//i.test(info.mime) ? "image" : /^audio\//i.test(info.mime) ? "audio" : null);

/**
 * Split a note into Markdown prose and media segments, preserving the prose
 * byte-for-byte. A bare link whose sha has no matching phone material stays
 * plain Markdown. A `![]()` whose media is audio (or a `[]()` whose media is
 * an image) is still split according to the library's media type, so renamed
 * or hand-edited tokens keep working.
 */
export function splitNoteMedia(text: string, mediaOf: NoteMediaLookup): NoteSegment[] {
	const source = String(text ?? "");
	const segments: NoteSegment[] = [];
	let prose = "";
	// Whole-token pattern: optional `!`, label, and a phone source. Labels never
	// contain ']' or newlines; sources never contain whitespace or ')'.
	const token = /(!?)\[([^\]\n]*)\]\((phone:\/\/[a-fA-F0-9]{64}|\/api\/phone\/file\/[a-fA-F0-9]{64}|\/api\/study\/subjects\/[^)\s]+\/files\/[a-fA-F0-9]{64})\)/g;
	const flush = () => { if (prose) { segments.push({ kind: "markdown", text: prose }); prose = ""; } };
	let last = 0;
	for (const match of source.matchAll(token)) {
		const at = match.index ?? 0;
		const sha = shaOf(match[3] ?? "");
		const info = sha ? infoOf(mediaOf(sha)) : undefined;
		if (!sha || !info) continue; // unknown sha → leave the raw Markdown alone
		const type = mediaTypeOf(info);
		if (!type) continue;
		const label = match[2] || info.name;
		prose += source.slice(last, at);
		last = at + match[0].length;
		flush();
		if (type === "image") segments.push({ kind: "image", sha, alt: label });
		else segments.push({ kind: "audio", sha, name: label });
	}
	prose += source.slice(last);
	flush();
	return segments;
}
