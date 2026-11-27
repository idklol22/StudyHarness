/**
 * T98: phone message rules and service. Pure helpers run directly; the IO
 * service runs against a fake hub and temp paths, so no test touches the real
 * data dir or the network. Route handlers are checked in their unconfigured
 * (offline) shape and for attachment 404s.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import {
	ackMessage,
	emptyPhoneState,
	mergeMessageChange,
	messageFromUpload,
	parsePhoneState,
	phoneMessageViews,
	referencedShas,
	statusOf,
	validateMessageRow,
	type MessageRow,
	type PhoneState,
} from "../src/core/phone/messages.ts";
import type { HubFile, HubOp, HubPullResult } from "../src/server/cloud-agent/types.ts";
import type { CloudAgentConfig } from "../src/server/cloud-agent/config.ts";
import type { PhoneDeps, PhoneHub } from "../src/server/phone/messages.ts";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phone-messages-"));
const DATA = path.join(ROOT, "data");
fs.mkdirSync(DATA, { recursive: true });
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
delete process.env.HUB_URL;
delete process.env.HUB_TOKEN;

// Imported only now: a static import would load config.ts before the overrides
// above, pointing the routes at the real data dir and the real hub settings.
const { sha256Of } = await import("../src/store/study.ts");

const MESSAGES = path.join(DATA, "planner", "messages.json");
const FILES = path.join(DATA, "planner", "message-files");
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const T0 = "2026-11-27T09:00:00.000Z";
const T1 = "2026-11-27T10:00:00.000Z";
const CONFIG: CloudAgentConfig = { hubUrl: "https://hub.test", hubToken: "secret-token", device: "test", timeoutMs: 1000 };

const service = await import("../src/server/phone/messages.ts");
const { GET: messagesRoute } = await import("../app/api/phone/messages/route.ts");
const { POST: messageRoute } = await import("../app/api/phone/message/route.ts");
const { GET: fileRoute } = await import("../app/api/phone/file/[sha256]/route.ts");

after(() => {
	delete process.env.LH_DATA_DIR;
	delete process.env.LH_AUTH_FILE;
	fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
	service.resetPhonePullGate();
	fs.rmSync(path.join(DATA, "planner"), { recursive: true, force: true });
	fs.mkdirSync(FILES, { recursive: true });
});

const attachment = (sha = SHA_A) => ({ sha256: sha, name: "pic.png", mime: "image/png", bytes: 3 });

const planner = (over: Partial<MessageRow> = {}): MessageRow => ({
	id: "msg_planner", subjectId: "sub_1", topicId: null, sender: "planner", text: "Ping",
	attachments: [attachment()], createdAt: T0, updatedAt: T0, deliveredAt: null, deletedAt: null, ...over,
});

const harness = (over: Partial<MessageRow> = {}): MessageRow => ({
	id: "msg_harness", subjectId: null, topicId: null, sender: "harness", text: "Pong",
	attachments: [], createdAt: T0, updatedAt: T0, deliveredAt: null, deletedAt: null, ...over,
});

function writeState(state: PhoneState): void {
	fs.mkdirSync(path.dirname(MESSAGES), { recursive: true });
	fs.writeFileSync(MESSAGES, JSON.stringify(state));
}

function readState(): PhoneState {
	return parsePhoneState(fs.readFileSync(MESSAGES, "utf8"));
}

class FakeHub implements PhoneHub {
	readonly pulls: number[] = [];
	readonly files = new Map<string, HubFile>();
	readonly puts: Array<{ sha: string; bytes: Uint8Array; mime: string }> = [];
	readonly ops: HubOp[] = [];
	pages: HubPullResult[] = [];
	failGet: string | null = null;
	failOps = false;

	async pull(since = 0): Promise<HubPullResult> {
		this.pulls.push(since);
		return this.pages.shift() ?? { changes: [], cursor: since, more: false };
	}
	async getFile(sha: string): Promise<HubFile> {
		if (sha === this.failGet) throw new Error("download failed");
		const file = this.files.get(sha);
		if (!file) throw new Error("missing hub file");
		return file;
	}
	async headFile(sha: string): Promise<boolean> {
		return this.puts.some((entry) => entry.sha === sha);
	}
	async putFile(sha: string, bytes: Uint8Array, mime: string): Promise<unknown> {
		this.puts.push({ sha, bytes, mime });
		return { sha256: sha };
	}
	async pushOps(ops: readonly HubOp[]): Promise<OpsResultLike> {
		if (this.failOps) throw new Error("ops down");
		this.ops.push(...ops);
		return { applied: ops.length, cursor: ops.length };
	}
}
type OpsResultLike = { applied: number; cursor: number };

const deps = (hub: PhoneHub, over: Partial<PhoneDeps> = {}): PhoneDeps => ({
	config: () => CONFIG,
	hub,
	now: () => new Date(T0),
	messagesFile: MESSAGES,
	filesDir: FILES,
	sha256: sha256Of,
	...over,
});

describe("validation", () => {
	it("accepts a text-only row and six valid attachments", () => {
		assert.equal(validateMessageRow(planner({ text: "Hello", attachments: [] })), null);
		const many = Array.from({ length: 6 }, (_, i) => attachment(String(i).repeat(64)));
		assert.equal(validateMessageRow(planner({ attachments: many })), null);
	});

	it("rejects bad senders, hashes, mime types, sizes and empty messages", () => {
		const bad = (over: Partial<MessageRow>) => assert.ok(validateMessageRow(planner(over)), JSON.stringify(over));
		bad({ sender: "system" as MessageRow["sender"] });
		bad({ attachments: [{ ...attachment(), sha256: "xyz" }] });
		bad({ attachments: [{ ...attachment(), mime: "application/pdf" }] });
		bad({ attachments: [{ ...attachment(), bytes: 15 * 1024 * 1024 + 1 }] });
		bad({ attachments: Array.from({ length: 7 }, (_, i) => attachment(String(i).repeat(64))) });
		bad({ text: "x".repeat(20_001), attachments: [] });
		bad({ text: "   ", attachments: [] });
		bad({ createdAt: "not a date" });
		assert.equal(validateMessageRow(harness()), null);
	});
});

describe("pure merge, ack, status and attachment helpers", () => {
	it("merges by newest updatedAt, keeps tombstones and never lets a same stamp win", () => {
		let state = mergeMessageChange(emptyPhoneState(), planner({ text: "new", updatedAt: T1 }));
		state = mergeMessageChange(state, planner({ text: "old", updatedAt: T0 }));
		state = mergeMessageChange(state, planner({ text: "same", updatedAt: T1 }));
		assert.equal(state.rows.msg_planner?.text, "new");
		const tombstone = planner({ updatedAt: "2026-11-27T11:00:00.000Z", deletedAt: "2026-11-27T11:00:00.000Z" });
		state = mergeMessageChange(state, tombstone);
		state = mergeMessageChange(state, planner({ updatedAt: T1 }));
		state = mergeMessageChange(state, { ...tombstone, updatedAt: "2026-11-27T11:00:00.000Z", text: "resurrect" });
		assert.ok(state.rows.msg_planner?.deletedAt);
		assert.equal(state.rows.msg_planner?.text, "Ping");
		assert.deepEqual(phoneMessageViews(state).map((view) => view.id), ["msg_planner"]);
	});

	it("ackMessage delivers and strictly bumps the stamp without mutating the input", () => {
		const row = planner();
		const acked = ackMessage(row, new Date(T1));
		assert.equal(acked.deliveredAt, T1);
		assert.ok(acked.updatedAt > row.updatedAt);
		assert.equal(row.deliveredAt, null);
		assert.equal(statusOf(acked, [row.id]), "received");
	});

	it("statusOf distinguishes sent, queued and received", () => {
		const row = harness();
		assert.equal(statusOf(row, []), "sent");
		assert.equal(statusOf(row, [row.id]), "queued");
		assert.equal(statusOf({ ...row, deliveredAt: T1 }, [row.id]), "received");
	});

	it("referencedShas collects every sha, including from tombstones", () => {
		const rows = [planner(), harness({ attachments: [attachment(SHA_B)] }), planner({ id: "gone", deletedAt: T1 })];
		assert.deepEqual([...referencedShas(rows)].sort(), [SHA_A, SHA_B]);
		assert.deepEqual([...referencedShas({ gone: rows[2]! })], [SHA_A]);
	});

	it("tolerant parse drops corrupt rows and outbox ids with no row", () => {
		assert.deepEqual(parsePhoneState(null), emptyPhoneState());
		assert.deepEqual(parsePhoneState("{broken"), emptyPhoneState());
		const state = parsePhoneState(JSON.stringify({
			version: 1, cursor: 4.9,
			rows: { msg_planner: planner(), bad: { id: "wrong" } },
			outbox: [planner().id, "msg_missing", 7],
		}));
		assert.equal(state.cursor, 4);
		assert.deepEqual(Object.keys(state.rows), ["msg_planner"]);
		assert.deepEqual(state.outbox, ["msg_planner"]);
	});

	it("messageFromUpload stamps a harness row with the supplied time", () => {
		const row = messageFromUpload({ id: "msg_1", subjectId: "sub_1", text: "Hi", attachments: [attachment()] }, new Date(T0));
		assert.equal(row.sender, "harness");
		assert.equal(row.createdAt, T0);
		assert.equal(row.updatedAt, T0);
		assert.equal(row.deliveredAt, null);
		assert.equal(row.deletedAt, null);
		assert.equal(row.subjectId, "sub_1");
		assert.equal(row.topicId, null);
	});
});

describe("syncPhoneMessages", () => {
	it("pulls from the saved cursor, stores rows, downloads planner files, acks and advances", async () => {
		const hub = new FakeHub();
		hub.pages = [{
			changes: [
				{ table: "message", row: planner() },
				{ table: "message", row: harness({ attachments: [attachment(SHA_B)] }) },
				{ table: "task", row: { id: "ignored" } as never },
				{ table: "message", row: planner({ id: "bad", sender: "robot" as MessageRow["sender"] }) },
			],
			cursor: 12, more: false,
		}];
		hub.files.set(SHA_A, { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" });
		writeState({ ...emptyPhoneState(), cursor: 7 });

		const result = await service.syncPhoneMessages(deps(hub));
		assert.deepEqual(hub.pulls, [7]);
		assert.equal(result.configured, true);
		assert.equal(result.cursor, 12);
		assert.equal(result.downloaded, 1);
		assert.equal(result.acked, 1);
		assert.deepEqual(Object.keys(readState().rows).sort(), ["msg_harness", "msg_planner"]);
		assert.equal(readState().cursor, 12);
		assert.deepEqual([...fs.readFileSync(path.join(FILES, SHA_A))], [1, 2, 3]);
		assert.equal(fs.existsSync(path.join(FILES, SHA_B)), false, "outgoing harness files are not downloaded");
		assert.equal(hub.ops.length, 1);
		assert.equal(hub.ops[0]?.table, "message");
		assert.equal(hub.ops[0]?.row.id, "msg_planner");
		assert.equal(hub.ops[0]?.row.deliveredAt, T0);
		assert.ok(hub.ops[0]!.row.updatedAt > T0);
		assert.equal(readState().rows.msg_planner?.deliveredAt, T0);
	});

	it("leaves the cursor and rows untouched when a download or the ack push fails", async () => {
		const failingDownload = new FakeHub();
		failingDownload.pages = [{ changes: [{ table: "message", row: planner() }], cursor: 9, more: false }];
		failingDownload.failGet = SHA_A;
		writeState({ ...emptyPhoneState(), cursor: 7 });
		await assert.rejects(service.syncPhoneMessages(deps(failingDownload)), /download failed/);
		assert.equal(readState().cursor, 7);
		assert.equal(Object.keys(readState().rows).length, 0);
		assert.equal(failingDownload.ops.length, 0);

		const failingAck = new FakeHub();
		failingAck.pages = [{ changes: [{ table: "message", row: planner({ attachments: [] }) }], cursor: 11, more: false }];
		failingAck.failOps = true;
		await assert.rejects(service.syncPhoneMessages(deps(failingAck)), /ops down/);
		assert.equal(readState().cursor, 7);
		assert.equal(readState().rows.msg_planner, undefined, "a failed ack never writes the received row");
	});

	it("is idempotent for duplicate and out-of-order pulls", async () => {
		const hub = new FakeHub();
		hub.pages = [
			{ changes: [{ table: "message", row: planner({ text: "new", updatedAt: T1 }) }], cursor: 2, more: false },
			{ changes: [{ table: "message", row: planner({ text: "old", updatedAt: T0 }) }], cursor: 1, more: false },
		];
		hub.files.set(SHA_A, { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" });
		writeState(emptyPhoneState());
		await service.syncPhoneMessages(deps(hub));
		const first = readState();
		await service.syncPhoneMessages(deps(hub));
		const second = readState();
		assert.equal(first.rows.msg_planner?.text, "new");
		assert.equal(second.rows.msg_planner?.text, "new");
		assert.equal(second.cursor, 2, "the cursor never regresses");
		assert.equal(hub.ops.length, 1, "the already-acked row is not acked twice");
	});
});

describe("createPhoneMessage / outbox", () => {
	it("uploads files, pushes once and retries the same id without duplicating it", async () => {
		const bytes = new Uint8Array([9, 8, 7]);
		const sha = sha256Of(bytes);
		const hub = new FakeHub();
		hub.failOps = true;

		const first = await service.createPhoneMessage({
			text: "Hello", files: [{ name: "pic.png", mime: "image/png", bytes }],
		}, deps(hub));
		assert.equal(first.configured, true);
		assert.equal(first.message.sender, "harness");
		assert.equal(first.message.status, "queued");
		assert.equal(first.message.deliveredAt, null);
		assert.deepEqual(hub.puts.map((entry) => entry.sha), [sha]);
		assert.equal(readState().outbox.length, 1);
		assert.equal(readState().rows[first.message.id]?.text, "Hello");

		hub.failOps = false;
		const retried = await service.syncPhoneMessages(deps(hub));
		assert.equal(retried.retried, 1);
		assert.deepEqual(hub.ops.map((op) => op.row.id), [first.message.id]);
		assert.equal(hub.puts.length, 1, "an already-uploaded file is not re-PUT");
		assert.deepEqual(readState().outbox, []);

		await service.syncPhoneMessages(deps(hub));
		assert.equal(hub.ops.length, 1, "a successful retry is not repeated");
		assert.equal(Object.keys(readState().rows).length, 1);
	});

	it("recomputes the sha and rejects a client-supplied mismatch", async () => {
		await assert.rejects(
			service.createPhoneMessage({
				text: "Hello",
				files: [{ name: "pic.png", mime: "image/png", bytes: new Uint8Array([1]), sha256: SHA_B }],
			}, deps(new FakeHub())),
			service.PhoneInputError,
		);
		assert.equal(fs.existsSync(MESSAGES), false);
	});

	it("rejects empty, oversized and invalid-upload messages", async () => {
		const hub = new FakeHub();
		const d = deps(hub);
		for (const input of [
			{ text: "   " },
			{ text: "x".repeat(20_001) },
			{ text: "Hi", files: [{ name: "a.pdf", mime: "application/pdf", bytes: new Uint8Array([1]) }] },
			{ text: "Hi", files: Array.from({ length: 7 }, () => ({ name: "a.png", mime: "image/png", bytes: new Uint8Array([1]) })) },
		]) await assert.rejects(service.createPhoneMessage(input, d), service.PhoneInputError);
		assert.equal(hub.ops.length, 0);
		assert.equal(fs.existsSync(MESSAGES), false);
	});
});

describe("getPhoneMessages / getPhoneFile", () => {
	it("gates repeated pulls to one per five seconds", async () => {
		const hub = new FakeHub();
		hub.pages = [{ changes: [], cursor: 3, more: false }, { changes: [], cursor: 4, more: false }];
		const first = await service.getPhoneMessages(deps(hub));
		const second = await service.getPhoneMessages(deps(hub));
		assert.equal(first.configured, true);
		assert.equal(second.configured, true);
		assert.deepEqual(hub.pulls, [0], "the second GET is gated");
		assert.equal(readState().cursor, 3);
	});

	it("serves referenced bytes with the stored mime, and 404s unreferenced shas", async () => {
		writeState({ ...emptyPhoneState(), rows: { [planner().id]: planner() } });
		fs.writeFileSync(path.join(FILES, SHA_A), new Uint8Array([1, 2, 3]));
		const found = await service.getPhoneFile(SHA_A, deps(new FakeHub()));
		assert.equal(found.configured, true);
		assert.equal(found.configured && found.file?.mime, "image/png");
		assert.equal(found.configured && found.file && Buffer.from(found.file.bytes).toString("hex"), "010203");

		const missing = await service.getPhoneFile(SHA_B, deps(new FakeHub()));
		assert.deepEqual(missing, { configured: true, file: null });
		const traversal = await service.getPhoneFile("../../etc/passwd", deps(new FakeHub()));
		assert.deepEqual(traversal, { configured: true, file: null });
		const route = await fileRoute(new Request("http://test/api/phone/file/" + SHA_B), { params: Promise.resolve({ sha256: SHA_B }) });
		assert.equal(route.status, 404);
	});

	it("answers configured:false everywhere when the hub is not configured", async () => {
		const offline = (hub: PhoneHub = new FakeHub()): PhoneDeps => deps(hub, { config: () => null });
		assert.deepEqual(await service.getPhoneMessages(offline()), { configured: false });
		assert.deepEqual(await service.createPhoneMessage({ text: "Hi" }, offline()), { configured: false });
		assert.deepEqual(await service.getPhoneFile(SHA_A, offline()), { configured: false });
		assert.equal((await service.syncPhoneMessages(offline())).configured, false);

		const messages = await messagesRoute();
		assert.equal(messages.status, 200);
		assert.deepEqual(await messages.json(), { configured: false });
		const form = new FormData();
		form.append("text", "Hi");
		const posted = await messageRoute(new Request("http://test/api/phone/message", { method: "POST", body: form }));
		assert.equal(posted.status, 200);
		assert.deepEqual(await posted.json(), { configured: false });
		const file = await fileRoute(new Request("http://test/api/phone/file/" + SHA_A), { params: Promise.resolve({ sha256: SHA_A }) });
		assert.equal(file.status, 404);
		assert.deepEqual(await file.json(), { configured: false });
	});
});
