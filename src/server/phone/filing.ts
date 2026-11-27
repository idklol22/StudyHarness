/**
 * Filing subject-tagged phone messages into the Study library (T132). All
 * decisions (what is media, its name, the note body, the library insertion)
 * live in core/phone/filing.ts; this module is the IO composition: read the
 * attachment bytes from the phone file store, hand them to the Study service
 * and log anything that goes wrong. Filing is best-effort — a bad attachment
 * or a failing store never breaks hub sync or sending.
 */
import fs from "node:fs";
import path from "node:path";
import { sha256Of } from "../../store/study.ts";
import {
	checkScope,
	type Library,
	type Material,
	type StudyScope,
} from "../../core/study/model.ts";
import {
	filedMediaName,
	phoneMediaType,
	phoneNoteMarkdown,
	phoneNoteName,
} from "../../core/phone/filing.ts";
import type { PhoneMediaInput } from "../study.ts";
import type { MessageRow } from "../../core/phone/messages.ts";

/** The slice of the Study service filing needs (easy to fake in tests). */
export interface FilingStudy {
	library(): Library;
	addPhoneMedia(input: PhoneMediaInput): Promise<{ material: Material; created: boolean; alreadyStored: boolean }>;
	addMaterial(input: { bytes: Uint8Array; fileName: string; scope: StudyScope }): Promise<{ material: Material; created: boolean }>;
}

export interface PhoneFilingDeps {
	study: FilingStudy;
	/** <data>/planner/message-files — attachment bytes, one file per sha256. */
	filesDir: string;
	now?: () => Date;
	/** Best-effort logging; defaults to console.warn. */
	log?: (message: string) => void;
}

export interface PhoneFilingResult {
	/** Messages that were processed (at least one material added). */
	filed: number;
	/** Messages skipped (no subject, removed subject, deleted or already filed). */
	skipped: number;
	/** Attachments that could not be filed (missing bytes, hash mismatch, unsupported type). */
	badAttachments: number;
}

const emptyResult = (): PhoneFilingResult => ({ filed: 0, skipped: 0, badAttachments: 0 });

const stampOf = (row: MessageRow): string => row.createdAt || row.updatedAt;

/**
 * File every subject-tagged row that has not been filed yet. Never throws:
 * each row and the overall pass are wrapped so a storage failure is logged
 * and the caller (sync or send) carries on. Rows run oldest first so that the
 * first message wins the sha dedupe (its sentAt/durationSec are kept).
 */
export async function filePhoneMessages(
	rows: readonly MessageRow[],
	deps: PhoneFilingDeps,
): Promise<PhoneFilingResult> {
	const result = emptyResult();
	const log = deps.log ?? ((message: string) => console.warn(`[phone-filing] ${message}`));
	try {
		let lib: Library;
		try { lib = deps.study.library(); }
		catch (error) { log(`Could not read the study library: ${String(error)}`); return result; }

		const ordered = rows
			.filter((row) => row && typeof row.subjectId === "string" && row.subjectId && !row.deletedAt)
			.slice()
			.sort((a, b) => stampOf(a).localeCompare(stampOf(b)) || a.id.localeCompare(b.id));

		for (const row of ordered) {
			// A message already represented by a material is done (including a later retry
			// after a restart): its media materials carry its id in `phone.messageId`.
			if (lib.materials.some((m) => m.phone?.messageId === row.id)) { result.skipped++; continue; }

			const scope: StudyScope = { subjectId: row.subjectId! };
			try { checkScope(lib, scope); }
			catch (error) { log(`Skipping message ${row.id}: ${String(error)}`); result.skipped++; continue; }

			const sentAt = stampOf(row);
			const noteName = phoneNoteName(sentAt);
			const noteBody = phoneNoteMarkdown(row);
			const noteHash = sha256Of(Buffer.from(noteBody, "utf8"));
			const noteFiled = lib.materials.some((m) => m.scope.subjectId === scope.subjectId && m.fileName === noteName && m.sha256 === noteHash);
			let touched = false;

			for (const attachment of row.attachments ?? []) {
				const type = phoneMediaType(attachment.name, attachment.mime);
				if (!type) { result.badAttachments++; continue; }
				try {
					const file = path.join(deps.filesDir, attachment.sha256);
					const bytes = new Uint8Array(fs.readFileSync(file));
					if (!bytes.length || sha256Of(bytes) !== attachment.sha256) throw new Error("attachment missing or hash mismatch");
					const fileName = filedMediaName(attachment.name, sentAt, type);
					const filed = await deps.study.addPhoneMedia({
						bytes,
						fileName,
						scope,
						mime: attachment.mime,
						...(type === "audio" && row.text.trim() ? { transcript: row.text } : {}),
						...(typeof attachment.durationSec === "number" ? { durationSec: attachment.durationSec } : {}),
						messageId: row.id,
						sentAt,
					});
					// Refresh from the service: a later row must see thesha just filed.
					lib = deps.study.library();
					touched = touched || filed.created;
				} catch (error) {
					result.badAttachments++;
					log(`Skipping attachment ${attachment.sha256} of message ${row.id}: ${String(error)}`);
				}
			}

			if (!noteFiled) {
				try {
					await deps.study.addMaterial({ bytes: Buffer.from(noteBody, "utf8"), fileName: noteName, scope });
					lib = deps.study.library();
					touched = true;
				} catch (error) {
					log(`Could not file the note for message ${row.id}: ${String(error)}`);
				}
			}
			if (touched) result.filed++;
		}
	} catch (error) {
		// Filing is best-effort no matter how a dependency misbehaves.
		log(`Phone filing pass failed: ${String(error)}`);
	}
	return result;
}
