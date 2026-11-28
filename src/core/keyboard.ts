/**
 * Keyboard shortcuts (shortcut wave, 2026-09-17) — the single source of truth
 * for every app action that has a binding. This module is PURE (no React, no
 * window access at module scope beyond the guarded helpers) so it can render
 * a cheat sheet, match events, and — at the settings milestone — drive a
 * user-editable key map without touching any component.
 *
 * Design (owner-approved plan):
 * - Tab is DEAD: browser tab-focus navigation is abandoned entirely. Tab
 *   does nothing; Shift+Tab alone cycles the thinking level.
 * - Esc is a layered dismiss: topmost popover (each popover stopPropagation's
 *   its own Esc) → dictation stop → abort in-flight turn.
 * - The key map persists overrides in localStorage (`lh:keymap`, overrides
 *   only) merged over DEFAULT_BINDINGS — the settings wave adds the editor.
 *
 * Binding strings are normalized, cross-platform:
 *   "mod+d"    — mod = ⌘ on macOS, Ctrl elsewhere (both are accepted live)
 *   "shift+tab", "alt+arrowdown", "mod+shift+f", "?", "f2", "escape"
 * Order is fixed: mod, alt, shift, then the key.
 */

import type { WorkspaceLayout } from "./workspace.ts";

export type KeyAction =
	| "toggle-dictation"
	| "open-model-picker"
	| "open-search-palette"
	| "cycle-thinking"
	| "toggle-sidebar"
	// T76 — bare Alt chords for the app rail's two primary doors. They sit
	// beside the mod+alt workspace focus chords, which are a different action
	// family and keep their own bindings.
	| "go-today"
	| "go-subjects"
	| "sessions-search"
	| "jump-graph"
	| "new-session"
	| "rename-session"
	| "cheat-sheet"
	| "find"
	| "question-focus"
	| "question-next-row"
	| "question-prev-row"
	| "question-pick-row"
	| "question-submit"
	| "open-settings"
	| "toggle-user-thinking"
	| "toggle-question-thread"
	// T32 — Linux-style window control, owned by the mounted workspace.
	| "ws-snap-left"
	| "ws-snap-right"
	| "ws-maximize"
	| "ws-restore"
	| "ws-col-prev"
	| "ws-col-next"
	// T33 — page the horizontal tiling row one window width (no focused tile
	// required); the mounted workspace scrolls areaRef directly.
	| "ws-scroll-prev"
	| "ws-scroll-next"
	| "ws-focus-1"
	| "ws-focus-2"
	| "ws-focus-3"
	| "ws-focus-4"
	| "ws-focus-5"
	| "ws-focus-6"
	| "ws-focus-7"
	| "ws-focus-8"
	| "ws-focus-9"
	| "ws-close"
	| "ws-toggle-float"
	// T34 — free resize of the focused window (±40 px) and equal-split reset.
	| "ws-grow-width"
	| "ws-shrink-width"
	| "ws-grow-height"
	| "ws-shrink-height"
	| "ws-reset-size"
	// T35 — cycle the active tab of the focused stack. Bare Alt chords, so
	// the typing guard rejects them while a field owns the keypress.
	| "ws-prev-tab"
	| "ws-next-tab"
	// T36 — zoomed-out Activities-style overview. A second ws-maximize press
	// inside the double-tap window toggles the same boolean.
	| "ws-overview"
	// T40 — stack the focused window as a tab onto its distinct predecessor in
	// focus order, and split the active tab back out into its own tile. Both
	// ride mod+alt so they stay safe while a field owns the keypress.
	| "ws-stack"
	| "ws-split-tab"
	// T154 — vertical tiling: move a whole window above/below inside its
	// column (or split into the neighbouring column at the edge), and move
	// focus between the stacked windows of one column. T158-FIX keeps the
	// up/down move chords here; cross-ROW moves ride page-up/page-down so the
	// two gestures are separate and both reachable (see ws-row-move-*).
	| "ws-move-up" | "ws-move-down"
	| "ws-row-move-up" | "ws-row-move-down"
	| "ws-focus-prev-window" | "ws-focus-next-window"
	// FIX D — pane scale/position chords. Alt+= / Alt+- step the focused pane
	// tabbed → quarter → half → full; Alt+Arrow cycles its anchor. The study
	// space claims these in capture phase (handlePaneScaleKeyDown); they stay
	// in the registry so they are rebindable, documented and cheat-sheet rows.
	| "ws-scale-up" | "ws-scale-down"
	| "ws-pane-move-left" | "ws-pane-move-right"
	| "ws-pane-move-up" | "ws-pane-move-down"
	// T139 — the Workspace study space mirrors the subject-chat workspace
	// shortcuts: create a chat/note tile from anywhere on the page.
	| "ws-new-chat"
	| "ws-new-note";

