/**
 * POST /api/phone/message — multipart text + up to six image/audio files.
 * The message is saved locally first; a failed hub push stays in the outbox.
 */
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import { createPhoneMessage, PhoneInputError, type PhoneUploadFile } from "@/src/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 6 * 15 * 1024 * 1024 + 1024 * 1024; // six 15 MB files + form overhead

export async function POST(request: Request) {
	let form: FormData;
	try { form = await readBoundedFormData(request, MAX_BODY_BYTES, request.signal); }
	catch (error) {
		if (error instanceof FormBodyLimitError) return Response.json({ error: "Upload too large." }, { status: 413 });
		return Response.json({ error: "Could not read the upload." }, { status: 400 });
	}

	const files: PhoneUploadFile[] = [];
	for (const value of form.getAll("files")) {
		if (!value || typeof value === "string" || typeof value.arrayBuffer !== "function") continue;
		files.push({ name: value.name, mime: value.type, bytes: new Uint8Array(await value.arrayBuffer()) });
	}
	const text = form.get("text");
	const subjectId = form.get("subjectId");
	const topicId = form.get("topicId");
	try {
		return Response.json(await createPhoneMessage({
			text: typeof text === "string" ? text : "",
			subjectId: typeof subjectId === "string" ? subjectId : null,
			topicId: typeof topicId === "string" ? topicId : null,
			files,
		}));
	} catch (error) {
		if (error instanceof PhoneInputError) return Response.json({ error: error.message }, { status: 400 });
		console.error("[phone] could not save message");
		return Response.json({ error: "Could not save message." }, { status: 500 });
	}
}
