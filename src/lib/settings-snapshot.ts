/**
 * 01-T169 review fix 4 — a 200 `{settings: null}` is "no update", not a reset.
 *
 * GET /api/settings answers null on first boot and on file-access errors.
 * When a snapshot exists, a configured user must keep the saved UI state
 * (theme, setup state, Today slots) even if the backend hiccups. Only an
 * explicit client-side clear may drop it. Kept pure so the rule is testable.
 */
export interface SettingsUpdate<T> {
	/** Whether the caller should write the snapshot and update local state. */
	update: boolean;
	/** The value to keep (the saved one when the response was null). */
	value: T | null;
}

export function mergeSettingsResponse<T>(
	response: T | null | undefined,
	saved: T | null,
): SettingsUpdate<T> {
	if (response == null && saved != null) return { update: false, value: saved };
	return { update: true, value: response ?? null };
}
