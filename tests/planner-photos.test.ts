/**
 * Planner note photos: real files under a temp study root, stable API links in
 * the stored note, subject-scoped serving, reader segments and model hygiene.
 * Nothing here reads or writes the live `data/` folder.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { servePlannerPhoto } from "../app/api/study/subjects/[subjectId]/photos/[sha256]/route.ts";
import { splitNoteMedia } from "../src/core/study/note-media.ts";
import { absorbText } from "../src/server/planner-absorb.ts";
import {
	createPlannerPhotos,
	plannerPhotoFolder,
	safePlannerPhotoName,
	savePlannerNotePhotos,
} from "../src/server/planner-photos.ts";
import { upsertPlannerNote, type PlannerNote, type PlannerNoteMap } from "../src/server/planner-notes.ts";
import { createStudyService, type StudyPdf } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const pdf: StudyPdf = { async pageCount() { return 1; }, async texts() { return []; }, async render() { return []; } };
const RECEIVED = new Date(2026, 10, 27, 9, 8, 7); // local time, injected
const STAMP = "2026-11-27 09-08-07";

const bytesOf = (text: string) => Buffer.from(text, "utf8");
const urlOf = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;
const shaOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function setup(names: string[] = ["Statistics"]) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "planner-photos-"));
	roots.push(root);
	const study = createStudyService(createStudyStore(root), pdf);
	const subjects = names.map((name) => study.createSubject(name));
	let data: Record<string, string> = {};
	const map: PlannerNoteMap = { read: () => ({ ...data }), write: (next) => { data = { ...next }; } };
	const photos = createPlannerPhotos({ root, now: () => RECEIVED });
	return { root, study, subjects, map, photos, data: () => data };
}

const input = (f: ReturnType<typeof setup>, markdown: string, title = "Lab notes", index = 0): Parameters<typeof savePlannerNotePhotos>[0] => ({
	markdown,
	subjectId: f.subjects[index]!.id,
	subjectName: f.subjects[index]!.name,
	title,
	subjects: f.study.library().subjects,
});

const note = (f: ReturnType<typeof setup>, markdown: string, over: Partial<PlannerNote> = {}): PlannerNote => ({
	externalId: "task-1",
	subjectId: f.subjects[0]!.id,
	title: "Lab notes",
	date: "2026-11-20",
	markdown,
	finished: true,
	...over,
});

const deps = (f: ReturnType<typeof setup>) => ({ study: f.study, map: f.map, root: f.root, now: () => RECEIVED });
const photoFiles = (f: ReturnType<typeof setup>) => {
	const base = path.join(f.root, "subjects");
	if (!fs.existsSync(base)) return [];
	return fs.readdirSync(base, { recursive: true }).filter((name) => typeof name === "string" && /\.(png|jpg|webp|gif)$/.test(name)) as string[];
};

describe("photo file naming", () => {
	it("uses the alt's photo timestamp, otherwise the receive time, and keeps the alt", () => {
		const f = setup();
		const one = bytesOf("taken in Planner");
		const two = bytesOf("no timestamp in alt");
		const out = f.photos.save(input(f, `![photo 2026-11-20 14.30.15 IMG_0001.jpg](${urlOf(one)})\n\n![plain](${urlOf(two)})`));
		assert.deepEqual(out.photos.map((p) => p.relativePath), [
			"subjects/Statistics/photos/2026-11-20 14-30-15 Lab notes.png",
			`subjects/Statistics/photos/${STAMP} Lab notes.png`,
		]);
		assert.equal(out.photos[0]!.alt, "photo 2026-11-20 14.30.15 IMG_0001.jpg");
		assert.equal(out.markdown, `![photo 2026-11-20 14.30.15 IMG_0001.jpg](/api/study/subjects/${f.subjects[0]!.id}/photos/${shaOf(one)})\n\n![plain](/api/study/subjects/${f.subjects[0]!.id}/photos/${shaOf(two)})`);
		assert.equal(photoFiles(f).length, 2);
	});

	it("makes subject and task names Windows/macOS safe and separates colliding subject names by id", () => {
		const f = setup(["A/B", "A\\B"]);
		const [first, second] = f.subjects;
		assert.equal(plannerPhotoFolder("A/B", first!.id, f.study.library().subjects), `AB-${first!.id}`);
		assert.equal(plannerPhotoFolder("A\\B", second!.id, f.study.library().subjects), `AB-${second!.id}`);
		assert.equal(safePlannerPhotoName("CON", "sub_9"), "sub_9");
		assert.equal(safePlannerPhotoName("  ..bad: name? * ", "sub_9"), "bad name");
		const out = f.photos.save(input(f, `![x](${urlOf(bytesOf("unsafe"))})`, 'CON: bad / title?'));
		assert.equal(out.photos[0]!.relativePath, `subjects/AB-${first!.id}/photos/${STAMP} CON bad title.png`);
	});

	it("appends (2), (3), ... when different photos want the same name", () => {
		const f = setup();
		const first = f.photos.save(input(f, `![a](${urlOf(bytesOf("a"))})`));
		const second = f.photos.save(input(f, `![b](${urlOf(bytesOf("b"))})`));
		const third = f.photos.save(input(f, `![c](${urlOf(bytesOf("c"))})`));
		assert.equal(first.photos[0]!.relativePath, `subjects/Statistics/photos/${STAMP} Lab notes.png`);
		assert.equal(second.photos[0]!.relativePath, `subjects/Statistics/photos/${STAMP} Lab notes (2).png`);
		assert.equal(third.photos[0]!.relativePath, `subjects/Statistics/photos/${STAMP} Lab notes (3).png`);
		assert.equal(photoFiles(f).length, 3);
	});
});

describe("dedupe and index", () => {
	it("keeps the first file across re-hand-off, subject rename and task rename, and restores a missing file", async () => {
		const f = setup();
		const shot = bytesOf("the same photo");
		const markdown = `Notes ![photo 2026-11-20 12.00.00.jpg](${urlOf(shot)})`;
		const first = await upsertPlannerNote(note(f, markdown), deps(f));
		const again = await upsertPlannerNote(note(f, markdown), deps(f));
		assert.equal(again.materialId, first.materialId, "an identical re-hand-off is still one material");
		const rel = f.photos.readIndex()[f.subjects[0]!.id]![shaOf(shot)]!;
		assert.equal(rel, "subjects/Statistics/photos/2026-11-20 12-00-00 Lab notes.png");

		f.study.renameSubject(f.subjects[0]!.id, "Renamed subject");
		await upsertPlannerNote(note(f, markdown, { title: "A different task title" }), deps(f));
		assert.equal(f.photos.readIndex()[f.subjects[0]!.id]![shaOf(shot)], rel);
		assert.equal(photoFiles(f).length, 1, "renaming never writes a second copy");

		fs.unlinkSync(path.join(f.root, rel));
		f.photos.save(input(f, `![photo 2026-11-20 12.00.00.jpg](${urlOf(shot)})`, "Yet another title"));
		assert.ok(fs.existsSync(path.join(f.root, rel)), "the missing indexed file is written again");
		assert.equal(photoFiles(f).length, 1);
	});

	it("deduplicates within one note and never deletes old photos", () => {
		const f = setup();
		const shot = bytesOf("duplicate bytes");
		const out = f.photos.save(input(f, `![a](${urlOf(shot)}) ![b](${urlOf(shot)})`));
		assert.equal(out.photos.length, 2);
		assert.equal(out.photos[0]!.relativePath, out.photos[1]!.relativePath);
		assert.equal(photoFiles(f).length, 1);
	});
});

describe("accepted and rejected data URLs", () => {
	it("files the four supported image types and leaves SVG, bad base64 and oversize data URLs untouched", () => {
		const f = setup();
		const svg = urlOf(bytesOf("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml");
		const bad = "data:image/png;base64,not*base64";
		const huge = urlOf(Buffer.alloc(15 * 1024 * 1024 + 1, 7));
		const jpeg = urlOf(bytesOf("jpeg"), "image/jpeg");
		const webp = urlOf(bytesOf("webp"), "image/webp");
		const gif = urlOf(bytesOf("gif"), "image/gif");
		const markdown = [`![svg](${svg})`, `![bad](${bad})`, `![huge](${huge})`, `![jpeg](${jpeg})`, `![webp](${webp})`, `![gif](${gif})`].join("\n");
		const out = f.photos.save(input(f, markdown));
		assert.equal(out.photos.length, 3);
		assert.ok(out.markdown.includes(`![svg](${svg})`), "SVG is byte-for-byte unchanged");
		assert.ok(out.markdown.includes(`![bad](${bad})`));
		assert.ok(out.markdown.includes(`![huge](${huge})`));
		assert.deepEqual(out.photos.map((p) => p.relativePath.split(".").pop()), ["jpg", "webp", "gif"]);
		assert.equal(photoFiles(f).length, 3);
	});
});

describe("upsertPlannerNote with photos", () => {
	it("stores the API links before hashing, leaves the payload alone and stays idempotent", async () => {
		const f = setup();
		const shot = bytesOf("hand-off photo");
		const markdown = `Start ![photo 2026-11-20 06.07.08.jpg](${urlOf(shot)}) end`;
		const original = note(f, markdown);
		const { materialId } = await upsertPlannerNote(original, deps(f));
		assert.equal(original.markdown, markdown, "the payload sent to absorption is unchanged");
		const material = f.study.material(materialId);
		const stored = fs.readFileSync(path.join(f.root, "materials", `${material.sha256}.txt`), "utf8");
		const link = `/api/study/subjects/${f.subjects[0]!.id}/photos/${shaOf(shot)}`;
		assert.ok(stored.includes(`![photo 2026-11-20 06.07.08.jpg](${link})`));
		assert.ok(!stored.includes("data:image"), "base64 never reaches the note file");

		const again = await upsertPlannerNote(note(f, markdown), deps(f));
		assert.equal(again.materialId, materialId);
		assert.equal(f.study.library().materials.length, 1);
		assert.equal(photoFiles(f).length, 1);
	});
});

describe("photo route", () => {
	it("serves indexed bytes with the filed-files security headers, and 404s every failure", async () => {
		const f = setup();
		const shot = bytesOf("served bytes");
		const out = f.photos.save(input(f, `![x](${urlOf(shot)})`));
		const sha = out.photos[0]!.sha;
		const request = new Request("http://localhost/api/study/subjects/x/photos/y");
		const ok = servePlannerPhoto(request, { subjectId: f.subjects[0]!.id, sha256: sha }, { root: f.root });
		assert.equal(ok.status, 200);
		assert.equal(ok.headers.get("Content-Type"), "image/png");
		assert.equal(ok.headers.get("Content-Security-Policy"), "sandbox");
		assert.equal(ok.headers.get("X-Content-Type-Options"), "nosniff");
		assert.equal(ok.headers.get("Cache-Control"), "private, max-age=3600");
		assert.deepEqual(Buffer.from(new Uint8Array(await ok.arrayBuffer())), shot);

		for (const params of [
			{ subjectId: f.subjects[0]!.id, sha256: "not-a-sha" },
			{ subjectId: f.subjects[0]!.id, sha256: "a".repeat(64) },
			{ subjectId: "sub_other", sha256: sha },
		]) assert.equal(servePlannerPhoto(request, params, { root: f.root }).status, 404);
	});

	it("never resolves a path outside the study root from a hand-edited index", () => {
		const f = setup();
		const shot = bytesOf("escape attempt");
		const out = f.photos.save(input(f, `![x](${urlOf(shot)})`));
		const sha = out.photos[0]!.sha;
		const outside = path.join(path.dirname(f.root), `planner-photos-outside-${path.basename(f.root)}.png`);
		fs.writeFileSync(outside, shot);
		try {
			for (const relative of [`../${path.basename(outside)}`, path.join(f.root, "materials", "x.png")]) {
				f.photos.writeIndex({ [f.subjects[0]!.id]: { [sha]: relative } });
				const res = servePlannerPhoto(new Request("http://localhost/"), { subjectId: f.subjects[0]!.id, sha256: sha }, { root: f.root });
				assert.equal(res.status, 404, `unsafe index path ${relative} must not be served`);
			}
		} finally { fs.rmSync(outside, { force: true }); }
	});
});

describe("reader and absorption", () => {
	it("splits photo links into image segments with their own URL, without a library lookup", () => {
		const f = setup();
		const sha = shaOf(bytesOf("segment"));
		const url = `/api/study/subjects/${f.subjects[0]!.id}/photos/${sha}`;
		const segments = splitNoteMedia(`before ![shot](${url}) after`, () => { throw new Error("no lookup expected"); });
		assert.deepEqual(segments.map((s) => s.kind), ["markdown", "image", "markdown"]);
		assert.deepEqual(segments[1], { kind: "image", sha, alt: "shot", url });
	});

	it("keeps existing filed-media links working", () => {
		const sha = shaOf(bytesOf("old"));
		const segments = splitNoteMedia(`![old](phone://${sha})`, (s) => s === sha ? "old.png" : undefined);
		assert.deepEqual(segments, [{ kind: "image", sha, alt: "old" }]);
	});

	it("removes photo links and data URLs from the text the model reads", () => {
		const f = setup();
		const sha = shaOf(bytesOf("model"));
		const url = `/api/study/subjects/${f.subjects[0]!.id}/photos/${sha}`;
		const text = `> Unfinished notes (task not completed)\n\nStart ![p](${url}) ![d](data:image/png;base64,AAAA) end`;
		assert.equal(absorbText(text), "Start   end");
	});
});