/** Where the cheat sheet groups an action (display only — dispatch is
 *  global; a seam that isn't mounted simply no-ops). */
export type KeyScope = "global" | "chat" | "graph" | "workspace";

export interface KeyActionDef {
	id: KeyAction;
	/** Cheat-sheet label. */
	label: string;
	scope: KeyScope;
	binding: string;
	/** Display-only (cheat sheet) — contextual keys a SURFACE owns (the
	 *  question dock's row machine); never dispatched from the registry,
	 *  so they can't leak to pages where the surface isn't mounted. */
	displayOnly?: boolean;
	/** Explicit opt-in for the typing guard. A workspace action whose DEFAULT
	 *  or a user REBIND uses `mod+shift+` / `alt+` may be fired from a note
	 *  field when it is marked here; otherwise the generic `mod+alt+` rule
	 *  still applies (see `isTypingSafeWorkspaceBinding`). */
	typingSafe?: boolean;
}

export const KEYBOARD_ACTIONS: readonly KeyActionDef[] = [
	{ id: "toggle-dictation", label: "Toggle dictation", scope: "global", binding: "mod+d" },
	{ id: "open-settings", label: "Open settings", scope: "global", binding: "mod+," },
	{ id: "open-model-picker", label: "Model selector", scope: "global", binding: "mod+shift+k" },
	{ id: "open-search-palette", label: "Search and ask", scope: "global", binding: "mod+k" },
	{ id: "cycle-thinking", label: "Cycle thinking level", scope: "global", binding: "shift+tab" },
	{ id: "toggle-sidebar", label: "Toggle sessions sidebar", scope: "global", binding: "mod+b" },
	{ id: "go-today", label: "Go to Today", scope: "global", binding: "alt+1" },
	{ id: "go-subjects", label: "Go to Subjects", scope: "global", binding: "alt+2" },
	{ id: "sessions-search", label: "Search sessions", scope: "global", binding: "mod+shift+f" },
	// (The Alt+↑/↓/↵ session cycle was RETIRED, owner 2026-10-10: barely
	// used, felt laggy. Session navigation lives IN the search now — ↑/↓
	// walk the filtered list, Enter opens (first match when nothing
	// walked) — see sidebar.tsx's search input.)
	{ id: "jump-graph", label: "Graph view", scope: "global", binding: "mod+g" },
	{ id: "new-session", label: "New session", scope: "global", binding: "mod+n" },
	{ id: "rename-session", label: "Rename session", scope: "chat", binding: "f2" },
	{ id: "toggle-user-thinking", label: "Toggle all your thinking", scope: "chat", binding: "mod+t" },
	{ id: "toggle-question-thread", label: "Question · ask for a nudge (side thread)", scope: "chat", binding: "mod+j" },
	// Mod+F is surface-scoped: graph node search and session text Find share
	// one action/binding. Only the currently mounted surface listens.
	{ id: "find", label: "Find", scope: "global", binding: "mod+f" },
	{ id: "cheat-sheet", label: "Shortcut cheat sheet", scope: "global", binding: "?" },
	// The question dock's row machine (wave B) — displayOnly: the dock owns
	// the keys while a question is expanded; the registry never dispatches
	// them, so bare arrows stay free everywhere else.
	{ id: "question-focus", label: "Question · focus thinking ↔ rows", scope: "chat", binding: "tab", displayOnly: true },
	// (The model-menu entries — "walk results" ↑/↓, "pick result" ↵ — were
	// REMOVED, owner 2026-10-10: obvious in-field menu navigation, never
	// dispatched, never rebindable — not settings material. The menu's own
	// arrow machine (menu-shell.tsx) is unchanged.)
	{ id: "question-next-row", label: "Question · next row", scope: "chat", binding: "arrowdown", displayOnly: true },
	{ id: "question-prev-row", label: "Question · previous row", scope: "chat", binding: "arrowup", displayOnly: true },
	{ id: "question-pick-row", label: "Question · pick row", scope: "chat", binding: "space", displayOnly: true },
	{ id: "question-submit", label: "Question · submit", scope: "chat", binding: "enter", displayOnly: true },
	// T32 — Windows steals Win+Arrow, so the defaults ride mod+alt (mod matches
	// Ctrl AND Meta, letting Super/⌘ variants pass through unchanged). The
	// mounted workspace is the only surface that answers these events.
	{ id: "ws-snap-left", label: "Snap window left", scope: "workspace", binding: "mod+alt+arrowleft" },
	{ id: "ws-snap-right", label: "Snap window right", scope: "workspace", binding: "mod+alt+arrowright" },
	{ id: "ws-maximize", label: "Maximize window", scope: "workspace", binding: "mod+alt+arrowup" },
	{ id: "ws-restore", label: "Restore layout", scope: "workspace", binding: "mod+alt+arrowdown" },
	{ id: "ws-col-prev", label: "Move to previous column", scope: "workspace", binding: "mod+alt+shift+arrowleft" },
	{ id: "ws-col-next", label: "Move to next column", scope: "workspace", binding: "mod+alt+shift+arrowright" },
	{ id: "ws-scroll-prev", label: "Scroll row left", scope: "workspace", binding: "mod+alt+pageup", typingSafe: true },
	{ id: "ws-scroll-next", label: "Scroll row right", scope: "workspace", binding: "mod+alt+pagedown", typingSafe: true },
	{ id: "ws-focus-1", label: "Focus window 1", scope: "workspace", binding: "mod+alt+1" },
	{ id: "ws-focus-2", label: "Focus window 2", scope: "workspace", binding: "mod+alt+2" },
	{ id: "ws-focus-3", label: "Focus window 3", scope: "workspace", binding: "mod+alt+3" },
	{ id: "ws-focus-4", label: "Focus window 4", scope: "workspace", binding: "mod+alt+4" },
	{ id: "ws-focus-5", label: "Focus window 5", scope: "workspace", binding: "mod+alt+5" },
	{ id: "ws-focus-6", label: "Focus window 6", scope: "workspace", binding: "mod+alt+6" },
	{ id: "ws-focus-7", label: "Focus window 7", scope: "workspace", binding: "mod+alt+7" },
	{ id: "ws-focus-8", label: "Focus window 8", scope: "workspace", binding: "mod+alt+8" },
	{ id: "ws-focus-9", label: "Focus window 9", scope: "workspace", binding: "mod+alt+9" },
	{ id: "ws-close", label: "Close window", scope: "workspace", binding: "mod+alt+w" },
	{ id: "ws-toggle-float", label: "Float / dock window", scope: "workspace", binding: "mod+alt+f" },
	// T34 — same Workspace group, same help/settings treatment as 02. Windows
	// steals Win+Arrow but leaves mod+alt+=/- free (Shift stays explicit).
	{ id: "ws-grow-width", label: "Grow window width", scope: "workspace", binding: "mod+alt+equal" },
	{ id: "ws-shrink-width", label: "Shrink window width", scope: "workspace", binding: "mod+alt+minus" },
	{ id: "ws-grow-height", label: "Grow window height", scope: "workspace", binding: "mod+alt+shift+equal" },
	{ id: "ws-shrink-height", label: "Shrink window height", scope: "workspace", binding: "mod+alt+shift+minus" },
	{ id: "ws-reset-size", label: "Reset window sizes", scope: "workspace", binding: "mod+alt+0" },
	// T35 — browser-style stack cycling. "[" / "]" are written canonically as
	// bracketleft/bracketright (matching KeyboardEvent.code); actionForBinding
	// accepts the printed-character aliases too.
	{ id: "ws-prev-tab", label: "Previous tab in stack", scope: "workspace", binding: "alt+bracketleft" },
	{ id: "ws-next-tab", label: "Next tab in stack", scope: "workspace", binding: "alt+bracketright" },
	// T36 — the overview chord (and the matching toolbar button) toggle one
	// boolean. mod+alt stays typing-safe; double-↑ is handled by the mounted
	// workspace on the ws-maximize event, with this binding as its reset key.
	{ id: "ws-overview", label: "Toggle window overview", scope: "workspace", binding: "mod+alt+o" },
	// T40 — stack/split the focused window. mod matches Ctrl AND Meta, and the
	// mod+alt+ prefix keeps both chords typing-safe (isTypingSafeWorkspaceBinding).
	// T154 — in the study space `ws-stack` now makes a VERTICAL split below the
	// previous window; `ws-split-tab` keeps the tab behaviour.
	{ id: "ws-stack", label: "Stack window below previous window", scope: "workspace", binding: "mod+alt+s" },
	{ id: "ws-split-tab", label: "Split active tab into its own tile", scope: "workspace", binding: "mod+alt+shift+s" },
	// T154 — Ctrl+Shift+↑/↓ move a whole window WITHIN its column; the v2
	// grid's cross-ROW move now rides Ctrl+Shift+PgUp/PgDn, so the capture
	// layer no longer hijacks these chords (see FIX D, item 2).
	// mod matches Ctrl (and Meta on macOS) so the physical chord is
	// Ctrl+Shift+Arrow on Windows/Linux.
	{ id: "ws-move-up", label: "Move window up", scope: "workspace", binding: "mod+shift+arrowup", typingSafe: true },
	{ id: "ws-move-down", label: "Move window down", scope: "workspace", binding: "mod+shift+arrowdown", typingSafe: true },
	{ id: "ws-row-move-up", label: "Move window to previous row", scope: "workspace", binding: "mod+shift+pageup", typingSafe: true },
	{ id: "ws-row-move-down", label: "Move window to next row", scope: "workspace", binding: "mod+shift+pagedown", typingSafe: true },
	// Alt+↑/↓ used to walk stacked windows. FIX D hands the bare Alt+Arrow
	// family to pane positioning, so stacked-window focus moves to
	// Alt+Shift+↑/↓ (the gallery's legacy cards read these bindings live).
	{ id: "ws-focus-prev-window", label: "Focus window above", scope: "workspace", binding: "alt+shift+arrowup" },
	{ id: "ws-focus-next-window", label: "Focus window below", scope: "workspace", binding: "alt+shift+arrowdown" },
	// FIX D — pane scale/position. eventBinding maps the physical Equal/Minus
	// keys (and numpad +/-) to `equal`/`minus`, so Alt+= / Alt+- are written
	// `alt+equal` / `alt+minus`. They never collide with browser zoom (Ctrl+=)
	// or the resize chords below (mod+alt+equal/minus).
	{ id: "ws-scale-up", label: "Larger pane", scope: "workspace", binding: "alt+equal", typingSafe: true },
	{ id: "ws-scale-down", label: "Smaller pane", scope: "workspace", binding: "alt+minus", typingSafe: true },
	{ id: "ws-pane-move-left", label: "Move pane left", scope: "workspace", binding: "alt+arrowleft", typingSafe: true },
	{ id: "ws-pane-move-right", label: "Move pane right", scope: "workspace", binding: "alt+arrowright", typingSafe: true },
	{ id: "ws-pane-move-up", label: "Move pane up", scope: "workspace", binding: "alt+arrowup", typingSafe: true },
	{ id: "ws-pane-move-down", label: "Move pane down", scope: "workspace", binding: "alt+arrowdown", typingSafe: true },
	// T139 — the study space's tile-creation chords. mod+alt keeps both
	// typing-safe, and the labels are the cheat-sheet names (registry-driven).
	{ id: "ws-new-chat", label: "New chat tile", scope: "workspace", binding: "mod+alt+n" },
	{ id: "ws-new-note", label: "New note tile", scope: "workspace", binding: "mod+shift+n" },
];

