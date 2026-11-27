/**
 * GET /api/study/subjects/<subjectId>/files/<sha256> — bytes of a filed media
 * attachment (image/audio) in that subject. The sha is validated before any fs
 * access, and the material must carry `phone` *in the current subject*, so a
 * note moved to another subject cannot reach its old files. Range requests
 * (including suffix ranges) are answered with exact Content-Length so
 * Safari/Electron can seek in audio.
 */
import { parseByteRange } from "@/src/core";
import { findStudyMediaFile, type ServedStudyMediaFileDeps } from "@/src/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The handler, exported so tests can inject a fake library and files dir. */
export function serveStudyMediaFile(
	request: Request,
	params: { subjectId: string; sha256: string },
	deps: ServedStudyMediaFileDeps = {},
): Response {
	const { subjectId, sha256 } = params;
	const found = findStudyMediaFile(subjectId, sha256, deps);
	if (!found) return Response.json({ error: "File not found." }, { status: 404 });

	const base: Record<string, string> = {
		"Content-Type": found.mime,
		"Accept-Ranges": "bytes",
		"Cache-Control": "private, max-age=3600",
		"Content-Security-Policy": "sandbox",
		"X-Content-Type-Options": "nosniff",
	};
	const size = found.bytes.length;
	const range = parseByteRange(request.headers.get("range"), size);
	if (range === "invalid") {
		return new Response(null, {
			status: 416,
			headers: { ...base, "Content-Range": `bytes */${size}` },
		});
	}
	if (range) {
		const bytes = found.bytes.subarray(range.start, range.end + 1);
		return new Response(new Uint8Array(bytes), {
			status: 206,
			headers: {
				...base,
				"Content-Range": `bytes ${range.start}-${range.end}/${size}`,
				"Content-Length": String(bytes.length),
			},
		});
	}
	return new Response(new Uint8Array(found.bytes), {
		status: 200,
		headers: { ...base, "Content-Length": String(size) },
	});
}

export async function GET(request: Request, { params }: { params: Promise<{ subjectId: string; sha256: string }> }) {
	return serveStudyMediaFile(request, await params);
}
