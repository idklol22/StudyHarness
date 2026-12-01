/** GET /api/study/materials/<materialId>/file — the managed copy (PDF, text or filed media), streamed. */
import fs from "node:fs";
import { Readable } from "node:stream";
import { StudyInputError, study } from "@/src/server";
import { mediaExtension, parseByteRange } from "@/src/core";

export const dynamic = "force-dynamic";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	pdf: "application/pdf",
	txt: "text/plain; charset=utf-8",
	m4a: "audio/mp4",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	webm: "audio/webm",
	png: "image/png",
	jpg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

export async function GET(request: Request, { params }: { params: Promise<{ materialId: string }> }) {
	const { materialId } = await params;
	try {
		const material = study.material(materialId);
		const ext = material.phone ? mediaExtension(material.phone.mime) : null;
		const file = material.phone && ext ? study.mediaPath(material.sha256, ext) : study.materialPath(material.sha256);
		if (!fs.existsSync(file)) return Response.json({ error: "That file is no longer stored." }, { status: 404 });
		const size = fs.statSync(file).size;
		const contentType = (ext ? CONTENT_TYPES[ext] : undefined)
			?? (material.phone ? "application/octet-stream" : material.kind === "text" ? "text/plain; charset=utf-8" : "application/pdf");
		// An uploaded PDF must not run in the app origin; sniffing must not override MIME.
		const base: Record<string, string> = {
			"Content-Type": contentType,
			"Accept-Ranges": "bytes",
			"Cache-Control": "private, max-age=3600",
			"Content-Security-Policy": "sandbox",
			"X-Content-Type-Options": "nosniff",
		};
		// pdf.js range/streaming: partial reads answer 206 so only needed bytes
		// move (also over the desktop app:// protocol, which forwards Range).
		const range = parseByteRange(request.headers.get("range"), size);
		if (range === "invalid") return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
		const open = (opts?: { start: number; end: number }) =>
			Readable.toWeb(fs.createReadStream(file, opts)) as unknown as ReadableStream<Uint8Array>;
		if (range) {
			return new Response(open(range), {
				status: 206,
				headers: { ...base, "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) },
			});
		}
		return new Response(open(), { headers: { ...base, "Content-Length": String(size) } });
	} catch (error) {
		return Response.json({ error: error instanceof StudyInputError ? error.message : "Could not load the file." }, { status: error instanceof StudyInputError ? 404 : 500 });
	}
}
