/**
 * PATCH /api/today/tasks/:id — change only done, title or date. An unknown
 * (or deleted) task is 404; an empty/malformed body is 400.
 */
import { patchTodayTask, TodayInputError, TodayNotFoundError } from "../../../../../src/server/today.ts";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let raw: unknown;
	try { raw = await request.json(); }
	catch { return Response.json({ error: "Send a JSON object." }, { status: 400 }); }
	try {
		return Response.json(await patchTodayTask(id, raw));
	} catch (error) {
		if (error instanceof TodayInputError) return Response.json({ error: error.message }, { status: 400 });
		if (error instanceof TodayNotFoundError) return Response.json({ error: error.message }, { status: 404 });
		console.error("[today] task patch failed:", error);
		return Response.json({ error: "Could not update task." }, { status: 500 });
	}
}
