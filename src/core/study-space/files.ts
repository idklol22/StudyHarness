/**
 * 01-T124 — pure rules for the Workspace Files panel. No React, no DOM, no IO:
 * the shell imports these through `@/src/core` (see eslint.config.mjs), and the
 * same helpers are pinned by tests/study-space-files.test.ts.
 *
 * A file filed under several topics of one subject is ONE folder row: the
 * "largest" hash dedupe (T85) picks its representative. Display titles go
 * through `materialTitle`, which never trims a real `13 (1).pdf` bracket.
 */
import { materialTitle } from "../study/overview.ts";
import { materialsUnder, type Library, type Material } from "../study/model.ts";
import { uniqueMaterialsByHash } from "../study/reading-totals.ts";

/** What the panel's icon shows: a normal PDF, lecture slides, a note, or a Planner-generated note. */
export type FileKind = "pdf" | "slides" | "note" | "generated";

/** One row in a subject folder. `id` is the material id (T125 opens this file). */
export interface FileEntry {
	id: string;
	subjectId: string;
	title: string;
	kind: FileKind;
	pageCount: number;
}

/** A subject folder. Subjects with no files are kept, with an empty `files` list. */
export interface FileGroup {
	subjectId: string;
	name: string;
	color?: number;
	files: FileEntry[];
}

/** Extra behaviour for opening a file; T125 owns tile insertion, this task only carries the callback. */
export interface OpenFileOptions {
	newColumn?: boolean;
	focus?: boolean;
}

export type OnOpenFile = (entry: FileEntry, opts?: OpenFileOptions) => void;

/** Text files are notes; Planner hand-offs are generated; lecture slides keep their own glyph. */
export function fileKindOf(m: Material): FileKind {
	// Planner notes and slides carry `kind: "text"` too — check meta first so a
	// generated hand-off keeps its LayersIcon rather than degrading to a plain note.
	if (m.meta?.source === "planner") return "generated";
	if (m.meta?.kind === "slides") return "slides";
	if (m.kind === "text") return "note";
	if (m.meta?.source === "notes") return "note";
	return "pdf";
}

/** `68 pp.` for a real file, `—` for a zero-page / missing count. */
export function pageCountLabel(entry: Pick<FileEntry, "pageCount">): string {
	const count = Number.isFinite(entry.pageCount) ? Math.max(0, Math.round(entry.pageCount)) : 0;
	return count === 0 ? "—" : `${count} pp.`;
}

/** Subject folders in library order, each with its hash-deduplicated files sorted by title. */
export function groupFilesBySubject(library: Library): FileGroup[] {
	return library.subjects.map((subject) => {
		const materials = uniqueMaterialsByHash(materialsUnder(library, { subjectId: subject.id }), "largest");
		const files = materials
			.map((m): FileEntry => ({
				id: m.id,
				subjectId: subject.id,
				title: materialTitle(m),
				kind: fileKindOf(m),
				pageCount: m.pageCount,
			}))
			.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
		return {
			subjectId: subject.id,
			name: subject.name,
			...(subject.color !== undefined ? { color: subject.color } : {}),
			files,
		};
	});
}

/**
 * Case-insensitive filter on subject name OR file title. A subject-name hit
 * keeps every file in that folder; otherwise only matching rows survive.
 * Empty/blank query returns every group; nothing is mutated.
 */
export function filterFiles(groups: readonly FileGroup[], query: string): FileGroup[] {
	const q = query.trim().toLowerCase();
	if (!q) return groups.slice();
	const out: FileGroup[] = [];
	for (const group of groups) {
		if (group.name.toLowerCase().includes(q)) {
			out.push(group);
			continue;
		}
		const files = group.files.filter((f) => f.title.toLowerCase().includes(q));
		if (files.length) out.push({ ...group, files });
	}
	return out;
}
