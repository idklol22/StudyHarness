/**
 * FIX D — the ONE flag shared by the gallery's "Change" recorder and the
 * study-space capture-phase key handler. Both listen on `window` in capture
 * phase; the shell registered first, so it would otherwise claim a chord
 * (e.g. Ctrl+Alt+F toggling fullscreen) before the gallery can
 * stopPropagation. While recording, the shell ignores every claimed chord and
 * the gallery owns the event outright.
 *
 * The flag is now OWNER-TRACKED instead of a single module boolean: a stale
 * `false` from one recorder can no longer un-mute the shell while another
 * recorder is active, and unmounting a recorder always releases its claim.
 * The legacy two-argument-free API is kept for callers/tests that have no
 * owner token.
 */

const owners = new Set<symbol>();
const LEGACY_OWNER = Symbol("legacy-shortcut-recording");

export function setShortcutRecording(active: boolean, owner?: symbol): void {
	const token = owner ?? LEGACY_OWNER;
	if (active) owners.add(token);
	else owners.delete(token);
}

export function isShortcutRecording(): boolean {
	return owners.size > 0;
}

/** A per-instance handle for one recorder. Release on unmount so a stale
 *  module flag can never suppress (or un-suppress) chords after teardown. */
export function createShortcutRecording() {
	const token = Symbol("shortcut-recorder");
	let released = false;
	return {
		set(active: boolean): void {
			if (!released) setShortcutRecording(active, token);
		},
		isActive(): boolean {
			return !released && owners.has(token);
		},
		release(): void {
			if (released) return;
			released = true;
			owners.delete(token);
		},
	};
}

export type ShortcutRecording = ReturnType<typeof createShortcutRecording>;
