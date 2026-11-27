/**
 * GET /api/phone/file/:sha256 — attachment bytes with the mime saved on the
 * referencing message. 404 for a missing/unconfigured file; the hex check
 * happens before any path is built.
 */
import { getPhoneFile } from "@/src/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ sha256: string }> }) {
	const { sha256 } = await params;
	try {
		const result = await getPhoneFile(sha256);
		if (!result.configured) return Response.json({ configured: false }, { status: 404 });
		if (!result.file) return Response.json({ error: "File not found." }, { status: 404 });
		return new Response(new Uint8Array(result.file.bytes), {
			headers: {
				"Content-Type": result.file.mime,
				"Cache-Control": "private, max-age=3600",
				// An attachment opened directly (e.g. an SVG) must never run script.
				"Content-Security-Policy": "sandbox",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch {
		console.error("[phone] could not read attachment");
		return Response.json({ error: "Could not read attachment." }, { status: 500 });
	}
}
