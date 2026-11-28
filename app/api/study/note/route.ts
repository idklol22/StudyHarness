/**
 * /api/study/note — note creation and persistence (FIX B1).
 *
 * GET  → `{ path, files }`: the resolved one-notes-folder path and its `.md`
 *        names, used by the in-app save dialog to warn about duplicates.
 * POST `{ action:"create", subjectId, topicId?, name, subject, text }` → one
 *       atomic create (material + `.md` frontmatter file), returning
 *       `{ material, library, fileName, folder, duplicate }`.
 * POST `{ materialId, text }` → legacy in-place text save for an existing note.
 */
import { StudyInputError, study } from "@/src/server";

export const dynamic = "force-dynamic";

const MAX_NOTE_BYTES = 1024 * 1024;

const json = (body: unknown, status = 200) => Response.json(body, { status });

export function GET() {
	return json(study.noteFolder());
}

export async function POST(request: Request) {
	const raw = await request.text();
	if (raw.length > MAX_NOTE_BYTES) return json({ error: "That note is too large (1 MB max)." }, 413);
	let body: unknown;
	try { body = JSON.parse(raw); }
	catch { return json({ error: "Bad request." }, 400); }
	if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Bad request." }, 400);
	const input = body as Record<string, unknown>;
	try {
		if (input.action === "create") {
			if (typeof input.subjectId !== "string" || !input.subjectId) return json({ error: "A subjectId is required." }, 400);
			if (typeof input.text !== "string") return json({ error: "The note text must be text." }, 400);
			const result = study.createNote({
				subjectId: input.subjectId,
				...(typeof input.topicId === "string" && input.topicId ? { topicId: input.topicId } : {}),
				name: input.name,
				subject: input.subject,
				text: input.text,
			});
			return json(result);
		}
		if (typeof input.materialId !== "string" || !input.materialId) return json({ error: "A materialId is required." }, 400);
		if (typeof input.text !== "string") return json({ error: "The note text must be text." }, 400);
		if (!study.library().materials.some((m) => m.id === input.materialId)) return json({ error: "That file no longer exists." }, 404);
		return json(study.saveNoteText(input.materialId, input.text));
	} catch (error) {
		if (error instanceof StudyInputError) return json({ error: error.message }, 400);
		console.error("[study] note save failed:", error);
		return json({ error: "Could not save the note." }, 500);
	}
}
