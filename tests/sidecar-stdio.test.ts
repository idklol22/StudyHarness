/** T171: the stdio host is the transport, not a second backend. All tests
 *  inject a fake dispatch so no handlers, network or sidecar binary run. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DESKTOP_HEADER } from "../electron/backend/dispatch.ts";
import {
	buildRequest,
	handleLine,
	ORIGIN,
	parseRequest,
	serve,
	type Dispatch,
	type WireFrame,
} from "../electron/backend/stdio-host.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SECRET = "s".repeat(64);
const env = { LH_DESKTOP_API_SECRET: SECRET };

function capture() {
	const frames: WireFrame[] = [];
	return { frames, emit: (frame: WireFrame) => { frames.push(frame); } };
}

function line(id: number, path = "/api/probe", extra: Record<string, unknown> = {}) {
	return JSON.stringify({ id, method: "GET", path, headers: {}, body: null, ...extra });
}

function chunk(frame: WireFrame | undefined): string {
	assert.ok(frame && "chunk" in frame, "expected a chunk frame");
	return decoder.decode(Buffer.from(frame.chunk, "base64"));
}

describe("native stdio host", () => {
	it("frames one normal response per request and rebuilds the web Request", async () => {
		let seen: Request | undefined;
		const dispatch: Dispatch = async (request) => {
			seen = request;
			return Response.json({ ok: true }, { status: 201, headers: { "x-probe": "yes" } });
		};
		const output = capture();
		await handleLine(line(7, "", { method: "POST", path: "/api/probe/abc", headers: { "x-test": "1" }, body: { a: 1 } }), output.emit, { dispatch, env });

		assert.equal(seen!.url, `${ORIGIN}/api/probe/abc`);
		assert.equal(seen!.method, "POST");
		assert.equal(seen!.headers.get("x-test"), "1");
		assert.equal(seen!.headers.get(DESKTOP_HEADER), SECRET);
		assert.equal(seen!.headers.get("content-type"), "application/json");
		assert.equal(await seen!.text(), '{"a":1}');

		assert.equal(output.frames.length, 1);
		const frame = output.frames[0]!;
		assert.ok("status" in frame);
		assert.equal(frame.id, 7);
		assert.equal(frame.status, 201);
		assert.equal(frame.headers["x-probe"], "yes");
		assert.equal(frame.body, '{"ok":true}');
	});

	it("writes SSE chunks as they arrive, then a single end frame", async () => {
		let controller!: ReadableStreamDefaultController<Uint8Array>;
		const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
		const dispatch: Dispatch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
		const output = capture();
		const pending = handleLine(line(2, "/api/events"), output.emit, { dispatch, env });

		await new Promise((resolve) => setImmediate(resolve));
		controller.enqueue(encoder.encode("first"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(chunk(output.frames[0]), "first");
		assert.equal(output.frames.length, 1, "the first chunk lands before the next one arrives");

		controller.enqueue(encoder.encode("second"));
		controller.close();
		await pending;
		assert.equal(chunk(output.frames[1]), "second");
		assert.deepEqual(output.frames[2], { id: 2, end: true });
		assert.equal(output.frames.length, 3);
	});

	it("handles concurrent ids independently", async () => {
		const dispatch: Dispatch = async (request) => {
			const slow = new URL(request.url).pathname === "/api/slow";
			if (slow) await new Promise((resolve) => setTimeout(resolve, 25));
			return Response.json({ path: new URL(request.url).pathname });
		};
		const output = capture();
		await serve([line(1, "/api/slow"), line(2, "/api/fast")], output.emit, { dispatch, env });

		assert.deepEqual(output.frames.map((frame) => frame.id), [2, 1]);
		assert.deepEqual(output.frames.map((frame) => "body" in frame ? JSON.parse(frame.body).path : null), ["/api/fast", "/api/slow"]);
	});

	it("turns malformed lines into error responses without calling dispatch", async () => {
		let calls = 0;
		const dispatch: Dispatch = async () => { calls++; return Response.json({}); };
		const bad = capture();
		await handleLine("{not json", bad.emit, { dispatch, env });
		assert.equal(bad.frames.length, 1);
		const frame = bad.frames[0]!;
		assert.ok("status" in frame);
		assert.equal(frame.id, 0);
		assert.equal(frame.status, 400);
		assert.match(JSON.parse(frame.body).error, /Invalid JSON/);

		const missing = capture();
		await handleLine(JSON.stringify({ id: 3, method: "GET" }), missing.emit, { dispatch, env });
		const other = missing.frames[0]!;
		assert.ok("status" in other);
		assert.equal(other.id, 3);
		assert.equal(other.status, 400);
		assert.equal(calls, 0);

		assert.throws(() => parseRequest(JSON.stringify({ id: 4, method: "GET", path: "relative" })), /path must start with/);
	});

	it("builds GET requests without a body even when one is supplied", () => {
		const request = buildRequest(parseRequest(line(9, "/api/x", { body: { ignored: true } })), env);
		assert.equal(request.method, "GET");
		assert.equal(request.body, null);
		assert.equal(request.headers.get(DESKTOP_HEADER), SECRET);
	});
});