export type KeymapAction = KeyAction | `plugin:${string}:${string}`;
export type KeymapOverrides = Partial<Record<KeymapAction, string>>;
export const KEYMAP_CHANGED_EVENT = "lh:keymap-changed";
const STORAGE_KEY = "lh:keymap";

/** localStorage overrides ({actionId: binding}) — read once per module
 *  instance; the settings editor will write this key. Guarded: SSR and a
 *  corrupt/absent store both fall back to defaults. */
export function loadOverrides(): KeymapOverrides {
	if (typeof window === "undefined") return {};
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as KeymapOverrides;
		if (parsed && typeof parsed === "object") return parsed;
	} catch {
		/* corrupt store = defaults */
	}
	return {};
}

/** Write the full overrides map ({actionId: binding}) — the settings
 *  editor's rebind/reset persistence. Guarded: SSR no-ops. An empty
 *  map clears the store entirely (all-defaults). */
export function saveOverrides(overrides: KeymapOverrides): void {
	if (typeof window === "undefined") return;
	try {
		if (Object.keys(overrides).length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
		else window.localStorage.removeItem(STORAGE_KEY);
	} catch {
		/* storage unavailable = overrides don't persist, defaults keep working */
	}
	window.dispatchEvent?.(new window.Event(KEYMAP_CHANGED_EVENT));
}

/** The live key map: defaults with user overrides applied. */
export function effectiveKeymap(): Map<string, KeyAction> {
	const overrides = loadOverrides();
	const map = new Map<string, KeyAction>();
	for (const def of KEYBOARD_ACTIONS) {
		if (def.displayOnly) continue; // surface-owned, never dispatched
		const binding = overrides[def.id] ?? def.binding;
		if (typeof binding === "string" && binding) map.set(binding, def.id);
	}
	return map;
}

/** Printed-character aliases for the bracket keys. A test (or a user rebind)
 *  may spell the T35 chords "alt+[" / "alt+]"; the canonical registry form is
 *  "alt+bracketleft" / "alt+bracketright" from KeyboardEvent.code. */
function canonicalBinding(binding: string): string {
	return binding.replace(/(^|\+)([[\]])/g, (_whole, separator: string, key: string) =>
		`${separator}${key === "[" ? "bracketleft" : "bracketright"}`);
}

/** Which action a normalized binding fires, if any (override-aware). */
export function actionForBinding(binding: string): KeyAction | undefined {
	return effectiveKeymap().get(canonicalBinding(binding));
}

/** The typing guard for workspace chords. The historical rule (mod+alt) is
 *  kept as the default, but an action explicitly marked `typingSafe` may also
 *  fire from a note field — e.g. the FIX D pane chords bound `alt+equal` /
 *  `alt+minus` / `alt+arrow*`, and T154's `mod+shift+arrow` window moves. The
 *  action id is taken from the live map, so a REBIND inherits its action's
 *  opt-in instead of silently dying in a text field. T35's bare
 *  `alt+bracketleft` / `alt+bracketright` stay rejected (not marked safe). */
export function isTypingSafeWorkspaceBinding(binding: string, action?: KeyAction): boolean {
	if (action && KEYBOARD_ACTIONS.some((def) => def.id === action && def.typingSafe)) return true;
	return /^mod\+alt\+/.test(binding);
}

/** Resolve a workspace chord with the typing guard applied. Pure — the caller
 *  supplies `typing` from `isTypingSurface`. Returns null for a guarded chord
 *  or whenever the binding belongs to a non-workspace action. */
export function workspaceActionForBinding(binding: string, typing: boolean): KeyAction | null {
	const action = actionForBinding(binding);
	if (!action?.startsWith("ws-")) return null;
	if (typing && !isTypingSafeWorkspaceBinding(binding, action)) return null;
	return action;
}

/** Core-registry conflicts for a candidate rebind, override-aware and ignoring
 *  the action being changed (and display-only rows, which a surface owns).
 *  The Settings editor uses this so a new binding cannot silently shadow
 *  another action — the same rule the study-space gallery already applies. */
export function keyActionConflicts(
	binding: string,
	ignore?: KeyAction,
	overrides: KeymapOverrides = loadOverrides(),
): KeyAction[] {
	const normalized = canonicalBinding(binding);
	return KEYBOARD_ACTIONS
		// Tab is intercepted before registry dispatch (the dispatcher's own
		// Shift+Tab branch), so `cycle-thinking` cannot be shadowed by a
		// rebind through this map — its binding is display-only in practice.
		.filter((def) => !def.displayOnly && def.id !== ignore && def.id !== "cycle-thinking"
			&& normalized === canonicalBinding(overrides[def.id] ?? def.binding))
		.map((def) => def.id);
}

/** The effective (override-aware) binding for one action — display use. */
export function bindingForAction(id: KeyAction): string {
	const overrides = loadOverrides();
	const def = KEYBOARD_ACTIONS.find((a) => a.id === id);
	if (!def) return "";
	return overrides[id] ?? def.binding;
}

/**
 * Normalize a KeyboardEvent to a canonical binding string. Rules:
 * - mod matches BOTH meta (⌘) and ctrl — Ctrl+K works on a Mac keyboard too.
 * - a printable key ("?") bakes its shift in: "shift+/?" collapses to "?".
 * - with mod or alt held, a single non-ASCII character falls back to its
 *   physical A–Z/comma position (Russian Ctrl+"л" → mod+k). ASCII characters
 *   keep following `key`, including AZERTY/Dvorak mappings.
 */
export function eventBinding(e: KeyboardEvent): string {
	const mod = e.metaKey || e.ctrlKey;
	// A bare printable key bakes its shift into the character ("?" not
	// "shift+/"), so it returns alone. With a real modifier riding along,
	// shift is explicit (⌘⇧F = "mod+shift+f"); non-printable keys (Tab,
	// arrows) always keep their shift (Shift+Tab = "shift+tab").
	if (e.key.length === 1 && !mod && !e.altKey) return e.key.toLowerCase();
	const mods: string[] = [];
	if (mod) mods.push("mod");
	if (e.altKey) mods.push("alt");
	if (e.shiftKey) mods.push("shift");
	return [...mods, modifiedKey(e)].join("+");
}

/** The key part of a modified binding. A non-ASCII `key` (the layout's own
 *  letter, or an ⌥/AltGr-shifted digit) falls back to `code` — KeyK → "k",
 *  Comma → ",", Digit1/Numpad1 → "1" — the only keys the registry binds by
 *  character. Without the digit fallback, ⌘⌥1 on macOS produces `key: "¡"`
 *  with `code: "Digit1"` and never matches `mod+alt+1`. T34 adds the physical
 *  Equal/NumpadAdd → "equal" and Minus/NumpadSubtract → "minus" pair; Shift is
 *  carried by the modifier list, never baked into these key names. */
function modifiedKey(e: KeyboardEvent): string {
	// The character is ambiguous for these keys: Shift+= reports "+", and
	// numpad keys report "+" / "-" with their own codes. The physical key is
	// the stable binding identity; no other code is consulted here.
	if (e.code === "Equal" || e.code === "NumpadAdd") return "equal";
	if (e.code === "Minus" || e.code === "NumpadSubtract") return "minus";
	// T35: Alt+] reports `key: "]"` on US and a layout-specific character
	// elsewhere; the physical code is the stable binding identity.
	if (e.code === "BracketLeft") return "bracketleft";
	if (e.code === "BracketRight") return "bracketright";
	const key = e.key.toLowerCase();
	// Inspect the reported character: lowercasing can expand it (İ → i̇).
	if (e.key.length !== 1 || e.key <= "\x7f" || !(e.metaKey || e.ctrlKey || e.altKey)) return key;
	if (e.code === "Comma") return ",";
	// Digits only fall back under Alt/Option (⌘⌥1 → "¡", AltGr layouts): plain
	// Ctrl+é on a layout whose Digit2 types "é" keeps its own meaning.
	const digit = e.altKey ? /^(?:Digit|Numpad)([0-9])$/.exec(e.code) : null;
	if (digit) return digit[1]!;
	const letter = /^Key([A-Z])$/.exec(e.code);
	return letter?.[1] ? letter[1].toLowerCase() : key;
}

/** The window event name a registry action dispatches/answers on —
 *  the ONE spelling shared by the dispatcher (keyboard-shortcuts) and
 *  every surface listener. Born from the ⌘B bug (owner interlude
 *  2026-09-25): the sidebar listened on the pre-convention name
 *  "lh:toggle-sidebar" while the dispatcher sent "lh:kbd-toggle-sidebar",
 *  so ⌘B silently did nothing. With both sides composing through this
 *  helper the mismatch is structurally impossible.
 */
export function kbdEventForAction(action: KeyAction): string {
	return `lh:kbd-${action}`;
}

/** True when the element is a typing surface (input, textarea, select or a
 *  contentEditable). Shared by the keyboard guard and T42's hover focus, so
 *  a caret in a text field is never stolen or interrupted. */
export function isTypingElement(target: Element | null): boolean {
	if (!target) return false;
	const element = target as HTMLElement;
	const tag = element.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return element.isContentEditable;
}

/** True when the event lands in a typing surface (input, textarea, or a
 *  contentEditable). In one, only mod/alt combos (and Tab, which types
 *  nothing) may fire — bare keys belong to the field (typing, caret). */
export function isTypingSurface(e: KeyboardEvent): boolean {
	return isTypingElement(e.target as Element | null);
}

/** macOS styling for binding display ("⌘D", "⇧⇥", "⌥↑"). */
export const IS_MAC =
	typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);

