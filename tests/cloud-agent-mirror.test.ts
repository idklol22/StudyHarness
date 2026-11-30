/**
 * The cloud-agent mirror: row diff (new/changed/deleted), no file uploads, and
 * a full pass against a fake hub. No Next runtime, no network.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { Library } from "../src/core/study/model.ts";
import {
	diffLibrary, emptyMirrorState, mirrorLibrary, readMirrorState, writeMirrorState,
	type MirrorState,
} from "../src/server/cloud-agent/mirror.ts";
import type { HubOp, MirrorHubClient, NewHubEvent, OpsResult } from "../src/server/cloud-agent/types.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const NOW1 = "2026-11-20T09:00:00.000Z";
const NOW2 = "2026-11-20T09:01:00.000Z";
const NOW3 = "2026-11-20T09:02:00.000Z";
const SHA = "a".repeat(64);

function library(): Library {
	return {
		version: 1,
		subjects: [{ id: "sub_1", name: "Statistics", createdAt: "2026-11-01T00:00:00.000Z", context: "", color: 210 }],
		topics: [{ id: "top_1", subjectId: "sub_1", name: "Regression", parentId: null, order: 0, createdAt: "2026-11-01T00:00:00.000Z", context: "" }],
		materials: [{
			id: "mat_1",
			sha256: SHA,
			fileName: "lecture.pdf",
			pageCount: 3,
			bytes: 1234,
			scope: { subjectId: "sub_1", topicId: "top_1" },
			addedAt: "2026-11-01T00:00:00.000Z",
			meta: { lecture: 1, date: "2026-11-01", title: "Lecture 1", kind: "slides" },
		}],
		deadlines: [{ id: "dl_1", subjectId: "sub_1", topicId: "top_1", title: "Problem set", due: "2026-11-25", kind: "assignment", done: false }],
	};
}

const op = (ops: HubOp[], table: HubOp["table"], id: string) => ops.find((entry) => entry.table === table && entry.row.id === id);

function tempDir(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-agent-mirror-"));
	roots.push(root);
	return root;
}

/** Old state as written before files were dropped from the mirror. */
function legacyMaterialState(): MirrorState {
	return {
		version: 1,
		rows: {
			"h_material:mat_1": {
				row: { id: "mat_1", subjectId: "sub_1", topicId: "top_1", fileName: "lecture.pdf", sha256: SHA, updatedAt: NOW1 },
				hash: "legacy-hash-1",
			},
			"h_material:mat_2": {
				row: { id: "mat_2", subjectId: "sub_1", fileName: "notes.txt", sha256: "b".repeat(64), updatedAt: NOW1 },
				hash: "legacy-hash-2",
			},
		},
	};
}

class FakeHub implements MirrorHubClient {
	readonly ops: HubOp[] = [];
	readonly events: NewHubEvent[] = [];
	readonly fileCalls: string[] = [];

	// Present only to fail loudly if the mirror ever tries to touch a file again.
	async headFile(sha: string): Promise<boolean> {
		this.fileCalls.push(`head:${sha}`);
		throw new Error("mirror must never inspect library files");
	}
	async putFile(sha: string): Promise<unknown> {
		this.fileCalls.push(`put:${sha}`);
		throw new Error("mirror must never upload library files");
	}
	async pushOps(ops: readonly HubOp[]): Promise<OpsResult> {
		this.ops.push(...ops);
		return { applied: ops.length, cursor: ops.length };
	}
	async postEvent(event: NewHubEvent): Promise<unknown> {
		this.events.push(event);
		return { id: "evt_1", deduplicated: false };
	}
}

describe("diffLibrary", () => {
	it("emits only h_subject, h_topic and h_deadline rows, with no file bookkeeping", () => {
		const diff = diffLibrary(library(), emptyMirrorState(), NOW1);
		assert.deepEqual(Object.keys(diff), ["ops", "next"]);
		assert.deepEqual(diff.ops.map((entry) => entry.table), ["h_subject", "h_topic", "h_deadline"]);

		assert.deepEqual(op(diff.ops, "h_subject", "sub_1")?.row, {
			id: "sub_1", name: "Statistics", color: 'hsl(210 26% 58%)', order: 0, updatedAt: NOW1,
		});
		assert.deepEqual(op(diff.ops, "h_topic", "top_1")?.row, {
			id: "top_1", subjectId: "sub_1", name: "Regression", order: 0, updatedAt: NOW1,
		});
		assert.deepEqual(op(diff.ops, "h_deadline", "dl_1")?.row, {
			id: "dl_1", subjectId: "sub_1", topicId: "top_1", title: "Problem set", due: "2026-11-25",
			kind: "assignment", done: false, updatedAt: NOW1,
		});
	});

	it("pushes only changed rows with a fresh updatedAt and keeps unchanged stamps", () => {
		const first = diffLibrary(library(), emptyMirrorState(), NOW1);
		const changed = structuredClone(library());
		changed.subjects[0]!.name = "Statistics II";
		changed.deadlines![0]!.done = true;
		const second = diffLibrary(changed, first.next, NOW2);

		assert.deepEqual(second.ops.map((entry) => entry.row.id), ["sub_1", "dl_1"]);
		assert.equal(op(second.ops, "h_subject", "sub_1")?.row.name, "Statistics II");
		assert.equal(op(second.ops, "h_subject", "sub_1")?.row.updatedAt, NOW2);
		assert.equal(op(second.ops, "h_deadline", "dl_1")?.row.done, true);
		assert.equal(op(second.ops, "h_topic", "top_1"), undefined, "unchanged rows are not re-sent");

		assert.deepEqual(diffLibrary(changed, second.next, NOW3).ops, [], "a no-op pass sends nothing");
	});

	it("turns vanished rows into deletedAt tombstones exactly once", () => {
		const first = diffLibrary(library(), emptyMirrorState(), NOW1);
		const smaller = library();
		smaller.topics = [];
		smaller.deadlines = [];
		const second = diffLibrary(smaller, first.next, NOW2);

		assert.deepEqual(second.ops.map((entry) => entry.table), ["h_topic", "h_deadline"]);
		for (const entry of second.ops) {
			assert.equal(entry.row.deletedAt, NOW2);
			assert.equal(entry.row.updatedAt, NOW2);
		}
		assert.deepEqual(diffLibrary(smaller, second.next, NOW3).ops, [], "no repeated tombstones");
	});
});

