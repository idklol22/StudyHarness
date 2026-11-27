/**
 * T133 — subject-scoped serving of filed phone attachment bytes.
 *
 * A phone material is identified by its SHA-256 and by the subject that filed
 * it. The sha is validated before any path is built; bytes come only from
 * `PHONE_FILES_DIR/<sha>` — never from a URL or a path supplied by a request.
 * The library lookup is injectable so the route can be tested with a fake
 * library and files dir, with no access to the app's data directory.
 */
import fs from "node:fs";
import path from "node:path";
import { PHONE_FILES_DIR } from "../../../config.ts";
import { SHA256, type Library, type Material } from "../../core/study/model.ts";
import { study } from "../study-runtime.ts";

export interface PhoneServedFile {
	material: Material;
	mime: string;
	bytes: Buffer;
}

export interface ServedPhoneFileDeps {
	/** Library source (a value or a getter). Defaults to the live Study service. */
	library?: Library | (() => Library);
	/** Attachment byte store; defaults to PHONE_FILES_DIR. */
	filesDir?: string;
}

/** Back-compatible alias for the core shape name. */
export type PhoneServedFileDeps = ServedPhoneFileDeps;
/** The name used by the server barrel / served-file route. */
export type ServedPhoneFile = PhoneServedFile;

/** Headers shared by every successful (200/206) and unsatisfiable (416) response. */
export const PHONE_SERVED_HEADERS: Readonly<Record<string, string>> = Object.freeze({
	"Accept-Ranges": "bytes",
	"Cache-Control": "private, max-age=3600",
	"Content-Security-Policy": "sandbox",
	"X-Content-Type-Options": "nosniff",
});

const libraryOf = (deps: ServedPhoneFileDeps): Library =>
	typeof deps.library === "function" ? deps.library() : deps.library ?? study.library();

/**
 * Look up a phone attachment of this subject by sha. Returns null for a bad
 * sha, a missing material, a material of another subject, a non-phone file or
 * missing bytes — the caller turns all of those into the same 404.
 */
export function findPhoneFile(subjectId: string, sha: string, deps: ServedPhoneFileDeps = {}): PhoneServedFile | null {
	if (typeof sha !== "string" || !SHA256.test(sha)) return null;
	if (typeof subjectId !== "string" || !subjectId) return null;
	const material = libraryOf(deps).materials.find((m) =>
		m.sha256 === sha && m.scope.subjectId === subjectId && Boolean(m.phone));
	if (!material?.phone) return null;
	const mime = String(material.phone.mime ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
	if (!mime.startsWith("image/") && !mime.startsWith("audio/")) return null;
	const file = path.join(deps.filesDir ?? PHONE_FILES_DIR, sha);
	try {
		return { material, mime, bytes: fs.readFileSync(file) };
	} catch {
		return null;
	}
}

/** Descriptive alias used by early callers. */
export const findSubjectPhoneFile = findPhoneFile;
