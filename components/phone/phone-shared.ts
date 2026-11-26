/** T99 — browser-safe types shared by the Phone client components. The wire
 *  shapes come from the core barrel (T98); everything here is view-only. */

export type { MessageView } from "@/src/core";

export type SubjectOption = {
	id: string;
	name: string;
	/** A CSS colour (the library stores a hue number as a CSS-ready value). */
	color?: string | number | null;
};

/** The compact cache row the rail reads (T99 contract). */
export type PhoneCacheRow = { id: string; createdAt: string; sender: "planner" | "harness" };

export const PHONE_CACHE_KEY = "lh.phone.cache";
export const PHONE_LAST_SEEN_KEY = "lh.phone.lastSeen";
export const PHONE_EVENT = "phone-messages-changed";

/** A picked image or recorded voice memo, ready to upload with the next send. */
export type DraftAttachment = {
	sha256: string;
	name: string;
	mime: string;
	bytes: number;
	durationSec?: number;
	/** The original blob, appended to the multipart request at send time. */
	file: File;
};
