/**
 * GET /api/today?date=YYYY-MM-DD — Today's grouped tasks, month marks, coming
 * up list and study widgets. An omitted date is local today.
 */
import { isValidDateISO, localDateISO } from "../../../src/core/today/date.ts";
import { getToday } from "../../../src/server/today.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const raw = new URL(request.url).searchParams.get("date");
	let date = localDateISO();
	if (raw !== null) {
		if (!isValidDateISO(raw)) return Response.json({ error: "Date must be YYYY-MM-DD." }, { status: 400 });
		date = raw;
	}
	try {
		return Response.json(await getToday(date));
	} catch (error) {
		console.error("[today] GET failed:", error);
		return Response.json({ error: "Could not load Today." }, { status: 500 });
	}
}
