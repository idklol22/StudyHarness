/** QC-r1: a failed "Create notes" must not publish an empty default notebook
 *  over the learner's real notes. Uses a throwaway LH_DATA_DIR, never real data. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "qc-notes-failure-"));
process.env.LH_DATA_DIR = root;

const { study } = await import("../src/server/study-runtime.ts");
const { studyStore } = await import("../src/store/study.ts");
const { createNotebook, generateNotes, notebooksOf, readNotebook } = await import("../src/server/study-notes.ts");

const real = { type: "heading" as const, text: "The real notes" };

describe("QC-r1 failed notebook generation", () => {
	before(async () => {
		const subject = study.createSubject("Physics");
		const book = createNotebook({ subjectId: subject.id }, "Real notes");
		studyStore.writeDoc("notes", book.id, { ...readNotebook({ subjectId: subject.id, notebookId: book.id }), pages: [{ id: "real", elements: [real], learner: {} }], log: [] });
		await study.addMaterial({ bytes: new Uint8Array(Buffer.from("# Chapter\n\nsome text")), fileName: "chapter.md", scope: { subjectId: subject.id } });
	});

	after(() => { fs.rmSync(root, { recursive: true, force: true }); });

	it("leaves the original default after a keyless generation attempt", async () => {
		const subject = study.library().subjects[0]!;
		const scope = { subjectId: subject.id };
		const before = notebooksOf(scope).map((e) => e.id);
		await assert.rejects(
			generateNotes(scope, "", { engineFor: () => undefined }, { pages: 8 }),
		);
		const afterIds = notebooksOf(scope).map((e) => e.id);
		assert.deepEqual(afterIds, before, "no empty notebook was published");
		const defaultBook = readNotebook(scope);
		assert.match(JSON.stringify(defaultBook), /The real notes/, "the old default still holds the real notes");
	});
});
