/**
 * T133: Range parsing and the subject-scoped served-file route. The route is
 * called with an injected library and files dir, so no test touches the real
 * data dir; another subject's sha is always a 404.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseByteRange } from "../src/core/phone/file-range.ts";
import { type Library, type Material } from "../src/core/study/model.ts";
import { servedPhoneFile } from "../app/api/study/subjects/[subjectId]/files/[sha256]/route.ts";

const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phone-file-range-"));
const FILES = path.join(ROOT, "files");
fs.mkdirSync(FILES, { recursive: true });
const BYTES = Buffer.from("0123456789abcdef0123456789abcdef", "utf8"); // 32 bytes
fs.writeFileSync(path.join(FILES, SHA), BYTES);
fs.writeFileSync(path.join(FILES, OTHER_SHA), BYTES);

after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const material = (sha: string, subjectId: string, mime: string): Material => ({
	id: `mat_${sha.slice(0, 4)}`, sha256: sha, fileName: mime.startsWith("audio/") ? "voice.m4a" : "photo.png",
	pageCount: 1, bytes: BYTES.length, scope: { subjectId }, addedAt: "2026-11-27T09:30:00Z",
	phone: { mime, messageId: "msg_1", sentAt: "2026-11-27T09:30:00Z" },
});
const lib: Library = {
	version: 1,
	subjects: [{ id: "sub_1", name: "One", createdAt: "", context: "" }],
	topics: [],
	materials: [material(SHA, "sub_1", "image/png"), material(OTHER_SHA, "sub_2", "audio/mp4")],
};
const deps = { library: lib, filesDir: FILES };
const request = (range: string | null) => new Request("http://test/api/study/subjects/sub_1/files/" + SHA, {
	headers: range === null ? {} : { Range: range },
});

describe("parseByteRange", () => {
	it("reads simple, open-ended and suffix ranges", () => {
		assert.deepEqual(parseByteRange("bytes=0-99", 200), { start: 0, end: 99 });
		assert.deepEqual(parseByteRange("bytes=100-", 200), { start: 100, end: 199 });
		assert.deepEqual(parseByteRange("bytes=-50", 200), { start: 150, end: 199 });
		assert.deepEqual(parseByteRange(null, 200), null);
		assert.deepEqual(parseByteRange("", 200), null);
	});

	it("clamps an overlong end, and rejects malformed or unsatisfiable ranges", () => {
		assert.deepEqual(parseByteRange("bytes=10-999", 32), { start: 10, end: 31 });
		assert.deepEqual(parseByteRange("bytes=abc", 32), "invalid");
		assert.deepEqual(parseByteRange("bytes=-1-2", 32), "invalid");
		assert.deepEqual(parseByteRange("bytes=-0", 32), "invalid");
		assert.deepEqual(parseByteRange("bytes=32-", 32), "invalid");
		assert.deepEqual(parseByteRange("bytes=20-10", 32), "invalid");
		assert.deepEqual(parseByteRange("bytes=0-0,2-3", 32), "invalid");
		// No bytes to serve, whatever the header says.
		assert.deepEqual(parseByteRange("bytes=0-99", 0), "invalid");
		assert.deepEqual(parseByteRange(null, 0), null);
	});
});

describe("servedPhoneFile route", () => {
	it("serves the whole file with the phone mime and safety headers", () => {
		const response = servedPhoneFile(request(null), { subjectId: "sub_1", sha256: SHA }, deps);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Content-Type"), "image/png");
		assert.equal(response.headers.get("Accept-Ranges"), "bytes");
		assert.equal(response.headers.get("Cache-Control"), "private, max-age=3600");
		assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
		assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
		assert.equal(response.headers.get("Content-Length"), String(BYTES.length));
	});

	it("answers a range with 206, exact Content-Length and Content-Range", async () => {
		const response = servedPhoneFile(request("bytes=4-9"), { subjectId: "sub_1", sha256: SHA }, deps);
		assert.equal(response.status, 206);
		assert.equal(response.headers.get("Content-Range"), `bytes 4-9/${BYTES.length}`);
		assert.equal(response.headers.get("Content-Length"), "6");
		assert.equal(Buffer.from(await response.arrayBuffer()).toString(), BYTES.subarray(4, 10).toString());

		const suffix = servedPhoneFile(request("bytes=-5"), { subjectId: "sub_1", sha256: SHA }, deps);
		assert.equal(suffix.status, 206);
		assert.equal(suffix.headers.get("Content-Range"), `bytes 27-31/${BYTES.length}`);
		assert.equal(suffix.headers.get("Content-Length"), "5");
	});

	it("returns 416 with the whole size for an unsatisfiable range", () => {
		const response = servedPhoneFile(request("bytes=abc"), { subjectId: "sub_1", sha256: SHA }, deps);
		assert.equal(response.status, 416);
		assert.equal(response.headers.get("Content-Range"), `bytes */${BYTES.length}`);
		assert.equal(response.headers.get("Accept-Ranges"), "bytes");
	});

	it("404s for another subject, a non-phone sha and a bad sha", () => {
		for (const params of [
			{ subjectId: "sub_2", sha256: SHA }, // known sha, wrong subject
			{ subjectId: "sub_1", sha256: OTHER_SHA }, // known sha, other subject's material
			{ subjectId: "sub_1", sha256: "../" + SHA }, // path input never reaches the fs
			{ subjectId: "sub_1", sha256: "not-hex" },
		]) {
			const response = servedPhoneFile(request(null), params, deps);
			assert.equal(response.status, 404, JSON.stringify(params));
		}
	});
});