describe("legacy cloud-mirror.json state", () => {
	it("loads old state with a files field and deletes its h_material rows once", () => {
		const stateFile = path.join(tempDir(), "cloud-mirror.json");
		const legacy = legacyMaterialState();
		fs.writeFileSync(stateFile, `${JSON.stringify({ ...legacy, files: { [SHA]: { uploadedAt: NOW1 } } }, null, "\t")}\n`);

		const previous = readMirrorState(stateFile);
		assert.deepEqual(Object.keys(previous.rows), ["h_material:mat_1", "h_material:mat_2"]);
		assert.equal("files" in previous, false, "the retired files field is ignored");

		const lib = library(); // mat_1 is still in the local library
		const diff = diffLibrary(lib, previous, NOW2);
		const materialOps = diff.ops.filter((entry) => entry.table === "h_material");
		assert.equal(materialOps.length, 2, "one deletion for each recorded h_material row");
		for (const entry of materialOps) {
			assert.equal(entry.row.deletedAt, NOW2);
			assert.equal(entry.row.updatedAt, NOW2);
		}
		assert.equal(op(materialOps, "h_material", "mat_1")?.row.sha256, SHA, "the tombstone keeps the old fields");
		assert.equal(diff.ops.some((entry) => entry.table === "h_material" && !entry.row.deletedAt), false, "no h_material row is ever created");
		assert.deepEqual(diffLibrary(lib, diff.next, NOW3).ops.filter((entry) => entry.table === "h_material"), [], "no repeated tombstones");
	});
});

describe("mirrorLibrary", () => {
	it("pushes only row ops, never touches files, and reports only ops", async () => {
		const stateFile = path.join(tempDir(), "cloud-mirror.json");
		fs.writeFileSync(stateFile, `${JSON.stringify({
			...legacyMaterialState(),
			files: { [SHA]: { uploadedAt: NOW1 } },
		}, null, "\t")}\n`);
		const lib = library();
		const store = {
			readLibrary: () => lib,
			materialPath: () => { throw new Error("mirror must never resolve a material path"); },
		};
		const hub = new FakeHub();

		const result = await mirrorLibrary({ store, hub, stateFile, now: NOW1 });

		assert.deepEqual(result, { ops: 5 }); // three new rows + two h_material tombstones
		assert.deepEqual(hub.fileCalls, [], "no HEAD or PUT of any library file");
		assert.deepEqual(hub.ops.map((entry) => entry.table), ["h_subject", "h_topic", "h_deadline", "h_material", "h_material"]);
		assert.deepEqual(hub.ops.filter((entry) => entry.table === "h_material").map((entry) => entry.row.deletedAt), [NOW1, NOW1]);
		assert.deepEqual(hub.events, [{ type: "harness.mirrored", source: "harness", ts: NOW1, payload: { at: NOW1 } }]);

		const onDisk = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Record<string, unknown>;
		assert.equal("files" in onDisk, false, "the new state has no file bookkeeping");
		assert.equal(Object.keys(readMirrorState(stateFile).rows).length, 5);

		const second = await mirrorLibrary({ store, hub, stateFile, now: NOW2 });
		assert.deepEqual(second, { ops: 0 });
		assert.equal(hub.ops.length, 5, "the h_material deletions are not sent again");
		assert.equal(hub.events.length, 2);
	});

	it("writes and re-reads state without file bookkeeping", () => {
		const stateFile = path.join(tempDir(), "cloud-mirror.json");
		const state = diffLibrary(library(), emptyMirrorState(), NOW1).next;
		writeMirrorState(state, stateFile);
		assert.deepEqual(readMirrorState(stateFile), state);
		assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, "utf8")), { version: 1, rows: state.rows });
	});
});
