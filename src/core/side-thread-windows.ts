/**
 * Floating follow-up window layout, persisted per chat in localStorage.
 *
 * This is the pure half only: the shape, the storage key and defensive
 * parse/serialize. Depth and pill helpers live in `core/side-chat.ts`; the
 * geometry that produces frames lives in `components/side-thread-float.ts`.
 * Browser-safe (no node builtins, no DOM access at import time).
 *
 * `ChatRecord.sideChats` stays the source of truth for the threads themselves.
 * This record is only view state: where each window sits, which one has focus,
 * and whether the windows are currently arranged. Anything unrecognized is
 * dropped on read, so a stale layout from another chat or version is harmless.
 */

/** localStorage keys are namespaced per chat: `<prefix><chatId>`. */
export const SIDE_WINDOWS_STORAGE_PREFIX = "lh:side-windows:";

export function sideWindowsStorageKey(chatId: string): string {
	return `${SIDE_WINDOWS_STORAGE_PREFIX}${chatId}`;
}

/** Structurally identical to the components layer's `SideThreadFrame`. Kept
 *  here so a pure core module never has to import from `components/`. */
export interface SideWindowFrame {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface SideWindowEntry {
	frame: SideWindowFrame;
	collapsed: boolean;
}

export interface SideWindowState {
	windows: Record<string, SideWindowEntry>;
	focusedThreadId: string | null;
	arranged: boolean;
	/** Saved before an arrange so the second press can restore the cascade. */
	previousFrames?: Record<string, SideWindowFrame>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseFrame(raw: unknown): SideWindowFrame | null {
	if (!isRecord(raw)) return null;
	const { x, y, width, height } = raw;
	if ([x, y, width, height].some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
	return { x: x as number, y: y as number, width: width as number, height: height as number };
}

/** Read a layout from localStorage's string or from an already-parsed value.
 *  Unknown ids, junk frames and bad focus targets are dropped. Pass the known
 *  thread ids to reject windows whose durable thread no longer exists. */
export function parseSideWindowState(raw: unknown, knownThreadIds?: readonly string[]): SideWindowState | null {
	let value = raw;
	if (typeof value === "string") {
		try { value = JSON.parse(value); } catch { return null; }
	}
	if (!isRecord(value)) return null;
	const allowed = knownThreadIds ? new Set(knownThreadIds) : null;
	const windows: Record<string, SideWindowEntry> = {};
	if (isRecord(value.windows)) {
		for (const [id, rawEntry] of Object.entries(value.windows)) {
			if (!ID_RE.test(id) || (allowed && !allowed.has(id)) || !isRecord(rawEntry)) continue;
			const frame = parseFrame(rawEntry.frame);
			if (!frame) continue;
			windows[id] = { frame, collapsed: rawEntry.collapsed === true };
		}
	}
	const focused = value.focusedThreadId;
	const previousFrames: Record<string, SideWindowFrame> = {};
	if (isRecord(value.previousFrames)) {
		for (const [id, rawFrame] of Object.entries(value.previousFrames)) {
			if (!Object.hasOwn(windows, id)) continue;
			const frame = parseFrame(rawFrame);
			if (frame) previousFrames[id] = frame;
		}
	}
	return {
		windows,
		focusedThreadId: typeof focused === "string" && Object.hasOwn(windows, focused) ? focused : null,
		arranged: value.arranged === true,
		...(Object.keys(previousFrames).length ? { previousFrames } : {}),
	};
}

/** The string written back to localStorage. Defensive on read means a partial
 *  or hand-edited write can never poison the next session. */
export function serializeSideWindowState(state: SideWindowState): string {
	return JSON.stringify(state);
}
