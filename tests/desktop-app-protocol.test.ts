/** End-to-end gate for the real app:// protocol handler with fake Electron:
 *  no header injection, ready gating, and chunk-by-chunk streaming. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, it } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

const require = createRequire(import.meta.url);
const protocol = require("../electron/backend/app-protocol.cjs") as {
	configureElectron: (api: unknown) => void;
	installAppProtocol: (options: Record<string, unknown>) => { stop: () => void; child: unknown } | null;
	setReady: (value: boolean) => void;
	stop: () => void;
};
const { HEADER } = require("../electron/desktop-api.cjs") as { HEADER: string };
const SECRET = "1".repeat(64);

class FakePort extends EventEmitter {
	closed = false;
	started = false;
	start() { this.started = true; }
	close() { this.closed = true; }
}
type Channel = { port1: FakePort; port2: FakePort };

function install() {
	const handlers: Array<(request: Request) => Response | Promise<Response>> = [];
	const channels: Channel[] = [];
	const posted: Array<Record<string, unknown>> = [];
	const child = Object.assign(new EventEmitter(), {
		postMessage(message: Record<string, unknown>) { posted.push(message); },
		kill() {},
	});
	const api = {
		protocol: {
			handle(_scheme: string, handler: (request: Request) => Response | Promise<Response>) { handlers.push(handler); },
			registerSchemesAsPrivileged() {},
		},
		utilityProcess: { fork() { return child; } },
		MessageChannelMain: class {
			port1 = new FakePort();
			port2 = new FakePort();
			constructor() { channels.push({ port1: this.port1, port2: this.port2 }); }
		},
	};
	protocol.configureElectron(api);
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-app-protocol-"));
	const handle = protocol.installAppProtocol({
		staticDir: home, backendDir: home, dataDir: home, authFile: path.join(home, "auth.json"),
		desktopSecret: SECRET, log() {},
	});
	assert.ok(handle);
	const handler = () => handlers[0]!;
	return { handler, child, channels, posted, home, handle };
}

/** Let the queued send() finish reading its body before simulating a reply. */
async function postedId(posted: Array<Record<string, unknown>>): Promise<unknown> {
	for (let i = 0; i < 20 && posted.length === 0; i++) await turn();
	assert.ok(posted.length > 0, "the request reached the utility process");
	return posted[0]!.id;
}

/** Answer the most recent request with meta → two chunks → end. */
function respond(channels: Channel[], id: unknown, chunks = ["a", "b"]) {
	const { port1 } = channels.at(-1)!;
	port1.emit("message", { data: { type: "meta", id, status: 201, statusText: "Created", headers: [["content-type", "text/event-stream"]] } });
	for (const chunk of chunks) port1.emit("message", { data: { type: "chunk", id, data: new TextEncoder().encode(chunk) } });
	port1.emit("message", { data: { type: "end", id } });
}

afterEach(() => { protocol.stop(); protocol.configureElectron(null); });

describe("real app:// API forwarding", () => {
	it("refuses no-header, forged-header and forged-origin requests without posting to the backend", async () => {
		const f = install();
		protocol.setReady(true);
		for (const headers of [
			{},
			{ [HEADER]: "wrong" },
			{ [HEADER]: SECRET + ", " + SECRET },
			{ [HEADER]: SECRET, origin: "https://thirdparty.invalid" },
		]) {
			const response = await f.handler()(new Request("app://lh/api/settings", { headers }));
			assert.equal(response.status, 403, JSON.stringify(headers));
			assert.match(await response.text(), /trusted LearnHarness window/);
		}
		assert.equal(f.posted.length, 0, "nothing reached the utility process");
	});

	it("queues a valid request until the host posts ready, then forwards the untouched header", async () => {
		const f = install();
		const pending = f.handler()(new Request("app://lh/api/settings", {
			headers: { [HEADER]: SECRET, origin: "null" },
		}));
		assert.equal(f.posted.length, 0, "the cold import has not finished");
		protocol.setReady(true);
		respond(f.channels, await postedId(f.posted));
		assert.equal((await pending).status, 201);
		assert.equal(f.posted.length, 1);
		const message = f.posted[0]!;
		assert.deepEqual([...(message.headers as Array<[string, string]>)].sort(), [
			["origin", "null"], [HEADER, SECRET],
		].sort());
		assert.equal(message.url, "app://lh/api/settings");
	});

	it("streams response bodies chunk by chunk to the renderer", async () => {
		const f = install();
		protocol.setReady(true);
		const responsePromise = f.handler()(new Request("app://lh/api/events", { headers: { [HEADER]: SECRET } }));
		respond(f.channels, await postedId(f.posted), ["first", "second", "third"]);
		assert.equal(f.channels[0]!.port1.started, true, "a real MessagePortMain must be start()ed before it forwards chunks");
		const response = await responsePromise;
		assert.equal(response.status, 201);
		assert.equal(response.headers.get("content-type"), "text/event-stream");
		assert.equal(await response.text(), "firstsecondthird");
	});

	for (const queued of [false, true]) {
		it(`settles a body read rejection ${queued ? "while queued for the cold host" : "on a ready host"}`, async () => {
			const f = install();
			if (!queued) protocol.setReady(true);
			const request = new Request("app://lh/api/settings", {
				method: "POST", headers: { [HEADER]: SECRET }, body: "x",
			});
			Object.defineProperty(request, "arrayBuffer", {
				value: async () => { throw new Error("renderer aborted the upload"); },
			});
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const pending = f.handler()(request);
				if (queued) protocol.setReady(true);
				const response = await Promise.race([
					pending,
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error("the fetch hung on a rejected body")), 1000);
					}),
				]);
				assert.equal(response.status, 400);
				assert.equal(f.posted.length, 0, "nothing was posted to the backend");
				await turn();
				assert.equal(f.posted.length, 0, "waking the host does not resurrect the failed request");
			} finally {
				clearTimeout(timer);
			}
		});
	}
});
