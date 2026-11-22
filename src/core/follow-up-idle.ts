/**
 * T52 — idle transparency for floating follow-ups only.
 *
 * Pure half: the idle opacity constant, the device-local setting's storage
 * key/event names, defensive parsing of that setting, and the single opacity
 * decision. Browser-safe (no DOM access at import time), so the shell and the
 * node:test suite can share the same logic.
 *
 * General UI state stays on the device: this setting is NOT part of
 * `UserSettings`/`/api/settings`. Docked windows, floating reader/chat windows
 * and every other surface stay at full opacity — only a floating follow-up
 * that is untouched (no hover, no focus, no drag/resize) fades.
 */

/** The idle fade level (0.2) for an untouched floating follow-up. */
export const IDLE_FADE_OPACITY = 0.2;

/** localStorage key for the per-device opt-out ("on"/"false"). */
export const IDLE_FADE_STORAGE_KEY = "lh:followup-idle-fade";

/** Fired when the setting changes so open windows update without a reload. */
export const IDLE_FADE_EVENT = "lh:followup-idle-fade-changed";

/** "false" opts out; null (absent), "on" and any junk default to enabled. */
export function idleFadeEnabled(raw: string | null): boolean {
	return raw !== "false";
}

export interface FollowUpOpacityInput {
	kind: "followup" | "chat" | "reader";
	floating: boolean; enabled: boolean;
	hovering: boolean; focused: boolean; keyboardInside: boolean; dragging: boolean;
}

/** 0.2 only for a floating follow-up that is idle in every respect;
 *  otherwise 1. Being merely unfocused is NOT enough to dim a window. */
export function followUpOpacity(input: FollowUpOpacityInput): number {
	return input.kind === "followup" && input.floating && input.enabled
		&& !input.hovering && !input.focused && !input.keyboardInside && !input.dragging
		? IDLE_FADE_OPACITY : 1;
}
