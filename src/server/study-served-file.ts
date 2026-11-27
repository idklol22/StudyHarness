/**
 * Subject-scoped serving of filed attachment bytes.
 *
 * A material is identified by its SHA-256 and by the subject that owns it. The
 * sha is validated before any path is built; bytes come only from the configured
 * media directory — never from a URL or a path supplied by a request. The
 * library lookup is injectable so the route can be tested with a fake library
 * and files dir, with no access to the app's data directory.
 */
import fs from "node:fs";
import path from "node:path";
import { STUDY_MEDIA_FILES_DIR } from "../../config.ts";
import { SHA256, type Library, type Material } from "../core/study/model.ts";
import { study } from "./study-runtime.ts";

export interface StudyMediaFile {
	material: Material;
	mime: string;
	bytes: Buffer;
}

export interface ServedStudyMediaFileDeps {
	/** Library source (a value or a getter). Defaults to the live Study service. */
	library?: Library | (() => Library);
	/** Attachment byte store; defaults to STUDY_MEDIA_FILES_DIR. */
	filesDir?: string;
}

/** Headers shared by every successful (200/206) and unsatisfiable (416) response. */
export const SERVED_MEDIA_HEADERS: Readonly<Record<string, string>> = Object.freeze({
	"Accept-Ranges": "bytes",
	"Cache-Control": "private, max-age=3600",
	"Content-Security-Policy": "sandbox",
	"X-Content-Type-Options": "nosniff",
});

const libraryOf = (deps: ServedStudyMediaFileDeps): Library =>
	typeof deps.library === "function" ? deps.library() : deps.library ?? study.library();

/**
 * Look up a media attachment of this subject by sha. Returns null for a bad
 * sha, a missing material, a material of another subject, a non-media file or
 * missing bytes — the caller turns all of those into the same 404.
 */
export function findStudyMediaFile(subjectId: string, sha: string, deps: ServedStudyMediaFileDeps = {}): StudyMediaFile | null {
	if (typeof sha !== "string" || !SHA256.test(sha)) return null;
	if (typeof subjectId !== "string" || !subjectId) return null;
	const material = libraryOf(deps).materials.find((m) =>
		m.sha256 === sha && m.scope.subjectId === subjectId && Boolean(m.phone));
	if (!material?.phone) return null;
	const mime = String(material.phone.mime ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
	if (!mime.startsWith("image/") && !mime.startsWith("audio/")) return null;
	const file = path.join(deps.filesDir ?? STUDY_MEDIA_FILES_DIR, sha);
	try {
		return { material, mime, bytes: fs.readFileSync(file) };
	} catch {
		return null;
	}
}
