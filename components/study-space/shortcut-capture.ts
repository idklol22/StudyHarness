/**
 * T158 review fix 2 — the ONE flag shared by the gallery's "Change" recorder
 * and the study-space capture-phase key handler. Both listen on `window` in
 * capture phase; the shell registered first, so it would otherwise claim a
 * chord (e.g. Ctrl+Alt+F toggling fullscreen) before the gallery can
 * stopPropagation. While recording, the shell ignores every claimed chord and
 * the gallery owns the event outright.
 *
 * Deliberately a tiny module (not React state): the shell reads it at event
 * time without re-registering its listener on every keystroke.
 */

let recording = false;

export function setShortcutRecording(active: boolean): void {
	recording = active;
}

export function isShortcutRecording(): boolean {
	return recording;
}
