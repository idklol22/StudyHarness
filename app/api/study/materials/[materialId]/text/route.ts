/**
 * POST /api/study/materials/:id/text { text } — replace a note's text.
 * The body is bounded (content-length and a streamed read cap), the material
 * must be a text note, and the Study service writes the new bytes atomically.
 */
import { StudyInputError, editText, study } from "@/src/server";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 5 * 1024 * 1024 + 16 * 1024; // 5 MB of text + JSON envelope

export async function POST(request: Request, { params }: { params: Promise<{ materialId: string }> }) {
	const { materialId } = await params;
	try {
		if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw new StudyInputError("That request is too large.");
		// Bound the streamed body too: a client may omit or lie about content-length.
		const chunks: Uint8Array[] = [];
		let total = 0;
		if (request.body) {
			const reader = request.body.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					total += value.byteLength;
					if (total > MAX_BODY_BYTES) throw new StudyInputError("That request is too large.");
					chunks.push(value);
				}
			} finally { reader.releaseLock(); }
		}
		const body = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
		const raw = JSON.parse(body || "{}") as { text?: unknown };
		if (!raw || typeof raw.text !== "string") throw new StudyInputError("Text must be a string.");
		const material = study.material(materialId);
		if (material.kind !== "text") throw new StudyInputError("Only notes can have their text edited.");
		await editText(materialId, raw.text);
		return Response.json({ library: study.library() });
	} catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 400 });
		return Response.json({ error: error instanceof Error ? error.message : "Could not save the note." }, { status: 400 });
	}
}