const MOD_GLYPH = IS_MAC ? "⌘" : "Ctrl+";
const ALT_GLYPH = IS_MAC ? "⌥" : "Alt+";
const SHIFT_GLYPH = IS_MAC ? "⇧" : "Shift+";

const KEY_GLYPH: Record<string, string> = {
	arrowup: "↑",
	arrowdown: "↓",
	arrowleft: "←",
	arrowright: "→",
	enter: "↵",
	tab: "⇥",
	escape: "Esc",
	space: "Space",
	" ": "Space",
	// T34: these bind by name (eventBinding's physical-key fallback) but read
	// as their printed characters in the cheat sheet and Settings.
	equal: "=",
	minus: "-",
	bracketleft: "[",
	bracketright: "]",
};

/** Format a binding for display: "mod+shift+f" → "⌘⇧F". */
export function formatBinding(binding: string): string {
	const parts = binding.split("+");
	const key = parts.pop()!; // last part is always the key
	const glyphs: string[] = [];
	for (const part of parts) {
		if (part === "mod") glyphs.push(MOD_GLYPH);
		else if (part === "alt") glyphs.push(ALT_GLYPH);
		else if (part === "shift") glyphs.push(SHIFT_GLYPH);
	}
	const keyGlyph = KEY_GLYPH[key] ?? key.toUpperCase();
	return glyphs.join("") + keyGlyph;
}

