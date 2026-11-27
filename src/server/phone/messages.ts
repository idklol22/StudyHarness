/**
 * Phone message IO (T98): pull the Planner↔Harness conversation from GET /sync,
 * keep its cursor/rows/outbox in one local record and its attachments on disk.
 * All merge, validation and status rules live in src/core/phone/messages.ts.
 * Every dependency (config, hub, paths, clock, hash) is injectable so tests
 * never touch the real data dir or the network.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PHONE_FILES_DIR, PHONE_MESSAGES_FILE } from "../../../config.ts";
import {
	ackMessage,
	mergeMessageChange,
	messageFromUpload,
	parsePhoneState,
	PHONE_MAX_ATTACHMENTS,
	PHONE_MAX_FILE_BYTES,
	PHONE_MAX_TEXT,
	phoneMessageViews,
	referencedShas,
	validateMessageRow,
	type MessageAttachment,
	type MessageRow,
	type MessageView,
	type PhoneState,
} from "../../core/phone/messages.ts";
import { sha256Of } from "../../store/study.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { HubClient } from "../cloud-agent/client.ts";
import { loadCloudAgentConfig, type CloudAgentConfig } from "../cloud-agent/config.ts";
import { filePhoneMessages, type FilingStudy } from "./filing.ts";
import type { HubFile, HubOp, HubPullResult, HubRow, OpsResult } from "../cloud-agent/types.ts";

/** A GET refreshes at most once per 5 seconds, in-process only (never on disk). */
const PULL_INTERVAL_MS = 5_000;
let lastPullAt = 0;

/** Test seam: forget the gate without touching messages.json. */
export function resetPhonePullGate(): void {
	lastPullAt = 0;
}

export class PhoneInputError extends Error {}

export interface PhoneHub {
	pull(since?: number): Promise<HubPullResult>;
	getFile(sha256: string): Promise<HubFile>;
	headFile(sha256: string): Promise<boolean>;
	putFile(sha256: string, bytes: Uint8Array, contentType: string): Promise<unknown>;
	pushOps(ops: readonly HubOp[]): Promise<OpsResult>;
}

export interface PhoneDeps {
	config?: () => CloudAgentConfig | null;
	/** Either a ready hub (background runner) or a factory (routes/tests). */
	hub?: PhoneHub | ((config: CloudAgentConfig) => PhoneHub);
	now?: () => Date;
	messagesFile?: string;
	filesDir?: string;
	sha256?: (bytes: Uint8Array) => string;
	/** Filing study. Tests inject a fake; production resolves the app's Study service lazily. */
	study?: FilingStudy | (() => FilingStudy | Promise<FilingStudy>);
}

type Resolved = {
	config: () => CloudAgentConfig | null;
	hub: (config: CloudAgentConfig) => PhoneHub;
	now: () => Date;
	messagesFile: string;
	filesDir: string;
	sha256: (bytes: Uint8Array) => string;
	study: () => Promise<FilingStudy>;
};

function resolve(deps: PhoneDeps): Resolved {
	const hub = deps.hub;
	const study = deps.study;
	return {
		config: deps.config ?? (() => loadCloudAgentConfig()),
		hub: typeof hub === "function" ? hub : hub ? () => hub : (config) => new HubClient(config),
		now: deps.now ?? (() => new Date()),
		messagesFile: deps.messagesFile ?? PHONE_MESSAGES_FILE,
		filesDir: deps.filesDir ?? PHONE_FILES_DIR,
		sha256: deps.sha256 ?? sha256Of,
		study: typeof study === "function"
			? async () => study()
			: study ? async () => study : async () => (await import("../study-runtime.ts")).study,
	};
}

