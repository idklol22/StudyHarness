/**
 * Notes as files (T81): every rich notebook becomes one Markdown TEXT material in its subject/topic library,
 * so notes appear in Files next to the other sources. Pure: no IO and no model calls — storage is injected,
 * which keeps the serialization, naming and idempotent fold deterministic and testable.
 */
import { NAME_MAX, type Library, type Material, type StudyScope } from "./model.ts";
import { diagramText } from "./diagram.ts";
import type { Element, LearnerLayer, Notebook } from "./notes.ts";

/** A notebook together with the library scope it belongs to. */
export interface NoteEntry {
	id: string;
	title: string;
	createdAt: string;
	/** Present during migration; the pure serializers only need the entry itself. */
	scope?: StudyScope;
}

interface ScopedEntry extends NoteEntry {
	scope: StudyScope;
}

export interface NoteMigrationDeps {
	library: Library;
	/** Every subject and topic from the library. */
	scopes: StudyScope[];
	listNotebooks: (s: StudyScope) => Array<{ id: string; title: string; createdAt: string }>;
	readNotebook: (s: StudyScope, id: string) => Notebook;
	/** notebookId → materialId, read from the migration map. */
	map: Readonly<Record<string, string>>;
	addMaterial: (i: { bytes: Buffer; fileName: string; scope: StudyScope }) => Promise<{ material: { id: string }; created: boolean }>;
	materialOf: (id: string) => Material | undefined;
	setMeta: (id: string, meta: Material["meta"]) => void;
}

export interface NoteMigrationResult {
	map: Record<string, string>;
	created: number;
	skipped: number;
	failed: string[];
}

/** One element as Markdown lines. The raw JSON appendix carries what Markdown cannot (geometry and history). */
function elementMarkdown(el: Element): string {
	switch (el.type) {
		case "heading": return `### ${el.text}`;
		case "text": return el.text;
		case "bullets": return el.items.map((item) => `- ${item}`).join("\n");
		case "box": return `> **${el.kind}${el.title ? `: ${el.title}` : ""}** — ${el.text}`;
		case "sticky": return `*Margin note: ${el.text}*`;
		case "steps": return el.steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
		case "figure": {
			const caption = el.caption ?? `figure from ${el.materialId} p. ${el.page}`;
			return [`![${caption}](/api/study/pages/${el.materialId}/${el.page})`, ...(el.marks ?? []).map((m) => `- mark ${m.kind} at (${m.x},${m.y})`)].join("\n");
		}
		case "diagram": return `Diagram: ${diagramText(el.diagram)}`;
		case "math": return [`$$${el.latex}$$`, ...(el.text ? [el.text] : [])].join("\n");
	}
}

/** The learner's own ink is a separate layer, keyed by page id, so it is rendered after the page's elements. */
function inkMarkdown(layer: LearnerLayer | undefined): string[] {
	if (!layer) return [];
	const lines = [
		...(layer.stickies ?? []).map((s) => `- Sticky at (${s.x},${s.y}): ${s.text}`),
		...(layer.strokes ?? []).map((s) => `- ${s.tool} stroke (${s.points.length} points)`),
	];
	return lines.length ? ["### Learner ink", ...lines] : [];
}

/**
 * The whole notebook, deterministically. Pages keep their order; every block kind has a readable rendering;
 * the four-backtick fenced JSON appendix round-trips to the original Notebook, so marks, stroke coordinates and
 * edit history survive even though the Markdown reader only shows the readable part.
 */
export function notebookToMarkdown(entry: NoteEntry, book: Notebook): string {
	const pages = book.pages.map((page, i) => {
		const blocks = [...page.elements.map(elementMarkdown), ...inkMarkdown(book.learner[page.id])].filter(Boolean);
		return [`## Page ${i + 1}`, ...blocks].join("\n\n");
	});
	const raw = `## Original notebook (raw)\n\n\`\`\`\`json\n${JSON.stringify(book, null, 2)}\n\`\`\`\`\n`;
	return [`# ${entry.title}`, `Created ${entry.createdAt}`, ...pages, raw].join("\n\n");
}

/** `<YYYY-MM-DD> <title>.md`, sanitized and capped at NAME_MAX; collisions get ` (2)`, ` (3)`… (case-insensitive). */
export function migrationFileName(entry: Pick<NoteEntry, "title" | "createdAt">, usedNames: Iterable<string>): string {
	const used = new Set([...usedNames].map((name) => name.toLowerCase()));
	const base = `${entry.createdAt.slice(0, 10)} ${entry.title}`
		.replace(/[\\/\r\n\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim() || "notes";
	const maxStem = NAME_MAX - ".md".length;
	let name = `${base.slice(0, maxStem)}.md`;
	for (let n = 2; used.has(name.toLowerCase()); n++) {
		const suffix = ` (${n})`;
		name = `${base.slice(0, maxStem - suffix.length).trimEnd()}${suffix}.md`;
	}
	return name;
}

/**
 * One-shot fold: a notebook whose mapped material still exists is never touched; a missing mapping (or a stale id)
 * re-adds it. Failures are recorded per notebook so one bad notebook never aborts the rest. Never deletes notes
 * docs and never changes the library version.
 */
export async function migrateNotes(deps: NoteMigrationDeps): Promise<NoteMigrationResult> {
	const map: Record<string, string> = { ...deps.map };
	const usedNames = new Set<string>();
	const failed: string[] = [];
	let created = 0, skipped = 0;

	for (const scope of deps.scopes) {
		let entries: ScopedEntry[];
		try {
			entries = deps.listNotebooks(scope).map((entry) => ({ ...entry, scope }));
		} catch {
			failed.push(scope.topicId ?? scope.subjectId);
			continue;
		}
		for (const entry of entries) {
			try {
				const mapped = map[entry.id];
				if (mapped && deps.materialOf(mapped)) { skipped++; continue; }
				const book = deps.readNotebook(entry.scope, entry.id);
				if (!book.pages.length) { skipped++; continue; }

				const fileName = migrationFileName(entry, usedNames);
				usedNames.add(fileName.toLowerCase());
				const bytes = Buffer.from(notebookToMarkdown(entry, book), "utf8");
				const added = await deps.addMaterial({ bytes, fileName, scope: entry.scope });
				if (added.created) created++;
				if (added.created || deps.materialOf(added.material.id)?.meta?.source === "notes") {
					deps.setMeta(added.material.id, {
						source: "notes",
						notebookId: entry.id,
						kind: "other",
						date: entry.createdAt.slice(0, 10),
						title: entry.title,
					});
				}
				map[entry.id] = added.material.id;
			} catch {
				failed.push(entry.id);
				continue;
			}
		}
	}
	return { map, created, skipped, failed };
}
