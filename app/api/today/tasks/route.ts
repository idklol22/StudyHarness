/**
 * POST /api/today/tasks — add a task to the selected local date. A hub push
 * failure is not an HTTP error: the row is kept locally and synced:false.
 */
import { createTodayTask, TodayInputError } from "../../../../src/server/today.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	let raw: unknown;
	try { raw = await request.json(); }
	catch { return Response.json({ error: "Send a JSON object." }, { status: 400 }); }
	try {
		return Response.json(await createTodayTask(raw));
	} catch (error) {
		if (error instanceof TodayInputError) return Response.json({ error: error.message }, { status: 400 });
		console.error("[today] task create failed:", error);
		return Response.json({ error: "Could not save task." }, { status: 500 });
	}
}
