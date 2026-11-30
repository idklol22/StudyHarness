/**
 * FIX SHORTCUTS — the single canonical map for Workspace shortcuts.
 *
 * One chord, one job. Bindings are grouped by intent (merge, split, move,
 * resize, presets, lifecycle) so a learner can predict what a key will do:
 *
 *   Alt+M                 merge focused into nearest  (only merge shortcut)
 *   Alt+Shift+S           split focused tab out
 *   Alt+[ / Alt+]         previous / next tab
 *   mod+Alt+Left/Right   swap with neighbour, or move a quartered pane
 *   mod+Alt+Up/Down      swap vertically, or move a quartered pane
 *   mod+Alt+1..4         quarter presets TL / TR / BL / BR
 *   mod+Shift+Arrow      grow one scale step: quarter → half → full
 *   mod+Alt+F            fullscreen toggle
 *   mod+Alt+O            overview toggle
 *   mod+Alt+N            new chat
 *   mod+Shift+N          new note
 *   mod+Alt+W            close focused tile
 */
import type { StudySpaceAction } from "./layout.ts";
import type { PaneScale } from "./layout.ts";

export type WorkspaceIntent =
	| "merge" | "split" | "prev-tab" | "next-tab"
	| "move" | "unstack" | "scale-up" | "cycle-size" | "quarter" | "restore" | "fullscreen"
	| "overview" | "new-chat" | "new-note" | "close";

export interface ShortcutContext {
	/** Current pane scale; "tabbed" when no pane is lifted. */
	scale: PaneScale | "tabbed";
	/** Whether a tile is focused (most workspace actions need one). */
	focused: boolean;
	/** True when the event came from a typing surface. */
	typing: boolean;
}

export interface ShortcutDef {
	id: string;
	binding: string;
	intent: WorkspaceIntent;
	/** Direction/anchor payload carried by the chord, when applicable. */
	arg?: string;
	/** Allowed while typing (the binding already uses a modifier). */
	typingSafe?: boolean;
}

export const WORKSPACE_SHORTCUTS: readonly ShortcutDef[] = [
	{ id: "ws-merge-nearest", binding: "alt+m", intent: "merge" },
	{ id: "ws-split-out", binding: "alt+shift+s", intent: "split" },
	{ id: "ws-prev-tab", binding: "alt+bracketleft", intent: "prev-tab" },
	{ id: "ws-next-tab", binding: "alt+bracketright", intent: "next-tab" },
	{ id: "ws-move-left", binding: "mod+alt+arrowleft", intent: "move", arg: "left" },
	{ id: "ws-move-right", binding: "mod+alt+arrowright", intent: "move", arg: "right" },
	{ id: "ws-move-up", binding: "mod+alt+arrowup", intent: "move", arg: "up" },
	{ id: "ws-move-down", binding: "mod+alt+arrowdown", intent: "move", arg: "down" },
	{ id: "ws-unstack-right", binding: "alt+shift+arrowright", intent: "unstack" },
	{ id: "ws-restore-layout", binding: "alt+shift+q", intent: "restore" },
	{ id: "ws-cycle-size", binding: "mod+alt+s", intent: "cycle-size" },
	{ id: "ws-quarter-1", binding: "mod+alt+1", intent: "quarter", arg: "top-left" },
	{ id: "ws-quarter-2", binding: "mod+alt+2", intent: "quarter", arg: "top-right" },
	{ id: "ws-quarter-3", binding: "mod+alt+3", intent: "quarter", arg: "bottom-left" },
	{ id: "ws-quarter-4", binding: "mod+alt+4", intent: "quarter", arg: "bottom-right" },
	{ id: "ws-grow-left", binding: "mod+shift+arrowleft", intent: "scale-up", arg: "left", typingSafe: true },
	{ id: "ws-grow-right", binding: "mod+shift+arrowright", intent: "scale-up", arg: "right", typingSafe: true },
	{ id: "ws-grow-up", binding: "mod+shift+arrowup", intent: "scale-up", arg: "up", typingSafe: true },
	{ id: "ws-grow-down", binding: "mod+shift+arrowdown", intent: "scale-up", arg: "down", typingSafe: true },
	{ id: "ws-fullscreen", binding: "mod+alt+f", intent: "fullscreen" },
	{ id: "ws-overview", binding: "mod+alt+o", intent: "overview" },
	{ id: "ws-new-chat", binding: "mod+alt+n", intent: "new-chat" },
	{ id: "ws-new-note", binding: "mod+shift+n", intent: "new-note" },
	{ id: "ws-close", binding: "mod+alt+w", intent: "close" },
];

