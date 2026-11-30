/**
 * T181 review — one shared signal for the keys the Dino game claims.
 *
 * The game's own window capture listener registers after StudySpace's, so it
 * cannot win a keydown that an earlier capture listener stops. Publishing an
 * ownership flag on <body> lets every global dispatcher (StudySpace's capture
 * guard, the shortcut registry and the plugin fallback) step aside for the
 * plain game keys while the widget is focused or hovered. Modified chords are
 * never claimed: they still belong to the global registry.
 */

const OWNER_ATTRIBUTE = "data-lh-key-owner";
const DINO_OWNER = "dino";

type KeyLike = {
	key?: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
};

/** The one set of unmodified keys the game claims. */
export function dinoGameKey(key: string): boolean {
	return key === " " || key === "Spacebar" || key === "ArrowUp" || key === "ArrowDown" || key === "Enter";
}

/** True when a global handler must leave this key to the focused Dino tile. */
export function dinoOwnsKeyEvent(event: KeyLike): boolean {
	if (typeof event.key !== "string" || !dinoGameKey(event.key)) return false;
	if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
	return typeof document !== "undefined" && !!document.body
		&& document.body.getAttribute(OWNER_ATTRIBUTE) === DINO_OWNER;
}

/** Set/clear the signal from the widget's focus and hover handlers. */
export function setDinoKeyOwner(owned: boolean): void {
	if (typeof document === "undefined" || !document.body) return;
	if (owned) document.body.setAttribute(OWNER_ATTRIBUTE, DINO_OWNER);
	else if (document.body.getAttribute(OWNER_ATTRIBUTE) === DINO_OWNER) document.body.removeAttribute(OWNER_ATTRIBUTE);
}
