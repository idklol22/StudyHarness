/**
 * GET /api/study/note-image/<sha256> — stream a pasted note image by content
 * hash. No user input reaches a path: only a lowercase 64-hex hash is accepted.
 */
import { SHA256 } from "@/src/core";
import { study } from "@/src/server";

export const dynamic = "force-dynamic";

type NoteImageContext = { params: Promise<{ sha256: string }> | { sha256: string } };

async function paramsOf(context: NoteImageContext): Promise<{ sha256: string }> {
	const value = context.params;
	return value && typeof value === "object" && "then" in value
		? await (value as Promise<{ sha256: string }>)
		: (value as { sha256: string });
}

export async function GET(_request: Request, context: NoteImageContext) {
	const { sha256 } = await paramsOf(context);
	if (typeof sha256 !== "string" || !SHA256.test(sha256)) {
		return Response.json({ error: "Invalid image hash." }, { status: 400 });
	}
	const image = study.noteImage(sha256);
	if (!image) return Response.json({ error: "Image not found." }, { status: 404 });
	return new Response(new Uint8Array(image.bytes), {
		headers: { "Content-Type": image.mimeType, "Cache-Control": "private, max-age=3600" },
	});
}
