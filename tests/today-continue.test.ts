/**
 * T73: the Continue tile offers unfinished reading only. A finished file is
 * never shown as `p. N / N`; selection and tie-breaks are pure functions of the
 * injected library, page memories and memory-file mtimes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Library, Material } from "../src/core/study/model.ts";
import { continueReading, leastReadSubjects } from "../src/core/today/metrics.ts";

const sha = (letter: string): string => letter.repeat(64);
const A = sha("a");
const B = sha("b");
const C = sha("c");
const D = sha("d");

const subject = (id: string, name: string) => ({ id, name, createdAt: "", context: "" });
const material = (id: string, sha256: string, subjectId: string, pageCount: number): Material => ({
	id, sha256, fileName: `${id}.pdf`, pageCount, bytes: 1, scope: { subjectId }, addedAt: "",
});
const library = (subjects: Library["subjects"], materials: Material[]): Library => ({
	version: 1, subjects, topics: [], materials,
});

describe("continue reading — primary pick", () => {
	it("the most recently touched unfinished file wins over an older unfinished one", () => {
		const lib = library([subject("s1", "Physics")], [
			material("m1", A, "s1", 10),
			material("m2", B, "s1", 20),
		]);
		const memories = { [A]: { read: [6] }, [B]: { read: [7] } };
		assert.deepEqual(continueReading(lib, memories, { [A]: 100, [B]: 200 }), {
			fileId: "m2", name: "m2.pdf", page: 7, pages: 20, subjectId: "s1",
		});
		assert.deepEqual(continueReading(lib, memories, { [A]: 200, [B]: 100 }), {
			fileId: "m1", name: "m1.pdf", page: 6, pages: 10, subjectId: "s1",
		});
	});

	it("never shows p. 30 / 30: a too-high read page finishes the file, and an unfinished page stays below pages", () => {
		const lib = library([subject("s1", "Physics")], [
			material("m1", A, "s1", 10), // read page 30 finishes this 10-page file
			material("m2", B, "s1", 10), // read page 9 is still unfinished
		]);
		const memories = { [A]: { read: [1, 2, 30] }, [B]: { read: [9] } };
		const result = continueReading(lib, memories, { [A]: 999, [B]: 100 });
		assert.deepEqual(result, { fileId: "m2", name: "m2.pdf", page: 9, pages: 10, subjectId: "s1" });
		assert.ok(result && result.page < result.pages);
	});

	it("is null when every read file is finished", () => {
		const lib = library([subject("s1", "Physics")], [
			material("m1", A, "s1", 10),
			material("m2", B, "s1", 20),
		]);
		const mtimes = { [A]: 100, [B]: 200 };
		assert.equal(continueReading(lib, { [A]: { read: [10] }, [B]: { read: [20] } }, mtimes), null);
		assert.equal(continueReading(lib, { [A]: { read: [1, 2, 30] }, [B]: { read: [20] } }, mtimes), null);
	});
});

describe("continue reading — fallback", () => {
	it("picks a never-read file in the lowest-share subject, not a recently touched file in another subject", () => {
		const lib = library([subject("s1", "Math"), subject("s2", "Physics")], [
			material("m1", A, "s1", 10), // never read: lowest share (0/10)
			material("m2", B, "s2", 10), // read to the end: finished, recent mtime
			material("m3", C, "s2", 10), // unfinished and recently touched, but s2 loses on share
		]);
		const result = continueReading(lib, { [B]: { read: [10] } }, { [B]: 999, [C]: 500 });
		assert.deepEqual(result, { fileId: "m1", name: "m1.pdf", page: 1, pages: 10, subjectId: "s1" });
		assert.ok(result && result.page < result.pages);
	});

	it("skips a lowest-share subject whose files are all finished and tries the next subject", () => {
		const lib = library([subject("s1", "Math"), subject("s2", "Physics")], [
			material("m1", A, "s1", 100), // 1/100 share but finished
			material("m2", B, "s2", 10),  // finished
			material("m3", C, "s2", 10),  // never read: unfinished
		]);
		const result = continueReading(lib, { [A]: { read: [100] }, [B]: { read: [10] } }, { [A]: 999 });
		assert.deepEqual(result, { fileId: "m3", name: "m3.pdf", page: 1, pages: 10, subjectId: "s2" });
	});

	it("picks the oldest-touched unfinished file inside the subject; a missing mtime counts as 0", () => {
		const lib = library([subject("s1", "Math")], [
			material("m1", A, "s1", 10),
			material("m2", B, "s1", 20),
		]);
		assert.deepEqual(continueReading(lib, {}, { [A]: 500, [B]: 100 }), {
			fileId: "m2", name: "m2.pdf", page: 1, pages: 20, subjectId: "s1",
		});
		assert.deepEqual(continueReading(lib, {}, { [A]: 500 }), {
			fileId: "m2", name: "m2.pdf", page: 1, pages: 20, subjectId: "s1",
		});
	});

	it("breaks equal mtimes by the smallest material id, in both the primary pick and the fallback", () => {
		// m2 is listed first to show library order does not decide the tie.
		const lib = library([subject("s1", "Math")], [
			material("m2", B, "s1", 20),
			material("m1", A, "s1", 10),
		]);
		const mtimes = { [A]: 100, [B]: 100 };
		const memories = { [A]: { read: [3] }, [B]: { read: [4] } };
		assert.deepEqual(continueReading(lib, memories, mtimes), {
			fileId: "m1", name: "m1.pdf", page: 3, pages: 10, subjectId: "s1",
		});
		assert.deepEqual(continueReading(lib, {}, mtimes), {
			fileId: "m1", name: "m1.pdf", page: 1, pages: 10, subjectId: "s1",
		});
	});

	it("returns null for an empty library, even with no memory entries", () => {
		assert.equal(continueReading(library([], []), {}, {}), null);
	});
});

describe("continue reading — one-page files", () => {
	it("never offers a one-page file: page 1 / 1 is the finished state", () => {
		const solo = library([subject("s1", "Physics")], [material("m1", A, "s1", 1)]);
		assert.equal(continueReading(solo, {}, { [A]: 999 }), null, "an unread 1-page file has no page below pages");
		assert.equal(continueReading(solo, { [A]: { read: [1] } }, { [A]: 999 }), null, "a read 1-page file is finished");
	});

	it("skips a one-page file in the primary pick, however recently it was touched", () => {
		const lib = library([subject("s1", "Physics")], [
			material("m1", A, "s1", 1),
			material("m2", B, "s1", 10),
		]);
		assert.deepEqual(continueReading(lib, { [A]: { read: [1] }, [B]: { read: [5] } }, { [A]: 999, [B]: 100 }), {
			fileId: "m2", name: "m2.pdf", page: 5, pages: 10, subjectId: "s1",
		});
	});

	it("skips a lowest-share subject whose only file is one page and tries the next subject", () => {
		const lib = library([subject("s1", "Math"), subject("s2", "Physics")], [
			material("m1", A, "s1", 1), // share 0/1, but no unfinished page to offer
			material("m2", B, "s2", 10),
		]);
		assert.deepEqual(continueReading(lib, {}, {}), {
			fileId: "m2", name: "m2.pdf", page: 1, pages: 10, subjectId: "s2",
		});
	});
});

describe("leastReadSubjects", () => {
	it("dedupes shared copies by subject then id and sorts by read share then subject name", () => {
		const lib = library([subject("s1", "Zoology"), subject("s2", "Algebra")], [
			material("m1", A, "s1", 100),
			material("m4", A, "s2", 100), // shared copy, kept under s1 (first subject id)
			material("m2", B, "s2", 10),
			material("m3", C, "s2", 20),
		]);
		const memories = {
			[A]: { read: [] },
			[B]: { read: [1, 2, 3, 4, 5] },
			[C]: { read: [] },
			[D]: { read: [1, 2] }, // no material uses this hash: not counted
		};
		assert.deepEqual(leastReadSubjects(lib, memories), [
			{ subjectId: "s1", subject: "Zoology", read: 0, total: 100 },
			{ subjectId: "s2", subject: "Algebra", read: 5, total: 30 },
		]);
		assert.deepEqual(leastReadSubjects(lib, {}), [
			{ subjectId: "s2", subject: "Algebra", read: 0, total: 30 },
			{ subjectId: "s1", subject: "Zoology", read: 0, total: 100 },
		]);
		assert.deepEqual(leastReadSubjects(library([], []), {}), []);
	});
});
