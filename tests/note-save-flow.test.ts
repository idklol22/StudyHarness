/** FIX B1 — note naming, drafts, frontmatter files, atomic create and hash identity. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	addMaterial,
	clearNoteDraft,
	emptyLibrary,
	noteFileName,
	parseNoteFile,
	readNoteDraft,
	sanitizeNoteName,
	serializeNoteFile,
	uniqueNoteFileName,
	writeNoteDraft,
	type Library,
} from "../src/core/index.ts";
import { createStudyService, type StudyPdf } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const roots: Array<{ root: string; notes: string }> = [];
afterEach(() => {
	for (const { root, notes } of roots.splice(0)) {
		fs.rmSync(root, { recursive: true, force: true });
		fs.rmSync(notes, { recursive: true, force: true });
	}
});

const pdf: StudyPdf = {
	async pageCount() { return 1; },
	async texts() { return []; },
	async render() { return []; },
};

function setup() {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "b1-notes-"));
	const root = path.join(base, "study");
	const notes = path.join(base, "notes");
	roots.push({ root, notes });
	const store = createStudyStore(root, () => {}, notes);
	const study = createStudyService(store, pdf);
	const subject = study.createSubject("Cell Biology");
	return { study, store, subject };
}

describe("note name validation", () => {
	it("removes separators and invalid Windows characters", () => {
		assert.equal(sanitizeNoteName("../../etc/passwd"), ".. .. etc passwd");
		assert.equal(sanitizeNoteName('C:\\Users\\me\\file?.md'), "C Users me file .md");
		assert.equal(sanitizeNoteName('a<b>c:d"e|f*g?h'), "a b c d e f g h");
		assert.equal(sanitizeNoteName("   "), "New note");
		assert.equal(sanitizeNoteName("x".repeat(500)).length, 90);
		const fileName = noteFileName("Week 1: intro", "2026-11-29");
		assert.match(fileName, /^2026-11-29 Week 1 intro\.md$/);
		assert(!/[\\/:*?"<>|]/.test(fileName.slice(11)));
	});

	it("suggests (2)/(3) instead of overwriting, case-insensitively", () => {
		const taken = ["2026-11-29 Notes.md", "2026-11-29 notes (2).md"];
		assert.deepEqual(uniqueNoteFileName("2026-11-29 Notes.md", taken), { fileName: "2026-11-29 Notes (3).md", unique: false });
		assert.deepEqual(uniqueNoteFileName("2026-11-29 Other.md", taken), { fileName: "2026-11-29 Other.md", unique: true });
	});
});

describe("note file format", () => {
	it("round-trips subject/title/date frontmatter and the exact body", () => {
		const body = "# Mitosis\n\nThe spindle separates chromosomes.";
		const text = serializeNoteFile({ subject: "Cell Biology", title: "Mitosis notes", date: "2026-11-29" }, body);
		assert.match(text, /^---\nsubject: "Cell Biology"\ntitle: "Mitosis notes"\ndate: "2026-11-29"\n---\n\n/);
		const parsed = parseNoteFile(text);
		assert.deepEqual(parsed.meta, { subject: "Cell Biology", title: "Mitosis notes", date: "2026-11-29" });
		assert.equal(parsed.body, body);
		assert.deepEqual(parseNoteFile("no frontmatter here"), { meta: {}, body: "no frontmatter here" });
	});
});

describe("localStorage draft seam", () => {
	it("stores plain Markdown per tile and clears it on save", () => {
		const data = new Map<string, string>();
		const store = {
			getItem: (key: string) => data.get(key) ?? null,
			setItem: (key: string, value: string) => { data.set(key, value); },
			removeItem: (key: string) => { data.delete(key); },
		};
		writeNoteDraft(store, "tile-1", "# Draft");
		assert.equal(readNoteDraft(store, "tile-1"), "# Draft");
		assert.equal(readNoteDraft(store, "tile-2"), undefined);
		clearNoteDraft(store, "tile-1");
		assert.equal(readNoteDraft(store, "tile-1"), undefined);
	});
});

describe("note identity in the library", () => {
	const hash = "c".repeat(64);
	const note = (id: string, fileName: string, sha256 = hash): Library => ({
		...emptyLibrary(),
		subjects: [{ id: "s1", name: "Cell Biology", createdAt: "2026-01-01T00:00:00Z", context: "" }],
		materials: [{
			id, sha256, fileName, pageCount: 1, bytes: 10,
			scope: { subjectId: "s1" }, addedAt: "2026-01-01T00:00:00Z", kind: "text",
			meta: { source: "notes", title: fileName.replace(/\.md$/, "") },
		}],
	});

	it("same content under a different name creates a NEW note (never a re-point)", () => {
		const before = note("m1", "2026-11-29 First.md");
		const result = addMaterial(before, { sha256: hash, fileName: "2026-11-29 Second.md", pageCount: 1, bytes: 10, scope: { subjectId: "s1" }, kind: "text" });
		assert.equal(result.created, true);
		assert.notEqual(result.material.id, "m1");
		assert.equal(result.library.materials.length, 2);
		assert.equal(result.library.materials[0]!.fileName, "2026-11-29 First.md", "the unrelated note is untouched");
	});

	it("same name with different content is still a distinct note for the caller to suffix", () => {
		const before = note("m1", "2026-11-29 First.md");
		const result = addMaterial(before, { sha256: "d".repeat(64), fileName: "2026-11-29 First.md", pageCount: 1, bytes: 12, scope: { subjectId: "s1" }, kind: "text" });
		assert.equal(result.created, true);
		assert.equal(result.library.materials.length, 2);
	});
});

describe("StudyService note files", () => {
	it("creates the material and the .md file in one call with subject frontmatter", () => {
		const { study, store, subject } = setup();
		const result = study.createNote({
			subjectId: subject.id, name: "Mitosis notes", subject: "Cell Biology", text: "# Mitosis\n\nBody.",
		});
		assert.match(result.fileName, /^20\d\d-\d\d-\d\d Mitosis notes\.md$/);
		assert.equal(result.duplicate, false);
		assert.equal(result.folder, store.notesDir());
		assert.equal(result.library.materials.length, 1);
		assert.equal(result.material.meta?.source, "notes");
		assert.equal(result.material.meta?.title, "Mitosis notes");
		const file = fs.readFileSync(path.join(store.notesDir(), result.fileName), "utf8");
		assert.match(file, /subject: "Cell Biology"/);
		assert.match(file, /# Mitosis/);
		assert.deepEqual(store.noteNames(), [result.fileName]);
	});

	it("suffixes a duplicate name and never overwrites the first file", () => {
		const { study, store, subject } = setup();
		const first = study.createNote({ subjectId: subject.id, name: "Notes", subject: "Cell Biology", text: "first" });
		const second = study.createNote({ subjectId: subject.id, name: "Notes", subject: "Cell Biology", text: "second" });
		assert.match(second.fileName, / Notes \(2\)\.md$/);
		assert.equal(second.duplicate, true);
		assert.equal(fs.readFileSync(path.join(store.notesDir(), first.fileName), "utf8").includes("first"), true);
		assert.equal(fs.readFileSync(path.join(store.notesDir(), second.fileName), "utf8").includes("second"), true);
		assert.equal(study.library().materials.length, 2);
		assert.equal(store.noteNames().length, 2);
	});

	it("mirrors later text saves into the same .md file", () => {
		const { study, store, subject } = setup();
		const note = study.createNote({ subjectId: subject.id, name: "Notes", subject: "Cell Biology", text: "original" });
		study.saveNoteText(note.material.id, "updated body");
		const file = fs.readFileSync(path.join(store.notesDir(), note.fileName), "utf8");
		assert.match(file, /updated body/);
		assert.doesNotMatch(file, /original/);
		assert.match(file, /subject: "Cell Biology"/, "frontmatter survives the in-place save");
	});

	it("materialises legacy hash-only notes on startup without overwriting hand edits", async () => {
		const { study, store, subject } = setup();
		const legacy = await study.addMaterial({
			bytes: new TextEncoder().encode("legacy body"),
			fileName: "2026-01-01 Old notes.md",
			scope: { subjectId: subject.id },
		});
		study.setMaterialMeta(legacy.material.id, { source: "notes", kind: "other", title: "Old notes" });
		const created = store.ensureNoteFiles(study.library());
		assert.deepEqual(created, ["2026-01-01 Old notes.md"]);
		const file = path.join(store.notesDir(), "2026-01-01 Old notes.md");
		assert.match(fs.readFileSync(file, "utf8"), /subject: "Cell Biology"/);
		assert.match(fs.readFileSync(file, "utf8"), /legacy body/);
		fs.writeFileSync(file, "hand edited");
		assert.deepEqual(store.ensureNoteFiles(study.library()), [], "migration is idempotent");
		assert.equal(fs.readFileSync(file, "utf8"), "hand edited");
	});
});
