/**
 * GET /api/phone/messages — the Planner↔Harness conversation from local state,
 * after one gated hub pull + outbox retry. Unconfigured: {configured:false}.
 */
import { getPhoneMessages } from "@/src/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
	try {
		return Response.json(await getPhoneMessages());
	} catch {
		console.error("[phone] could not load messages");
		return Response.json({ error: "Could not load messages." }, { status: 500 });
	}
}
