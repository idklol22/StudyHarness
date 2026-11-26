/**
 * GET /api/search — two honest shapes, one route:
 *
 * - no `q` (or whitespace-only): the search engines' status
 *   `{ available, engine, reason }` — Settings' reason line depends on it.
 *   Never a key, never a secret: `engine` is the ACTIVE engine when live
 *   (auto-detection or the explicit pin), `reason` the one-line explanation.
 * - `?q=<text>`: the search-and-ask palette's ranked sections
 *   `{ q, sections: { files, ideas, chats, do } }`, built from the local
 *   Study library + chat summaries. No PDF I/O, no model calls, no secrets.
 */

import { buildPaletteCorpus, groupPaletteResults, PALETTE_QUERY_MAX } from "@/src/core";
import { listChats, searchStatus, study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const url = new URL(request.url);
	const raw = url.searchParams.get("q");
	// Whitespace-only reads exactly like no q — existing callers (Settings'
	// reason line) keep the unchanged status response.
	if (raw === null || !raw.trim()) return Response.json(searchStatus());

	const q = raw.trim().slice(0, PALETTE_QUERY_MAX);
	const corpus = buildPaletteCorpus(study.library(), listChats(), q);
	return Response.json({ q, sections: groupPaletteResults(q, corpus) });
}
