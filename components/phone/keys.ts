/**
 * T99 — the device-local phone cache contract shared by the thread screen and
 * the app rail. Kept in one module so the writer (phone-screen) and the reader
 * (app-rail) can never disagree on a key or an event name.
 */

export const PHONE_CACHE_KEY = "lh.phone.cache";
export const PHONE_LAST_SEEN_KEY = "lh.phone.lastSeen";
export const PHONE_EVENT = "phone-messages-changed";

/** The compact row written to `lh.phone.cache` — enough to count unread mail. */
export type PhoneCacheRow = {
	id: string;
	createdAt: string;
	sender: "planner" | "harness";
};

export type PhoneChangedDetail = {
	messages: readonly {
		id: string;
		createdAt: string;
		sender: "planner" | "harness";
		deletedAt?: string | null;
	}[];
};

/** Best-effort read of the compact cache; never throws on corrupt storage. */
export function readPhoneCache(): PhoneCacheRow[] {
	try {
		const raw = window.localStorage.getItem(PHONE_CACHE_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed) ? parsed as PhoneCacheRow[] : [];
	} catch {
		return [];
	}
}

/** Best-effort read of the unread watermark. */
export function readPhoneLastSeen(): string | null {
	try {
		return window.localStorage.getItem(PHONE_LAST_SEEN_KEY);
	} catch {
		return null;
	}
}

/** Publish the latest poll to every listener (the rail badge in particular). */
export function emitPhoneMessagesChanged(messages: PhoneChangedDetail["messages"]): void {
	window.dispatchEvent(new CustomEvent<PhoneChangedDetail>(PHONE_EVENT, { detail: { messages } }));
}
