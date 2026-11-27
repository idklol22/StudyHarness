/**
 * GET /api/study/subjects/<subjectId>/photos/<sha256> — bytes of a Planner note
 * photo. The sha is validated before any disk access, and the path comes only
 * from `planner-photos.json` for that subject, checked to be inside the study
 * root. Every failure is the same 404; the headers match the filed-files route.
 */
import { findPlannerPhoto, SERVED_MEDIA_HEADERS, type PlannerPhotoDeps } from "@/src/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Exported so tests can inject a temp study root without touching the live data dir. */
export function servePlannerPhoto(
	_request: Request,
	params: { subjectId: string; sha256: string },
	deps: PlannerPhotoDeps = {},
): Response {
	const found = findPlannerPhoto(params.subjectId, params.sha256, deps);
	if (!found) return Response.json({ error: "Photo not found." }, { status: 404 });
	return new Response(new Uint8Array(found.bytes), {
		status: 200,
		headers: {
			"Content-Type": found.mime,
			...SERVED_MEDIA_HEADERS,
			"Content-Length": String(found.bytes.length),
		},
	});
}

export async function GET(request: Request, { params }: { params: Promise<{ subjectId: string; sha256: string }> }) {
	return servePlannerPhoto(request, await params);
}
