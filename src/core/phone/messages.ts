/**
 * Planner↔Harness phone messages (T98), pure rules only: wire shapes, validation
 * and the merge/ack/status/attachment helpers. All disk and hub IO lives in
 * src/server/phone/messages.ts. The wire contract is camelCase with ISO UTC
 * stamps, mirrored exactly from GET /sync.
 */
import { randomUUID } from "node:crypto";

export const PHONE_MAX_ATTACHMENTS = 6;
export const PHONE_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const PHONE_MAX_TEXT = 20_000;
const SHA256 = /^[0-9a-f]{64}$/i;

export type MessageAttachment = {
	sha256: string;
	name: string;
	mime: string;
	bytes: number;
	durationSec?: number;
};

export type MessageSender = "planner" | "harness";

export type MessageRow = {
	id: string;
	subjectId: string | null;
	topicId: string | null;
	sender: MessageSender;
	text: string;
	attachments: MessageAttachment[];
	createdAt: string;
	updatedAt: string;
	deliveredAt: string | null;
	deletedAt: string | null;
};

export type MessageStatus = "received" | "queued" | "sent";
export type MessageView = MessageRow & { status: MessageStatus };

/** The on-disk record: rows by id, newest `updatedAt` wins, tombstones kept. */
export type PhoneState = {
	version: 1;
	cursor: number;
	rows: Record<string, MessageRow>;
	outbox: string[];
};

/** What a harness upload supplies before the server stamps identity and time. */
export interface MessageUploadInput {
	id?: string;
	subjectId?: string | null;
	topicId?: string | null;
	text?: string;
	attachments?: readonly MessageAttachment[];
}

export const emptyPhoneState = (): PhoneState => ({ version: 1, cursor: 0, rows: {}, outbox: [] });

const objectOf = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const stamp = (value: unknown): boolean =>
	typeof value === "string" && !!value && !Number.isNaN(Date.parse(value));

const nullableText = (value: unknown): boolean => value === null || value === undefined || typeof value === "string";

/** Human-readable reason, or null when the row matches the phone wire contract. */
export function validateMessageRow(row: unknown): string | null {
	const value = objectOf(row);
	if (!value) return "Message must be an object.";
	if (typeof value.id !== "string" || !value.id) return "Message id is required.";
	if (!nullableText(value.subjectId) || !nullableText(value.topicId)) return "Message scope must be text or null.";
	if (value.sender !== "planner" && value.sender !== "harness") return "Invalid message sender.";
	if (typeof value.text !== "string") return "Message text must be a string.";
	if (value.text.length > PHONE_MAX_TEXT) return `Message text is longer than ${PHONE_MAX_TEXT} characters.`;
	if (!Array.isArray(value.attachments)) return "Message attachments must be a list.";
	if (value.attachments.length > PHONE_MAX_ATTACHMENTS) return `At most ${PHONE_MAX_ATTACHMENTS} attachments are allowed.`;
	for (const attachment of value.attachments) {
		const file = objectOf(attachment);
		if (!file) return "Attachment must be an object.";
		if (typeof file.sha256 !== "string" || !SHA256.test(file.sha256)) return "Invalid attachment sha256.";
		if (typeof file.name !== "string") return "Attachment name must be text.";
		if (typeof file.mime !== "string" || !(file.mime.startsWith("image/") || file.mime.startsWith("audio/"))) return "Attachment must be an image or audio file.";
		if (typeof file.bytes !== "number" || !Number.isInteger(file.bytes) || file.bytes < 0 || file.bytes > PHONE_MAX_FILE_BYTES) return "Attachment is too large.";
		if (file.durationSec !== undefined && (typeof file.durationSec !== "number" || !Number.isFinite(file.durationSec) || file.durationSec < 0)) return "Invalid attachment duration.";
	}
	if (!value.text.trim() && !value.attachments.length) return "A message needs text or an attachment.";
	if (!stamp(value.createdAt) || !stamp(value.updatedAt)) return "Message timestamps must be ISO strings.";
	if (value.deliveredAt !== null && value.deliveredAt !== undefined && !stamp(value.deliveredAt)) return "Invalid delivery timestamp.";
	if (value.deletedAt !== null && value.deletedAt !== undefined && !stamp(value.deletedAt)) return "Invalid deletion timestamp.";
	return null;
}