/** Resolve a keyboard binding to the ONE action it performs in this context. */
export function resolveWorkspaceShortcut(
	binding: string,
	context: ShortcutContext,
	facts: {
		focusedId: string | null;
		nearestId?: string | null;
		/** Current real quarter of the focused tile, if it is quartered. */
		quarter?: "tl" | "tr" | "bl" | "br" | null;
		/** True when the focused tile's column holds more than one stacked window. */
		stacked?: boolean;
		/** The focused window's tab strip, for Alt+[ / Alt+] tab cycling. */
		groupId?: string;
		tabIds?: readonly string[];
		activeTabId?: string;
	},
): StudySpaceAction | null {
	const def = WORKSPACE_SHORTCUTS.find((entry) => entry.binding === binding);
	if (!def) return null;
	if (context.typing && !def.typingSafe) return null;
	const id = facts.focusedId;
	switch (def.intent) {
		case "merge":
			return id && facts.nearestId && facts.nearestId !== id ? { type: "joinTab", id, ontoId: facts.nearestId } : null;
		case "split":
			return id ? { type: "splitOut", id } : null;
		case "prev-tab":
		case "next-tab": {
			// These chords cycle TABS INSIDE the focused window. `moveFocus`
			// only rewrote focusedTileId and left the rendered activeTabId
			// untouched — the keyboard and the gallery card disagreed.
			if (!id || !facts.groupId || !facts.tabIds || facts.tabIds.length < 2) return null;
			const tabs = facts.tabIds;
			const active = facts.activeTabId && tabs.includes(facts.activeTabId) ? facts.activeTabId : id;
			const at = tabs.indexOf(active);
			const step = def.intent === "next-tab" ? 1 : -1;
			const tabId = tabs[(at + step + tabs.length) % tabs.length]!;
			return tabId === active ? null : { type: "setActiveTab", groupId: facts.groupId, tabId };
		}
		case "move": {
			if (!id) return null;
			// A real quarter is tiled into the layout: arrows move it between
			// quarters, never lift it into a floating overlay.
			if (facts.quarter) {
				const row = facts.quarter[0] === "t" ? "t" : "b";
				const side = facts.quarter[1] === "l" ? "l" : "r";
				const nextSide = def.arg === "left" ? "l" : def.arg === "right" ? "r" : side;
				const nextRow = def.arg === "up" ? "t" : def.arg === "down" ? "b" : row;
				return { type: "setQuarter", id, quadrant: `${nextRow}${nextSide}` as "tl" | "tr" | "bl" | "br" };
			}
			if (def.arg === "left" || def.arg === "right") {
				// A top/bottom stack becomes side-by-side tiling in the pressed
				// direction; otherwise swap whole windows with the neighbour.
				if (facts.stacked) {
					return { type: "unstackToSide", id, direction: def.arg === "left" ? -1 : 1 };
				}
				return { type: "swapWithNeighbour", id, direction: def.arg === "left" ? -1 : 1 };
			}
			return { type: "moveWindow", id, direction: def.arg === "up" ? -1 : 1 };
		}
		case "unstack":
			return id ? { type: "unstackToSide", id, direction: 1 } : null;
		case "scale-up":
			return def.arg ? { type: "resizePane", direction: def.arg as "left" | "right" | "up" | "down" } : null;
		case "quarter": {
			// Real tile: rearrange the document into a half-width column and a
			// top/bottom group, with a snapshot for restore. Not an overlay.
			const quadrant = def.arg === "top-left" ? "tl" : def.arg === "top-right" ? "tr"
				: def.arg === "bottom-left" ? "bl" : def.arg === "bottom-right" ? "br" : null;
			return id && quadrant ? { type: "setQuarter", id, quadrant } : null;
		}
		case "restore":
			return { type: "restoreQuarter" };
		case "cycle-size":
			return id ? { type: "cycleWindowSize", id } : null;
		case "fullscreen": return id ? { type: "setFullscreen", id } : null;
		case "overview": return { type: "setOverview", open: true };
		case "new-chat": case "new-note": return null; // async shell flow
		case "close": return id ? { type: "close", id } : null;
	}
}

/** One binding must never resolve to two different intents. */
export function duplicateBindings(): Array<{ binding: string; ids: string[] }> {
	const byBinding = new Map<string, string[]>();
	for (const def of WORKSPACE_SHORTCUTS) byBinding.set(def.binding, [...(byBinding.get(def.binding) ?? []), def.id]);
	return [...byBinding].filter(([, ids]) => ids.length > 1).map(([binding, ids]) => ({ binding, ids }));
}

