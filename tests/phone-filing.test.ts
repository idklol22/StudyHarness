/**
 * T132: filing subject-tagged phone messages into the Study library. Pure rules run directly; the
 * service runs against a temp data dir, a real Study service with a PDF stub (the "fake study") and a
 * fake hub, so no test touches the real data dir or the network.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { HubFile, HubOp, HubPullResult, OpsResult } from "../src/server/cloud-agent/types.ts";
import type { CloudAgentConfig } from "../src/server/cloud-agent/config.ts";
import type { PhoneHub } from "../src/server/phone/messages.ts";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phone-filing-"));
const DATA = path.join(ROOT, "data");
fs.mkdirSync(DATA, { recursive: true });
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
delete process.env.HUB_URL;
delete process.env.HUB_TOKEN;

// Imported only after the environment overrides: config.ts resolves data paths at load time.
const core = await import("../src/core/phone/filing.ts");
const model = await import("../src/core/study/model.ts");
const { createStudyStore, sha256Of } = await import("../src/store/study.ts");
const { createStudyService } = await import("../src/server/study.ts");
const { filePhoneMessages } = await import("../src/server/phone/filing.ts");
const phoneMessages = await import("../src/server/phone/messages.ts");
import type { MessageRow } from "../src/core/phone/messages.ts";

const CONFIG: CloudAgentConfig = { hubUrl: "https://hub.test", hubToken: "secret-token", device: "test", timeoutMs: 1000 };
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SENT_AT = "2026-11-27T09:30:00.000Z";

after(() => {
	delete process.env.LH_DATA_DIR;
	delete process.env.LH_AUTH_FILE;
	fs.rmSync(ROOT, { recursive: true, force: true });
});

const pdfStub = {
	pageCount: async () => 1,
	texts: async () => [],
	render: async () => [],
};

const newStudy = (name: string) => {
	const dir = path.join(DATA, name);
	fs.mkdirSync(dir, { recursive: true });
	const study = createStudyService(createStudyStore(dir), pdfStub);
	const subject = study.createSubject(`Subject ${name}`);
	return { study, subject, dir };
};

const fixedMake = () => ({ id: "mat_test", at: SENT_AT });

const message = (over: Partial<MessageRow> = {}): MessageRow => ({
	id: "msg_test", subjectId: "sub_1", topicId: null, sender: "planner", text: "Caption",
	attachments: [], createdAt: SENT_AT, updatedAt: SENT_AT, deliveredAt: null, deletedAt: null, ...over,
});

describe("core phone filing rules", () => {
	it("detects all ten media extensions and rejects mismatches and executables", () => {
		const audio: Array<[string, string]> = [
			["clip.m4a", "audio/mp4"], ["song.mp3", "audio/mpeg"], ["voice.wav", "audio/wav"],
			["note.ogg", "audio/ogg"], ["clip.webm", "audio/webm"],
		];
		const image: Array<[string, string]> = [
			["pic.png", "image/png"], ["pic.jpg", "image/jpeg"], ["pic.jpeg", "image/jpeg"],
			["pic.gif", "image/gif"], ["pic.webp", "image/webp"],
		];
		for (const [name, mime] of audio) assert.equal(core.phoneMediaType(name, mime), "audio", name);
		for (const [name, mime] of image) assert.equal(core.phoneMediaType(name, mime), "image", name);
		assert.equal(core.phoneMediaType("SONG.MP3", "AUDIO/MPEG"), "audio");
		assert.equal(core.phoneMediaType("song.mp3", "image/png"), null);
		assert.equal(core.phoneMediaType("pic.png", "audio/mpeg"), null);
		assert.equal(core.phoneMediaType("run.exe", "application/octet-stream"), null);
		assert.equal(core.phoneMediaType("notes.pdf", "application/pdf"), null);
		assert.equal(core.phoneMediaType("no-extension", "image/png"), null);
	});

	it("maps MIMEs to canonical lowercase stored extensions", () => {
		assert.equal(core.mediaExtension("image/jpeg"), "jpg");
		assert.equal(core.mediaExtension("AUDIO/M4A"), "m4a");
		assert.equal(core.mediaExtension("audio/mpeg"), "mp3");
		assert.equal(core.mediaExtension("audio/wav"), "wav");
		assert.equal(core.mediaExtension("audio/ogg"), "ogg");
		assert.equal(core.mediaExtension("audio/webm"), "webm");
		assert.equal(core.mediaExtension("image/png"), "png");
		assert.equal(core.mediaExtension("image/gif"), "gif");
		assert.equal(core.mediaExtension("image/webp"), "webp");
		assert.equal(core.mediaExtension("application/pdf"), null);
	});

	it("sanitizes file names and falls back to a dated phone prefix", () => {
		assert.equal(core.filedMediaName("My Photo.JPEG", SENT_AT, "image"), "My Photo.jpg");
		assert.equal(core.filedMediaName("dir/voice?.m4a", SENT_AT, "audio"), "voice.m4a");
		assert.equal(core.filedMediaName("", SENT_AT, "audio"), `phone-voice-${stamp(SENT_AT)}.m4a`);
		assert.equal(core.filedMediaName("..", SENT_AT, "image"), `phone-image-${stamp(SENT_AT)}.jpg`);
		assert.equal(core.phoneNoteName(SENT_AT), `${day(SENT_AT)} ${minute(SENT_AT)} Phone note.md`);
	});

	it("writes image/audio links after the text, preserving data URLs", () => {
		const row = {
			text: "Hello", createdAt: SENT_AT,
			attachments: [
				{ sha256: SHA_A, name: "pic.png", mime: "image/png" },
				{ sha256: SHA_B, name: "voice.m4a", mime: "audio/mp4" },
				{ sha256: "c".repeat(64), name: "run.exe", mime: "application/octet-stream" },
			],
		};
		assert.equal(core.phoneNoteMarkdown(row), `Hello\n![pic.png](phone://${SHA_A})\n[voice.m4a](phone://${SHA_B})`);
		assert.equal(core.phoneNoteMarkdown(row, (sha) => `/api/phone/file/${sha}`),
			`Hello\n![pic.png](/api/phone/file/${SHA_A})\n[voice.m4a](/api/phone/file/${SHA_B})`);
		const raw = "![x](data:image/png;base64,AAAA)";
		assert.equal(core.phoneNoteMarkdown({ text: raw, attachments: [] }), raw);
	});

	it("dedupes media by sha/scope and never crosses subjects", () => {
		let lib = model.emptyLibrary();
		lib = model.createSubject(lib, "Physics", fixedMake).library;
		lib = model.createSubject(lib, "Math", () => ({ id: "sub_math", at: SENT_AT })).library;
		const first = core.upsertPhoneMediaMaterial(lib, {
			sha256: SHA_A, fileName: "pic.png", mime: "image/png", messageId: "m1", sentAt: SENT_AT,
			scope: { subjectId: "mat_test" },
		}, fixedMake);
		assert.equal(first.created, true);
		assert.equal(first.material.pageCount, 1);
		assert.equal(first.material.kind, undefined);
		assert.equal(first.material.phone?.messageId, "m1");

		const again = core.upsertPhoneMediaMaterial(first.library, {
			sha256: SHA_A, fileName: "other.png", mime: "image/png", messageId: "m2", sentAt: "2026-11-28T09:30:00.000Z",
			scope: { subjectId: "mat_test" },
		});
		assert.equal(again.created, false);
		assert.equal(again.material, first.material);
		assert.equal(again.material.phone?.messageId, "m1");

		const other = core.upsertPhoneMediaMaterial(first.library, {
			sha256: SHA_A, fileName: "pic.png", mime: "image/png", messageId: "m1", sentAt: SENT_AT,
			scope: { subjectId: "sub_math" },
		});
		assert.equal(other.created, true);
		assert.throws(() => core.upsertPhoneMediaMaterial(lib, {
			sha256: SHA_A, fileName: "pic.png", mime: "image/png", messageId: "m1", sentAt: SENT_AT,
			scope: { subjectId: "missing" },
		}));
	});
});

describe("phone filing service", () => {
	let filesDir: string;

	beforeEach(() => {
		filesDir = path.join(DATA, "message-files");
		fs.rmSync(filesDir, { recursive: true, force: true });
		fs.mkdirSync(filesDir, { recursive: true });
	});

	const writeAttachment = (sha: string, bytes: Buffer) => fs.writeFileSync(path.join(filesDir, sha), bytes);

	it("files one material per sha plus a note, stores the transcript and is idempotent", async () => {
		const { study, subject, dir } = newStudy("filing");
		const imageBytes = Buffer.from("fake png bytes");
		const audioBytes = Buffer.from("fake audio bytes");
		const imageSha = sha256Of(imageBytes);
		const audioSha = sha256Of(audioBytes);
		writeAttachment(imageSha, imageBytes);
		writeAttachment(audioSha, audioBytes);

		const row = message({
			id: "msg_1", subjectId: subject.id,
			text: "Voice caption",
			attachments: [
				{ sha256: imageSha, name: "photo.png", mime: "image/png", bytes: imageBytes.length },
				{ sha256: audioSha, name: "voice.m4a", mime: "audio/mp4", bytes: audioBytes.length, durationSec: 42 },
			],
		});
		const unknown = message({ id: "msg_unknown", subjectId: "sub_missing", text: "Nope" });
		const result = await filePhoneMessages([row, unknown], { study, filesDir, now: () => new Date(SENT_AT), log: () => {} });
		assert.equal(result.filed, 1);
		assert.ok(result.skipped >= 1);

		const lib = study.library();
		const media = lib.materials.filter((m) => m.phone);
		assert.equal(media.length, 2);
		assert.equal(lib.materials.filter((m) => m.kind === "text").length, 1);
		const audio = media.find((m) => m.phone?.mime.startsWith("audio/"))!;
		assert.equal(audio.phone?.transcript, "Voice caption");
		assert.equal(audio.phone?.durationSec, 42);
		assert.equal(audio.phone?.messageId, "msg_1");
		assert.equal(lib.materials.some((m) => m.scope.subjectId === "sub_missing"), false);

		const note = lib.materials.find((m) => m.kind === "text")!;
		const noteBody = fs.readFileSync(path.join(dir, "materials", `${note.sha256}.txt`), "utf8");
		assert.ok(noteBody.includes(`![photo.png](phone://${imageSha})`));
		assert.ok(noteBody.includes(`[voice.m4a](phone://${audioSha})`));

		assert.equal(fs.readFileSync(path.join(dir, "materials", `${imageSha}.png`)).equals(imageBytes), true);
		assert.equal(fs.readFileSync(path.join(dir, "materials", `${audioSha}.m4a`)).equals(audioBytes), true);
		assert.equal(sha256Of(fs.readFileSync(path.join(dir, "materials", `${imageSha}.png`))), imageSha);

		const count = lib.materials.length;
		const second = await filePhoneMessages([row, unknown], { study, filesDir, now: () => new Date(SENT_AT), log: () => {} });
		assert.equal(second.filed, 0);
		assert.equal(study.library().materials.length, count);
	});

	it("files a text-only message once and skips deleted rows", async () => {
		const { study, subject } = newStudy("text-only");
		const row = message({ id: "msg_text", subjectId: subject.id, text: "Just words" });
		await filePhoneMessages([row], { study, filesDir, log: () => {} });
		assert.equal(study.library().materials.length, 1);
		await filePhoneMessages([row], { study, filesDir, log: () => {} });
		assert.equal(study.library().materials.length, 1);
		await filePhoneMessages([message({ id: "msg_deleted", subjectId: subject.id, text: "x", deletedAt: SENT_AT })],
			{ study, filesDir, log: () => {} });
		assert.equal(study.library().materials.length, 1);
	});

	it("retries a note whose creation failed on an earlier pass", async () => {
		const { study, subject } = newStudy("note-retry");
		const bytes = Buffer.from("retry image bytes");
		const sha = sha256Of(bytes);
		writeAttachment(sha, bytes);
		const row = message({
			id: "msg_retry", subjectId: subject.id, text: "Caption",
			attachments: [{ sha256: sha, name: "pic.png", mime: "image/png", bytes: bytes.length }],
		});

		// Fail only the note's addMaterial call once; media filing must still succeed.
		let failNoteOnce = true;
		const flakyStudy = {
			library: () => study.library(),
			addPhoneMedia: (input: import("../src/server/study.ts").PhoneMediaInput) => study.addPhoneMedia(input),
			addMaterial: async (input: { bytes: Uint8Array; fileName: string; scope: import("../src/core/study/model.ts").StudyScope }) => {
				if (input.fileName.endsWith("Phone note.md") && failNoteOnce) {
					failNoteOnce = false;
					throw new Error("note store unavailable");
				}
				return study.addMaterial(input);
			},
		};
		const deps = { study: flakyStudy, filesDir, log: () => {} };
		const first = await filePhoneMessages([row], deps);
		assert.equal(first.filed, 1, "the media was still filed");
		assert.equal(study.library().materials.filter((m) => m.kind === "text").length, 0, "no note yet");

		const second = await filePhoneMessages([row], deps);
		assert.equal(second.filed, 1, "the retry files the missing note");
		const lib = study.library();
		assert.equal(lib.materials.filter((m) => m.phone).length, 1, "media is not duplicated");
		assert.equal(lib.materials.filter((m) => m.kind === "text").length, 1, "the note now exists");

		// A third pass finds everything and creates nothing.
		const third = await filePhoneMessages([row], deps);
		assert.equal(third.filed, 0);
		assert.equal(study.library().materials.length, 2);
	});

	it("refuses to edit phone media materials as text, protecting their stored bytes", async () => {
		const { study, subject } = newStudy("edit-text");
		const bytes = Buffer.from("fake audio bytes");
		const sha = sha256Of(bytes);
		const media = await study.addPhoneMedia({
			bytes, fileName: "voice.m4a", scope: { subjectId: subject.id }, mime: "audio/mp4",
			messageId: "m1", sentAt: SENT_AT,
		});
		const note = await study.addMaterial({ bytes: Buffer.from("Caption\n"), fileName: "note.md", scope: { subjectId: subject.id } });
		assert.equal(note.material.kind, "text");

		// A note can be edited: its text hash and page count change.
		await study.editText(note.material.id, "Edited caption");
		assert.equal(study.material(note.material.id).sha256, sha256Of(Buffer.from("Edited caption")));

		// An image/audio material carries `phone` but no `kind: "text"`; editing must be refused.
		await assert.rejects(() => study.editText(media.material.id, "not audio"), /Only notes can have their text edited/);
		const unchanged = study.material(media.material.id);
		assert.equal(unchanged.sha256, sha, "the media hash is untouched");
		assert.equal(unchanged.phone?.mime, "audio/mp4", "phone metadata is untouched");
	});

	it("files during hub sync and creates nothing on the second sync", async () => {
		const { study, subject } = newStudy("sync");
		const bytes = Buffer.from("sync image bytes");
		const sha = sha256Of(bytes);
		writeAttachment(sha, bytes);
		const row = message({
			id: "msg_sync", subjectId: subject.id, sender: "planner", text: "From hub",
			attachments: [{ sha256: sha, name: "sync.png", mime: "image/png", bytes: bytes.length }],
		});
		const messagesFile = path.join(DATA, "sync", "messages.json");
		fs.mkdirSync(path.dirname(messagesFile), { recursive: true });
		fs.writeFileSync(messagesFile, JSON.stringify({ version: 1, cursor: 0, rows: { [row.id]: row }, outbox: [] }));

		const hub: PhoneHub = {
			async pull(since = 0): Promise<HubPullResult> { return { changes: [], cursor: since, more: false }; },
			async getFile(): Promise<HubFile> { return { bytes, contentType: "image/png" }; },
			async headFile(): Promise<boolean> { return true; },
			async putFile(): Promise<unknown> { return {}; },
			async pushOps(_ops: readonly HubOp[]): Promise<OpsResult> { return { applied: 0, cursor: 0 }; },
		};
		const deps = { config: () => CONFIG, hub, messagesFile, filesDir, study };
		const first = await phoneMessages.syncPhoneMessages(deps);
		assert.equal(first.configured, true);
		assert.equal(study.library().materials.length, 2);
		await phoneMessages.syncPhoneMessages(deps);
		assert.equal(study.library().materials.length, 2);
	});
});

/** `YYYYMMDD-HHmm` in local device time. */
function stamp(iso: string): string {
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** `YYYY-MM-DD HH-mm` in local device time. */
function day(iso: string): string {
	const d = new Date(iso);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function minute(iso: string): string {
	const d = new Date(iso);
	return `${String(d.getHours()).padStart(2, "0")}-${String(d.getMinutes()).padStart(2, "0")}`;
}