/** Tolerant read: missing, truncated or hand-edited state never throws. */
export function parsePhoneState(raw: string | null | undefined): PhoneState {
	if (!raw) return emptyPhoneState();
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return emptyPhoneState(); }
	const record = objectOf(parsed);
	if (!record || record.version !== 1 || typeof record.cursor !== "number" || !Number.isFinite(record.cursor)) return emptyPhoneState();
	const source = objectOf(record.rows);
	const rows: Record<string, MessageRow> = {};
	if (source) {
		for (const [id, value] of Object.entries(source)) {
			if (validateMessageRow(value) === null && (value as MessageRow).id === id) rows[id] = value as MessageRow;
		}
	}
	const outbox: string[] = [];
	if (Array.isArray(record.outbox)) {
		for (const id of record.outbox) {
			if (typeof id === "string" && rows[id] && !outbox.includes(id)) outbox.push(id);
		}
	}
	return { version: 1, cursor: Math.max(0, Math.floor(record.cursor)), rows, outbox };
}

/** Newest `updatedAt` wins: an older or same-stamped change can never win. */
export function mergeMessageChange(state: PhoneState, row: MessageRow): PhoneState {
	if (validateMessageRow(row) !== null) return state;
	const current = state.rows[row.id];
	if (current && current.updatedAt >= row.updatedAt) return state;
	return { ...state, rows: { ...state.rows, [row.id]: row } };
}

const iso = (value: Date | string): string => typeof value === "string" ? new Date(value).toISOString() : value.toISOString();

/** Copy with a delivery stamp and a strictly newer `updatedAt`. */
export function ackMessage(row: MessageRow, now: Date | string): MessageRow {
	const deliveredAt = iso(now);
	const previous = Date.parse(row.updatedAt);
	const delivered = Date.parse(deliveredAt);
	const updatedAt = new Date(Number.isFinite(previous) ? Math.max(delivered, previous + 1) : delivered).toISOString();
	return { ...row, deliveredAt, updatedAt };
}

/** Every sha referenced by any stored message, including tombstones. */
export function referencedShas(rows: Iterable<MessageRow> | Record<string, MessageRow>): Set<string> {
	const values: Iterable<MessageRow> = Symbol.iterator in rows
		? rows as Iterable<MessageRow>
		: Object.values(rows as Record<string, MessageRow>);
	const shas = new Set<string>();
	for (const row of values) {
		for (const attachment of row?.attachments ?? []) shas.add(attachment.sha256);
	}
	return shas;
}

export function statusOf(row: MessageRow, outbox: readonly string[] | ReadonlySet<string>): MessageStatus {
	if (row.deliveredAt) return "received";
	if ("has" in outbox) return outbox.has(row.id) ? "queued" : "sent";
	return outbox.includes(row.id) ? "queued" : "sent";
}

/** Newest first; tombstones stay in the store and in this response. */
export function phoneMessageViews(state: PhoneState): MessageView[] {
	const outbox = new Set(state.outbox);
	return Object.values(state.rows)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
		.map((row) => ({ ...row, status: statusOf(row, outbox) }));
}

/**
 * How many live planner messages arrived after `lastSeen`. Own rows, deleted
 * rows and anything at or before the watermark are ignored; a missing or
 * unparseable watermark counts every live planner row. Accepts the compact
 * cache rows the rail keeps as well as full message views.
 */
export function countUnread(
	messages: readonly (Pick<MessageRow, "sender" | "createdAt"> & { deletedAt?: string | null })[],
	lastSeenISO: string | null | undefined,
): number {
	const mark = typeof lastSeenISO === "string" && !Number.isNaN(Date.parse(lastSeenISO))
		? Date.parse(lastSeenISO)
		: Number.NEGATIVE_INFINITY;
	let unread = 0;
	for (const row of messages) {
		if (!row || row.sender !== "planner" || row.deletedAt) continue;
		const at = Date.parse(row.createdAt);
		if (Number.isFinite(at) && at > mark) unread++;
	}
	return unread;
}

/** Build a harness row from a validated upload; the server owns id and stamps. */
export function messageFromUpload(input: MessageUploadInput, now: Date | string): MessageRow {
	const at = iso(now);
	const row: MessageRow = {
		id: typeof input.id === "string" && input.id ? input.id : `msg_${randomUUID().slice(0, 8)}`,
		subjectId: typeof input.subjectId === "string" ? input.subjectId : null,
		topicId: typeof input.topicId === "string" ? input.topicId : null,
		sender: "harness",
		text: typeof input.text === "string" ? input.text : "",
		attachments: Array.isArray(input.attachments) ? [...input.attachments] : [],
		createdAt: at,
		updatedAt: at,
		deliveredAt: null,
		deletedAt: null,
	};
	const reason = validateMessageRow(row);
	if (reason) throw new Error(reason);
	return row;
}
