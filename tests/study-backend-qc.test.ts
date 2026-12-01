/** QC-r1 backend regressions: note/media safety, rewrites, worker output
 *  validation, failed notebook generation and inbox append atomicity. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import type { StudyPdf } from "../src/server/study.ts";
const { createStudyService } = await import("../src/server/study.ts");
const { createStudyStore, sha256Of } = await import("../src/store/study.ts");
const { emptyMemory } = await import("../src/core/study/material-memory.ts");
const { withinBatch } = await import("../src/server/study-reading.ts");

const roots: string[] = [];
function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "qc-study-"));
	roots.push(root);
	const pdf: StudyPdf = {
		async pageCount() { return 3; },
		async texts(_p, pages) { return pages.map((page) => ({ page, text: `text ${page}` })); },
		async render(_p, { pages }) { return pages.map((page) => ({ page, image: "eA==", mimeType: "image/jpeg" as const, width: 10, height: 10, text: "" })); },
	};
	const store = createStudyStore(root);
	return { svc: createStudyService(store, pdf), store, root };
}
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });
const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("QC-r1 study backend", () => {
	it("the legacy note endpoint refuses to rewrite a PDF into a note", async () => {
		const { svc, store } = setup();
		const sub = svc.createSubject("S");
		const { material } = await svc.addMaterial({ bytes: new Uint8Array(Buffer.from("%PDF-1.4 book")), fileName: "book.pdf", scope: { subjectId: sub.id } });
		assert.throws(() => svc.saveNoteText(material.id, "hello"), /Only notes/);
		assert.equal(svc.library().materials.find((m) => m.id === material.id)!.kind, undefined, "the PDF was not converted to text");
		assert.equal(store.hasMaterial(sha256Of(new Uint8Array(Buffer.from("hello")))), false, "no stray text blob was stored");
	});

	it("reclaims the old blob after a note is rewritten", async () => {
		const { svc, store } = setup();
		const sub = svc.createSubject("S");
		const made = svc.createNote({ subjectId: sub.id, name: "Lecture", subject: "S", text: "first version" });
		const oldHash = made.material.sha256;
		svc.saveNoteText(made.material.id, "second version");
		assert.equal(store.hasMaterial(oldHash), false, "the superseded text copy is gone");
		assert.equal(store.hasMaterial(sha256Of(new Uint8Array(Buffer.from("second version")))), true);
	});

	it("keeps an old hash that another material still references", async () => {
		const { svc, store } = setup();
		const sub = svc.createSubject("S");
		const a = svc.createNote({ subjectId: sub.id, name: "A", subject: "S", text: "shared text" });
		const b = svc.createNote({ subjectId: sub.id, name: "B", subject: "S", text: "shared text" });
		assert.equal(a.material.sha256, b.material.sha256);
		svc.saveNoteText(a.material.id, "new text");
		assert.equal(store.hasMaterial(a.material.sha256), true, "B still points at the old bytes");
	});

	it("drops page numbers the reader was never shown", () => {
		const read = {
			pages: [{ n: 1, text: "real" }, { n: 999, text: "fabricated" }],
			summary: "sum", concepts: [],
			toc: [{ title: "real", page: 2 }, { title: "fake", page: 800 }],
			figures: [{ page: 1, caption: "ok" }, { page: 700, caption: "bad" }],
		};
		const kept = withinBatch(read, [1, 2, 3]);
		assert.deepEqual(kept.pages.map((p) => p.n), [1]);
		assert.deepEqual(kept.toc.map((e) => e.page), [2]);
		assert.deepEqual(kept.figures.map((f) => f.page), [1]);
		assert.deepEqual(read.pages.map((p) => p.n), [1, 999], "the worker output is not mutated");
		assert.equal(emptyMemory().read.length, 0);
	});

	it("releases the digest running guard when the material vanished", () => {
		const job = source("../src/server/study-digest-job.ts");
		assert.match(job, /if \(!first\) \{ running\.delete\(materialId\); return; \}/);
		assert.match(job, /\}\)\(\)\.catch\(\(error\) => \{\s*running\.delete\(materialId\);/);
	});

	it("appends to Class inbox.md without a remove-then-add gap", () => {
		const inbox = source("../src/server/study-inbox.ts");
		assert.doesNotMatch(inbox, /study\.removeMaterial\(existing\.id\)/);
		assert.match(inbox, /await study\.editText\(existing\.id, updated\)/);
	});
});
