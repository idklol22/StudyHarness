/** POST /api/study/materials/:id/rescan — re-run the background digest (text, topics, ideas) of one file. */
import { StudyInputError, digestMaterial, resolveEngine, study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ materialId: string }> }) {
	const { materialId } = await ctx.params;
	try { digestMaterial(study.material(materialId).id, { engineFor: resolveEngine }); }
	catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 404 });
		throw error;
	}
	return Response.json({ started: true });
}
