/** Pure Workspace rules (re-exported by the core barrel). */
export * from "./files.ts";
/** 02-T127 — the public tile contract (kinds, refs, context entries, helpers). */
export * from "./kinds.ts";
/** 01-T156 — pure row/grid helpers and key mapping (no DOM, no React). */
export * from "./grid.ts";
/** 01-T156 — named workflows, v2 persistence and the third zoom stage. */
export * from "./workflows.ts";
/** T125 — layout reducer + persistence for the scrolling tile strip. */
export * from "./layout.ts";
/** 02-T141 — pure empty-column pruning + strip-fill maths (no DOM, no React). */
export * from "./fill.ts";
/** T139 — pure ws-* shortcut mapping and follow-up helpers (re-exported here). */
export * from "./shortcuts.ts";
/** FIX SHORTCUTS — the one canonical workspace shortcut map. */
export * from "./shortcut-map.ts";
/** T145 — pure wiki-link parsing/resolution for the live-preview note editor. */
export * from "./wiki-links.ts";
/** 01-T149 — pure load/empty-overwrite guard shared by note tiles and the reader. */
export * from "./note-save.ts";
/** T129 — pure block model, serializers, slash commands and typing shortcuts. */
export * from "./markdown-blocks.ts";
/** 01-T128 — the cross-tile ask-about event, moved here from tile-content.ts. */
export * from "./ask-about.ts";
/** T125 — pure content helpers shared by the real PDF/slides tiles. */
export * from "./tile-content.ts";
/** T125 — pure drop-target / drag-scroll geometry (no DOM). */
export * from "./geometry.ts";
/** 01-T130 — the compact, bounded visible-context header sent per chat turn. */
export * from "./context-header.ts";
/** T134 — pure derivation of a chat's open-tiles context set and chip labels. */
export * from "./context-set.ts";
/** 01-T146 — pure Workspace subject inference + viewSubjects sanitization. */
export * from "./subject-scope.ts";
/** 04-T126 — pure Exposé overview layout + drop rules. `overviewDropAction`
 *  collides with the older T27 workspace helper of the same name, so the
 *  study-space one is re-exported under a distinct barrel name. The exact
 *  spec name remains exported by `overview.ts` itself (and its tests). */
export {
	OVERVIEW_CARD_HEIGHT,
	OVERVIEW_ROW_GAP,
	overviewBoxes,
	overviewBoxHeight,
	overviewFloatBoxes,
	overviewMarkerFor,
	overviewScale,
	overviewTarget,
	overviewDropAction as studySpaceOverviewDropAction,
	type OverviewColumnBox,
	type OverviewDrop,
	type OverviewFloatBox,
	type OverviewMarker,
} from "./overview.ts";
export * from "./dnd.ts";
