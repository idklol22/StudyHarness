import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, it } from "node:test";
import { createStudyService, type StudyPdf } from "../src/server/study.ts";
import { createStudyStore, sha256Of } from "../src/store/study.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });
function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-rm-"));
	roots.push(root);
	const pdf: StudyPdf = { async pageCount() { return 5; }, async texts(_p, pages) { return pages.map((page) => ({ page, text: "t" })); }, async render() { return []; } };
	const store = createStudyStore(root);
	return { svc: createStudyService(store, pdf), store };
}
const bytes = (t: string) => Buffer.from(`%PDF-1.4\n${t}`);

it("remove drops sole-source ideas and topics, keeps shared ones and shared bytes", async () => {
	const { svc, store } = setup();
	const sub = svc.createSubject("Quantum");
	const only = svc.createTopic(sub.id, "Only A");
	const both = svc.createTopic(sub.id, "Shared");
	const a = (await svc.addMaterial({ bytes: bytes("A"), fileName: "a.pdf", scope: { subjectId: sub.id } })).material;
	const b = (await svc.addMaterial({ bytes: bytes("B"), fileName: "b.pdf", scope: { subjectId: sub.id } })).material;
	svc.addIdeas({ subjectId: sub.id, topicId: only.id }, [{ name: "i1", summary: "", file: { materialId: a.id } }]);
	svc.addIdeas({ subjectId: sub.id, topicId: both.id }, [{ name: "i2", summary: "", file: { materialId: a.id } }, { name: "i2", summary: "", file: { materialId: b.id } }]);
	svc.removeMaterial(a.id);
	const lib = svc.library();
	assert.equal(lib.topics.some((t) => t.id === only.id), false);
	const kept = lib.topics.find((t) => t.id === both.id)!;
	assert.deepEqual(kept.ideas?.map((i) => i.files.map((f) => f.materialId)), [[b.id]]);
	assert.equal(lib.materials.length, 1);
	assert.equal(store.hasMaterial(sha256Of(bytes("A"))), false);
});

it("a stored file shared by another material survives removal", async () => {
	const { svc, store } = setup();
	const s1 = svc.createSubject("One"), s2 = svc.createSubject("Two");
	const m1 = (await svc.addMaterial({ bytes: bytes("S"), fileName: "s.pdf", scope: { subjectId: s1.id } })).material;
	await svc.addMaterial({ bytes: bytes("S"), fileName: "s.pdf", scope: { subjectId: s2.id } });
	svc.removeMaterial(m1.id);
	assert.equal(store.hasMaterial(sha256Of(bytes("S"))), true);
});
