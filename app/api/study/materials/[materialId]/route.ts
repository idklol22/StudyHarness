/** DELETE /api/study/materials/:id — remove a file, the topics/ideas that came only from it, and its stored bytes if nothing else shares them. */
import { StudyInputError, study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, ctx: { params: Promise<{ materialId: string }> }) {
	const { materialId } = await ctx.params;
	try { study.removeMaterial(materialId); }
	catch (error) {
		if (error instanceof StudyInputError) return Response.json({ error: error.message }, { status: 404 });
		throw error;
	}
	return Response.json({ library: study.library() });
}
