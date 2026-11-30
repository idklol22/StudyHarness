/** Regression gates for the native sidecar's stdio transport. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRequest, handleLine, parseRequest, stdinLines, type WireFrame } from "../electron/backend/stdio-host.ts";

async function* chunks(values: Buffer[]): AsyncGenerator<Buffer> {
	for (const value of values) yield value;
}

async function readLines(values: Buffer[]): Promise<string[]> {
	const result: string[] = [];
	for await (const line of stdinLines(chunks(values))) result.push(line);
	return result;
}

describe("stdio host framing", () => {
	it("decodes UTF-8 characters split across stdin chunk boundaries", async () => {
		const note = "café 中文 🎉";
		const json = JSON.stringify({ id: 1, method: "GET", path: "/api/today", headers: { "x-note": note }, body: null });
		const bytes = Buffer.from(`${json}\n`, "utf8");
		// Split inside the two bytes of `é`, exactly where a pipe read can land.
		const cut = bytes.indexOf(Buffer.from("é")) + 1;
		assert.ok(cut > 0, "the fixture splits inside a multibyte character");
		const lines = await readLines([bytes.subarray(0, cut), bytes.subarray(cut)]);
		assert.equal(lines.length, 1);
		assert.equal(JSON.parse(lines[0]!).headers["x-note"], note, "the body is not silently mangled to U+FFFD");
	});

	it("keeps the trailing unterminated line", async () => {
		assert.deepEqual(await readLines([Buffer.from('{"id":1,"method":"GET","path":"/api/x"}', "utf8")]), [
			'{"id":1,"method":"GET","path":"/api/x"}',
		]);
	});
});

describe("stdio host request path validation", () => {
	it("refuses protocol-relative and backslash paths in parseRequest", () => {
		for (const path of ["//evil.example/api/x", "/\\evil.example/api/x"]) {
			assert.throws(() => parseRequest(JSON.stringify({ id: 1, method: "GET", path })), /single \//);
		}
		assert.equal(parseRequest(JSON.stringify({ id: 1, method: "GET", path: "/api/today" })).path, "/api/today");
	});

	it("builds requests only at the trusted in-process origin", () => {
		const base = { id: 1, method: "GET", path: "/api/today", headers: {}, body: null };
		assert.equal(buildRequest(base, {}).url, "http://lh.local/api/today");
		assert.throws(() => buildRequest({ ...base, path: "//evil.example/api/x" }, {}), /backend-relative/);
		assert.throws(() => buildRequest({ ...base, path: "https://evil.example/api/x" }, {}), /backend-relative|single \//);
	});

	it("answers a hostile path with a 400 frame instead of dispatching it", async () => {
		const frames: WireFrame[] = [];
		await handleLine(JSON.stringify({ id: 9, method: "GET", path: "//evil.example/api/x" }), (frame) => frames.push(frame));
		assert.equal(frames.length, 1);
		assert.equal((frames[0] as { status?: number }).status, 400);
		assert.equal((frames[0] as { id: number }).id, 9);
	});
});
