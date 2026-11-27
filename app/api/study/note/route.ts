/**
 * POST /api/study/note — save the plain Markdown text of a note material.
 *
 * JSON `{ materialId, text }`, at most 1 MB. The material keeps its id (the
 * tile points at it); only its stored bytes, hash, page count and memory
 * change. Returns `{ material, library }` so the caller can refresh at once.
 */
import { StudyInputError, study } from "@/src/server";

export const dynamic = "force-dynamic";

const MAX_NOTE_BYTES = 1024 * 1024;

const json = (body: unknown, status = 200) => Response.json(body, { status });

export async function POST(request: Request) {
	const raw = await request.text();
	if (raw.length > MAX_NOTE_BYTES) return json({ error: "That note is too large (1 MB max)." }, 413);
	let body: unknown;
	try { body = JSON.parse(raw); }
	catch { return json({ error: "Bad request." }, 400); }
	if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Bad request." }, 400);
	const input = body as Record<string, unknown>;
	if (typeof input.materialId !== "string" || !input.materialId) return json({ error: "A materialId is required." }, 400);
	if (typeof input.text !== "string") return json({ error: "The note text must be text." }, 400);
	if (!study.library().materials.some((m) => m.id === input.materialId)) return json({ error: "That file no longer exists." }, 404);
	try {
		const result = study.saveNoteText(input.materialId, input.text);
		return json(result);
	} catch (error) {
		if (error instanceof StudyInputError) return json({ error: error.message }, 400);
		console.error("[study] note save failed:", error);
		return json({ error: "Could not save the note." }, 500);
	}
}
