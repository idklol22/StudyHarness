/** GET /api/study/materials/<materialId>/file — the managed copy (PDF, text or filed media), streamed. */
import fs from "node:fs";
import { Readable } from "node:stream";
import { StudyInputError, study } from "@/src/server";
import { mediaExtension } from "@/src/core";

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

export async function GET(_request: Request, { params }: { params: Promise<{ materialId: string }> }) {
	const { materialId } = await params;
	try {
		const material = study.material(materialId);
		const ext = material.phone ? mediaExtension(material.phone.mime) : null;
		const file = material.phone && ext ? study.mediaPath(material.sha256, ext) : study.materialPath(material.sha256);
		if (!fs.existsSync(file)) return Response.json({ error: "That file is no longer stored." }, { status: 404 });
		const stream = Readable.toWeb(fs.createReadStream(file)) as unknown as ReadableStream<Uint8Array>;
		const contentType = (ext ? CONTENT_TYPES[ext] : undefined)
			?? (material.phone ? "application/octet-stream" : material.kind === "text" ? "text/plain; charset=utf-8" : "application/pdf");
		return new Response(stream, {
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "private, max-age=3600",
				// Match the other served-study-file routes: an uploaded PDF must
				// not run in the app origin, and sniffing must not override MIME.
				"Content-Security-Policy": "sandbox",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch (error) {
		return Response.json({ error: error instanceof StudyInputError ? error.message : "Could not load the file." }, { status: error instanceof StudyInputError ? 404 : 500 });
	}
}
