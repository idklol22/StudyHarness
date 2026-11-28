/**
 * POST /api/study/note-image — store an image pasted into a Markdown note.
 * Multipart fields: `subjectId`, optional `materialId`, `image` (PNG/JPEG/WebP/GIF, ≤ 10 MB).
 * `materialId` is optional so an image can be pasted into a note whose draft is
 * still in localStorage (before the save dialog creates the material).
 * The bytes are keyed by their SHA-256 and served from `/api/study/note-image/<hash>`.
 */
import { StudyInputError, study } from "@/src/server";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";

export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_IMAGE_BYTES + 1024 * 1024, request.signal);
	} catch (error) {
		if (error instanceof FormBodyLimitError) {
			return Response.json({ error: `Image must be at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB.` }, { status: 413 });
		}
		return Response.json({ error: "Could not read the upload." }, { status: 400 });
	}
	const subjectId = form.get("subjectId");
	const materialId = form.get("materialId");
	if (typeof subjectId !== "string" || !subjectId) {
		return Response.json({ error: "subjectId is required." }, { status: 400 });
	}
	if (materialId !== null && (typeof materialId !== "string" || !study.library().materials.some((m) => m.id === materialId))) {
		return Response.json({ error: "That file no longer exists." }, { status: 404 });
	}
	const image = form.get("image");
	if (!image || typeof image !== "object" || !("arrayBuffer" in image)) {
		return Response.json({ error: "No image was uploaded." }, { status: 400 });
	}
	const file = image as File;
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!bytes.byteLength) return Response.json({ error: "That image is empty." }, { status: 400 });
	if (bytes.byteLength > MAX_IMAGE_BYTES) {
		return Response.json({ error: `Image must be at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB.` }, { status: 413 });
	}
	try {
		const saved = study.saveNoteImage(bytes, file.type);
		return Response.json({ url: saved.url }, { status: 200 });
	} catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 400 });
		console.error("[study] note image upload failed:", error);
		return Response.json({ error: "Could not store that image." }, { status: 500 });
	}
}
