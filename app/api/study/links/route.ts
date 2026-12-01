/**
 * GET  /api/study/links — { links: StudyLink[], suggestions: SameSuggestion[] }.
 * POST /api/study/links — one action per request:
 *   {action:"add", a, b, relation}    → {link, links}
 *   {action:"remove", id}             → {links}
 *   {action:"set-relation", id, relation} → {link, links}
 *   {action:"dismiss", a, b}          → {dismissed}   (never suggest this pair again)
 *   {action:"sync"}                   → {links, created, removed}  (reconcile auto links)
 * Bad input is a 400 with a `StudyInputError` message. No auth/session changes.
 */
import { StudyInputError, study } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json(study.links());
}

const text = (value: unknown, label: string): string => {
	if (typeof value !== "string" || !value) throw new StudyInputError(`${label} is required.`);
	return value;
};
const relation = (value: unknown): "same" | "related" => {
	if (value !== "same" && value !== "related") throw new StudyInputError("relation must be \"same\" or \"related\".");
	return value;
};

export async function POST(request: Request) {
	let raw: Record<string, unknown>;
	try { raw = (await request.json()) as Record<string, unknown>; }
	catch { return Response.json({ error: "The request body must be JSON." }, { status: 400 }); }
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "The request body must be an object." }, { status: 400 });
	try {
		switch (raw.action) {
			case "add": return Response.json(study.addLink({ a: raw.a, b: raw.b, relation: raw.relation }));
			case "remove": return Response.json(study.removeLink(text(raw.id, "id")));
			case "set-relation": return Response.json(study.setRelation(text(raw.id, "id"), relation(raw.relation)));
			case "dismiss": return Response.json(study.dismissLinkSuggestion(raw.a, raw.b));
			case "sync": return Response.json(study.syncAutoLinks());
			default: return Response.json({ error: "Unknown action." }, { status: 400 });
		}
	} catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 400 });
		console.error("[study] links action failed:", error);
		return Response.json({ error: "Could not change links." }, { status: 500 });
	}
}
