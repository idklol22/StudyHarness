/**
 * T85 — the ONE pure reading-totals helper. The subject page, the subjects list
 * and Today all reduce their files through this module, so a file shared by
 * several topics counts once, with the same numbers, everywhere.
 */
import type { Material } from "./model.ts";

/** One material reference, carrying the progress already supplied by the caller. */
export interface FileReading {
	sha256: string;
	subjectId: string;
	materialId: string;
	pages: number;
	readPages: number;
}

export interface ReadingTotals { files: number; pages: number; readPages: number; readPct: number }

/**
 * `largest` keeps the largest page count and the largest clamped read count
 * among copies of one hash (the subjects-list rule); `first` keeps exactly the
 * first reading in input order (Today's first-owned-copy rule).
 */
export type DedupePolicy = "largest" | "first";

const pageCountOf = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
const clampRead = (n: number, pages: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(pages, Math.round(n))) : 0);

/**
 * Totals over distinct sha256 hashes. Reads are clamped to each copy's own
 * page count before deduping; missing progress is supplied as `0` by the caller
 * and never invented here.
 */
export function readingTotals(readings: readonly FileReading[], policy: DedupePolicy = "largest"): ReadingTotals {
	const byHash = new Map<string, { pages: number; readPages: number }>();
	for (const reading of readings) {
		const pages = pageCountOf(reading.pages);
		const readPages = clampRead(reading.readPages, pages);
		const kept = byHash.get(reading.sha256);
		if (!kept) { byHash.set(reading.sha256, { pages, readPages }); continue; }
		if (policy === "first") continue;
		kept.pages = Math.max(kept.pages, pages);
		kept.readPages = Math.max(kept.readPages, readPages);
	}
	let files = 0, pages = 0, readPages = 0;
	for (const kept of byHash.values()) {
		files++;
		pages += kept.pages;
		readPages += kept.readPages;
	}
	return { files, pages, readPages, readPct: pages ? Math.round((readPages / pages) * 100) : 0 };
}

/** The same dedupe policy over materials: `largest` compares `pageCount`, ties keep the first input material. */
export function uniqueMaterialsByHash(files: readonly Material[], policy: DedupePolicy = "largest"): Material[] {
	const byHash = new Map<string, Material>();
	for (const material of files) {
		const kept = byHash.get(material.sha256);
		if (!kept) { byHash.set(material.sha256, material); continue; }
		if (policy === "first") continue;
		if (material.pageCount > kept.pageCount) byHash.set(material.sha256, material);
	}
	return [...byHash.values()];
}
