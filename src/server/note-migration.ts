/**
 * Notes-as-files migration runner (T81). Wires the pure fold in core/study/note-migration.ts to the real Study
 * library and notebook store. `note-migration.json` maps notebookId → materialId so the migration runs once:
 * existing notes docs are left in place and the library version is never touched.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { emptyNotebook, type Notebook } from "../core/study/notes.ts";
import { migrateNotes, type NoteMigrationResult } from "../core/study/note-migration.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { studyStore } from "../store/study.ts";
import { notebooksOf } from "./study-notes.ts";
import { study } from "./study-runtime.ts";

/** Only string → string entries survive; a hand-edited map must never inject junk ids. */
export function parseNoteMigrationMap(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

const MAP_FILE = path.join(/* turbopackIgnore: true */ PATHS.study, "note-migration.json");

/** The concrete map in `<data>/study/note-migration.json`, written crash-safely like planner-notes.ts. */
export const noteMigrationMap = {
	read(): Record<string, string> {
		try { return parseNoteMigrationMap(JSON.parse(fs.readFileSync(MAP_FILE, "utf8"))); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
	},
	write(map: Record<string, string>): void {
		fs.mkdirSync(path.dirname(MAP_FILE), { recursive: true });
		writeFileAtomicSync(MAP_FILE, JSON.stringify(map, null, "\t") + "\n");
	},
};

/** Migrate every notebook of every subject/topic in the library. Safe to call on every server start. */
export async function migrateNotebooksToMaterials(): Promise<NoteMigrationResult> {
	const library = study.library();
	const scopes = library.subjects.flatMap((subject) => [
		{ subjectId: subject.id },
		...library.topics.filter((topic) => topic.subjectId === subject.id).map((topic) => ({ subjectId: subject.id, topicId: topic.id })),
	]);
	const before = noteMigrationMap.read();
	const result = await migrateNotes({
		library,
		scopes,
		listNotebooks: notebooksOf,
		readNotebook: (scope, id) => studyStore.readDoc<Notebook>("notes", id, emptyNotebook()),
		map: before,
		addMaterial: (input) => study.addMaterial(input),
		// Read fresh: earlier entries of this run may have added a material after `library` was read.
		materialOf: (id) => study.library().materials.find((material) => material.id === id),
		setMeta: (id, meta) => study.setMaterialMeta(id, meta),
	});
	if (JSON.stringify(result.map) !== JSON.stringify(before)) noteMigrationMap.write(result.map);
	return result;
}
