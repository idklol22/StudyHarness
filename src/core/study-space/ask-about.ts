/**
 * 02-T129 — the cross-tile "ask about this" event. The definitions live here
 * (moved out of `tile-content.ts`, where 01-T128 first introduced them) so
 * there is ONE owner of the event vocabulary; the study-space barrel
 * re-exports this module and the shell/tile consumers import it from the
 * single `@/src/core` barrel. Pure: no React, DOM or IO.
 */
import { validPage } from "./tile-content.ts";

/** The window event a passage selection dispatches to the connected shell. */
export const ASK_ABOUT_EVENT = "lh:study-space-ask-about";

/** Payload of `ASK_ABOUT_EVENT`. `draftRef` is built from `fileId` and `page`. */
export interface AskAboutDetail {
	text: string;
	subjectId: string;
	fileId?: string;
	page?: number;
}

/** Validate an untrusted event payload; trim its text, drop malformed extras. */
export function parseAskAboutDetail(value: unknown): AskAboutDetail | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	if (typeof input.subjectId !== "string" || input.subjectId.trim().length === 0) return null;
	if (typeof input.text !== "string") return null;
	const text = input.text.trim();
	if (text.length < 1 || text.length > 4000) return null;
	const detail: AskAboutDetail = { text, subjectId: input.subjectId.trim() };
	if (typeof input.fileId === "string" && input.fileId.trim().length > 0) detail.fileId = input.fileId;
	const page = validPage(input.page);
	if (page !== null) detail.page = page;
	return detail;
}
