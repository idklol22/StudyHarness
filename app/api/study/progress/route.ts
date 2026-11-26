/**
 * GET /api/study/progress?subjectId=… — per-file reading/coverage numbers for the Overview dashboard.
 * `readPages` comes from the agent's material memory (read[] per SHA-256); `notedPages` counts the distinct pages
 * the subject's saved notebooks cover. Both are clamped to the file's page count. T78 adds `lastReadPage` (the
 * highest valid read page) and `lastReadAt` (the page-memory file's mtime) for the subject page's progress card.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "@/config";
import { coverageByFile } from "@/src/core";
import { study, subjectNotebooks } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	const subjectId = new URL(request.url).searchParams.get("subjectId");
	if (!subjectId) return Response.json({ error: "subjectId is required." }, { status: 400 });
	try {
		const lib = study.library();
		if (!lib.subjects.some((s) => s.id === subjectId)) return Response.json({ error: "That subject no longer exists." }, { status: 400 });
		const materials = lib.materials.filter((m) => m.scope.subjectId === subjectId);
		const byFile = coverageByFile(materials, subjectNotebooks(subjectId));
		const progress = materials.map((m) => {
			const readList = study.readMemory(m.sha256).read.filter((n) => n >= 1 && n <= m.pageCount);
			const read = new Set(readList);
			const noted = new Set<number>();
			for (const part of byFile.get(m.id)?.parts ?? []) {
				for (let n = Math.max(1, part.from); n <= Math.min(m.pageCount, part.to); n++) noted.add(n);
			}
			const lastReadPage = readList.length
				? Math.max(1, Math.min(m.pageCount, readList.reduce((best, n) => Math.max(best, n), 1)))
				: 0;
			let lastReadAt = 0;
			try {
				lastReadAt = fs.statSync(path.join(/* turbopackIgnore: true */ PATHS.study, "memory", `${m.sha256}.json`)).mtimeMs;
			} catch { /* no page memory yet — never invent a read time */ }
			return { id: m.id, pageCount: m.pageCount, readPages: read.size, notedPages: noted.size, lastReadPage, lastReadAt };
		});
		return Response.json({ materials: progress });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not read progress." }, { status: 400 });
	}
}
