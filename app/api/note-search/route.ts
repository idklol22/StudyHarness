/**
 * GET /api/note-search?q=<text> — search filed Markdown notes by title and
 * body. Returns the same pure result shape as the client-side search, so the
 * Files panel can use either without changing its rendering.
 */
import { study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const query = new URL(request.url).searchParams.get("q") ?? "";
	return Response.json({ results: study.noteSearch(query) });
}