/** ONE keycap glyph from the same vocabulary `formatBinding` uses, so the
 *  gallery's individual <kbd> badges and the cheat sheet's combined binding
 *  never disagree (e.g. "arrowleft" → "←", "bracketleft" → "["). */
export function formatKeycap(part: string): string {
	if (part === "mod") return MOD_GLYPH.replace(/\+$/, "");
	if (part === "alt") return ALT_GLYPH.replace(/\+$/, "");
	if (part === "shift") return SHIFT_GLYPH.replace(/\+$/, "");
	return KEY_GLYPH[part] ?? part.toUpperCase();
}

/** 1-based focus order for `ws-focus-N`: docked slots left→right, top→bottom
 *  with each stack's active tab first, then floating windows in zOrder (or
 *  the floating record's key order when no zOrder exists). Pure. */
export function workspaceFocusOrder(layout: WorkspaceLayout): string[] {
	const order: string[] = [];
	const seen = new Set<string>();
	const push = (id: string) => {
		if (seen.has(id)) return;
		seen.add(id);
		order.push(id);
	};
	for (const column of layout.columns) {
		const slots = column.slots ?? column.windows.map((id) => [id]);
		for (const slot of slots) {
			if (layout.focusedId && slot.includes(layout.focusedId)) push(layout.focusedId);
			for (const id of slot) push(id);
		}
	}
	const floatingIds = layout.zOrder?.length ? layout.zOrder : Object.keys(layout.floating);
	for (const id of floatingIds) if (id in layout.floating) push(id);
	return order;
}
