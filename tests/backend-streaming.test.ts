import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { bridge } = require("../electron/backend/bridge.cjs") as {
	bridge: (dispatch: (request: Request) => Promise<Response>, message: object, port: unknown, options?: object) => Promise<void>;
};

function fakePort() {
	const sent: Record<string, unknown>[] = [];
	return { sent, postMessage: (value: Record<string, unknown>) => { sent.push(value); } };
}

const streamOf = (chunks: string[]) => new ReadableStream<Uint8Array>({
	start(controller) {
		for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
		controller.close();
	},
});

describe("utility-process MessagePort bridge", () => {
	it("forwards a streaming Response as meta → chunk → chunk → end", async () => {
		const port = fakePort();
		await bridge(
			() => Promise.resolve(new Response(streamOf(["a", "b"]), { status: 201, headers: { "Content-Type": "text/event-stream", "X-Test": "1" } })),
			{ id: 7, method: "GET", url: "app://lh/api/events", headers: [] },
			port,
		);
		assert.deepEqual(port.sent.map((frame) => frame.type), ["meta", "chunk", "chunk", "end"]);
		const meta = port.sent[0]!;
		assert.equal(meta.status, 201);
		assert.deepEqual(meta.headers, [["content-type", "text/event-stream"], ["x-test", "1"]]);
		assert.deepEqual(port.sent.slice(1, 3).map((frame) => new TextDecoder().decode(frame.data as Uint8Array)), ["a", "b"]);
		assert.equal(port.sent[3]!.id, 7);
	});

	it("sends one end frame for an empty body and an error frame for a throw", async () => {
		const empty = fakePort();
		await bridge(() => Promise.resolve(new Response(null, { status: 204 })), { id: 1, method: "GET", url: "app://lh/api/x", headers: [] }, empty);
		assert.deepEqual(empty.sent.map((frame) => frame.type), ["meta", "end"]);

		const failed = fakePort();
		await bridge(() => Promise.reject(new Error("kaboom")), { id: 2, method: "GET", url: "app://lh/api/x", headers: [] }, failed);
		assert.deepEqual(failed.sent, [{ type: "error", id: 2, message: "kaboom" }]);
	});

	it("rebuilds the Request method, headers and body for the dispatcher", async () => {
		const port = fakePort();
		let seen: Request | undefined;
		await bridge(async (request) => {
			seen = request;
			return Response.json({ ok: true });
		}, {
			id: 3,
			method: "POST",
			url: "app://lh/api/settings/general",
			headers: [["x-learnharness-desktop", "secret"], ["content-type", "application/json"]],
			body: new TextEncoder().encode('{"a":1}'),
		}, port);
		assert.equal(seen!.method, "POST");
		assert.equal(seen!.headers.get("x-learnharness-desktop"), "secret");
		assert.equal(await seen!.text(), '{"a":1}');
		assert.deepEqual(port.sent.map((frame) => frame.type), ["meta", "chunk", "end"]);
	});

	it("registers and cancels readers through the active map", async () => {
		const active = new Map<number, { cancel: () => Promise<void> }>();
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode("x")); controller.close(); },
			cancel() { cancelled = true; },
		});
		await bridge(() => Promise.resolve(new Response(body)), { id: 9, method: "GET", url: "app://lh/api/x", headers: [] }, fakePort(), { active });
		assert.equal(active.size, 0, "the reader is removed after the stream ends");
		assert.equal(cancelled, false);
	});
});