function readText(file: string): string | null {
	try { return fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`);
}

const objectOf = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const MIME = (value: unknown): value is string => typeof value === "string" && (value.startsWith("image/") || value.startsWith("audio/"));

/** The hub wire row keeps `deletedAt` as null where the local contract does. */
const messageOp = (row: MessageRow): HubOp => ({ table: "message", row: row as unknown as HubRow });

/** One promise chain for every read-modify-write, so two GETs cannot interleave. */
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
	const result = queue.then(work, work);
	queue = result.then(() => undefined, () => undefined);
	return result;
}

export interface PhoneSyncResult {
	configured: boolean;
	rows: number;
	downloaded: number;
	acked: number;
	retried: number;
	cursor: number;
}

const disabledSync = (state: PhoneState): PhoneSyncResult =>
	({ configured: false, rows: 0, downloaded: 0, acked: 0, retried: 0, cursor: state.cursor });

/** HEAD then PUT each attachment from the local file store before its row is pushed. */
async function uploadAttachments(hub: PhoneHub, row: MessageRow, resolved: Resolved): Promise<void> {
	for (const attachment of row.attachments) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(resolved.filesDir, attachment.sha256)));
		if (resolved.sha256(bytes) !== attachment.sha256) throw new PhoneInputError("Attachment hash mismatch.");
		if (!await hub.headFile(attachment.sha256)) await hub.putFile(attachment.sha256, bytes, attachment.mime);
	}
}

/** File subject-tagged rows of the saved state into the study library. Never breaks sync or sending. */
async function fileSubjectRows(resolved: Resolved): Promise<void> {
	try {
		const rows = Object.values(parsePhoneState(readText(resolved.messagesFile)).rows)
			.filter((row) => row.subjectId !== null && !row.deletedAt);
		if (rows.length === 0) return;
		await filePhoneMessages(rows, { study: await resolved.study(), filesDir: resolved.filesDir, now: resolved.now });
	} catch { /* filing is best-effort; the message thread is unaffected */ }
}

/**
 * One bounded pull: store valid message rows, fetch missing planner attachment
 * bytes, ack newly received planner messages and retry the outbox with the
 * same ids. Nothing is written until every step succeeds, so a failure keeps
 * the cursor (and the outbox) and lets the runner back off.
 */
async function syncLocked(deps: PhoneDeps): Promise<PhoneSyncResult> {
	const resolved = resolve(deps);
	const state = parsePhoneState(readText(resolved.messagesFile));
	const config = resolved.config();
	if (!config) return disabledSync(state);
	const hub = resolved.hub(config);

	const pull = await hub.pull(state.cursor);
	let next = state;
	const incoming: MessageRow[] = [];
	for (const change of pull?.changes ?? []) {
		if (change?.table !== "message" || validateMessageRow(change.row) !== null) continue;
		next = mergeMessageChange(next, change.row);
		incoming.push(change.row);
	}

	// Only planner messages need bytes fetched; harness files were written here.
	fs.mkdirSync(resolved.filesDir, { recursive: true });
	let downloaded = 0;
	const plannerRows = Object.values(next.rows).filter((row) => row.sender === "planner" && !row.deletedAt);
	for (const sha of referencedShas(plannerRows)) {
		const file = path.join(resolved.filesDir, sha);
		if (fs.existsSync(file)) continue;
		const received = await hub.getFile(sha);
		fs.writeFileSync(file, new Uint8Array(received.bytes));
		downloaded++;
	}

	const ops: HubOp[] = [];
	let acked = 0;
	for (const change of incoming) {
		if (change.sender !== "planner") continue;
		const stored = next.rows[change.id];
		if (!stored || stored.deletedAt || stored.deliveredAt || stored.updatedAt !== change.updatedAt) continue;
		const delivered = ackMessage(stored, resolved.now());
		next = mergeMessageChange(next, delivered);
		ops.push(messageOp(delivered));
		acked++;
	}

	let retried = 0;
	const pushedIds = new Set<string>();
	for (const id of state.outbox) {
		const row = next.rows[id];
		if (!row || row.deletedAt) { pushedIds.add(id); continue; }
		await uploadAttachments(hub, row, resolved);
		ops.push(messageOp(row));
		pushedIds.add(id);
		retried++;
	}

	if (ops.length) await hub.pushOps(ops);
	next.outbox = next.outbox.filter((id) => !pushedIds.has(id));
	const cursor = Number.isFinite(pull?.cursor) ? Math.max(state.cursor, Math.floor(pull.cursor)) : state.cursor;
	if (cursor !== next.cursor) next = { ...next, cursor };
	writeJson(resolved.messagesFile, next);
	await fileSubjectRows(resolved);
	return { configured: true, rows: Object.keys(next.rows).length, downloaded, acked, retried, cursor: next.cursor };
}

/** Serialized so concurrent passes never both read the same cursor and outbox. */
export function syncPhoneMessages(deps: PhoneDeps = {}): Promise<PhoneSyncResult> {
	return serialize(() => syncLocked(deps));
}

export type PhoneMessagesResponse = { configured: false } | { configured: true; messages: MessageView[] };

/** GET /api/phone/messages — one gated pull + outbox retry, then local rows. */
export async function getPhoneMessages(deps: PhoneDeps = {}): Promise<PhoneMessagesResponse> {
	const resolved = resolve(deps);
	if (!resolved.config()) return { configured: false };
	const at = resolved.now().getTime();
	if (at - lastPullAt >= PULL_INTERVAL_MS) {
		lastPullAt = at; // gate attempts too: a failing hub is not polled on every GET
		try { await syncPhoneMessages(deps); }
		catch { /* serve local state; the background runner still backs off */ }
	}
	const state = parsePhoneState(readText(resolved.messagesFile));
	return { configured: true, messages: phoneMessageViews(state) };
}

/** An upload file has already been read into bytes by the route. */
export interface PhoneUploadFile {
	name: unknown;
	mime?: unknown;
	bytes: Uint8Array;
	sha256?: unknown;
	durationSec?: unknown;
}

export interface PhoneMessageUpload {
	text?: unknown;
	subjectId?: unknown;
	topicId?: unknown;
	files?: readonly PhoneUploadFile[];
}

export type PhoneMessageResponse = { configured: false } | { configured: true; message: MessageView };

/** POST /api/phone/message — save locally first, upload files then push; retry keeps the id. */
export function createPhoneMessage(input: unknown, deps: PhoneDeps = {}): Promise<PhoneMessageResponse> {
	return serialize(() => sendLocked(input, deps));
}

async function sendLocked(input: unknown, deps: PhoneDeps): Promise<PhoneMessageResponse> {
	const resolved = resolve(deps);
	const config = resolved.config();
	if (!config) return { configured: false };
	const body = objectOf(input);
	if (!body) throw new PhoneInputError("Send a message object.");

	const text = typeof body.text === "string" ? body.text : "";
	if (text.length > PHONE_MAX_TEXT) throw new PhoneInputError(`Text must be at most ${PHONE_MAX_TEXT} characters.`);
	for (const key of ["subjectId", "topicId"] as const) {
		const value = body[key];
		if (value !== undefined && value !== null && typeof value !== "string") throw new PhoneInputError(`${key} must be text or null.`);
	}
	const subjectId = typeof body.subjectId === "string" ? body.subjectId : null;
	const topicId = typeof body.topicId === "string" ? body.topicId : null;
	const rawFiles = body.files === undefined ? [] : body.files;
	if (!Array.isArray(rawFiles)) throw new PhoneInputError("Files must be a list.");
	if (rawFiles.length > PHONE_MAX_ATTACHMENTS) throw new PhoneInputError(`At most ${PHONE_MAX_ATTACHMENTS} files are allowed.`);
	if (!text.trim() && !rawFiles.length) throw new PhoneInputError("Write a message or attach a file.");

	const attachments: MessageAttachment[] = [];
	fs.mkdirSync(resolved.filesDir, { recursive: true });
	for (const raw of rawFiles) {
		const file = objectOf(raw);
		if (!file || !(file.bytes instanceof Uint8Array)) throw new PhoneInputError("Invalid attachment.");
		if (!file.bytes.length || file.bytes.length > PHONE_MAX_FILE_BYTES) throw new PhoneInputError("A file is empty or larger than 15 MB.");
		if (!MIME(file.mime)) throw new PhoneInputError("Only image and audio attachments are allowed.");
		if (typeof file.name !== "string") throw new PhoneInputError("Attachment name must be text.");
		const sha256 = resolved.sha256(file.bytes);
		if (file.sha256 !== undefined && file.sha256 !== sha256) throw new PhoneInputError("Attachment hash mismatch.");
		const name = path.basename(file.name.replace(/\\/g, "/")).slice(0, 120);
		const attachment: MessageAttachment = { sha256, name, mime: file.mime, bytes: file.bytes.length };
		if (file.durationSec !== undefined) {
			if (typeof file.durationSec !== "number" || !Number.isFinite(file.durationSec) || file.durationSec < 0) throw new PhoneInputError("Invalid audio duration.");
			attachment.durationSec = file.durationSec;
		}
		const target = path.join(resolved.filesDir, sha256);
		if (!fs.existsSync(target)) fs.writeFileSync(target, file.bytes);
		attachments.push(attachment);
	}

	const row = messageFromUpload({
		id: `msg_${randomUUID().slice(0, 8)}`,
		subjectId, topicId, text, attachments,
	}, resolved.now());
	const state = parsePhoneState(readText(resolved.messagesFile));
	const pending = mergeMessageChange(state, row);
	pending.outbox = [...pending.outbox.filter((id) => id !== row.id), row.id];
	writeJson(resolved.messagesFile, pending);
	await fileSubjectRows(resolved);

	let status: MessageView["status"] = "queued";
	try {
		const hub = resolved.hub(config);
		await uploadAttachments(hub, row, resolved);
		await hub.pushOps([messageOp(row)]);
		const done = parsePhoneState(readText(resolved.messagesFile));
		done.outbox = done.outbox.filter((id) => id !== row.id);
		writeJson(resolved.messagesFile, done);
		status = "sent";
	} catch { /* the saved outbox entry is retried on the next pass */ }
	return { configured: true, message: { ...row, status } };
}

export type PhoneFileResponse = { configured: false } | { configured: true; file: { bytes: Uint8Array; mime: string } | null };

/** GET /api/phone/file/:sha256 — bytes with the stored mime, never a path guess. */
export async function getPhoneFile(sha256: string, deps: PhoneDeps = {}): Promise<PhoneFileResponse> {
	const resolved = resolve(deps);
	if (!resolved.config()) return { configured: false };
	if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) return { configured: true, file: null };
	const state = parsePhoneState(readText(resolved.messagesFile));
	if (!referencedShas(Object.values(state.rows)).has(sha256)) return { configured: true, file: null };
	const attachment = Object.values(state.rows)
		.flatMap((row) => row.attachments)
		.find((item) => item.sha256 === sha256);
	if (!attachment) return { configured: true, file: null };
	try {
		return { configured: true, file: { bytes: new Uint8Array(fs.readFileSync(path.join(resolved.filesDir, sha256))), mime: attachment.mime } };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { configured: true, file: null };
		throw error;
	}
}
