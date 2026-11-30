/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * Server-only core modules (core/graph.ts emission/derivation) are pure
 * but need storage ports passed in by a server caller, so they are
 * deliberately NOT re-exported here — the server imports them directly.
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

export * from "./contracts.ts";
// T18 chat tags: pure collectors/filter/chip helpers. Re-exported by name so
// messageText stays internal to the worker composition in src/server.
export { collectFileTags, topicsDue, applyTagFilter, tagChipValues } from "./chat-tags.ts";
export { embedLearnerImage } from "./learner-image-svg.ts";
export * from "./ports.ts";
export * from "./chains.ts";
export * from "./source-organization.ts";
export * from "./source-selection.ts";
export * from "./source-label.ts";
export * from "./render-settings.ts";
export * from "./power.ts";

export * from "./question-core.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./events.ts";
// clusters.ts (Louvain) is deliberately NOT re-exported: nothing in the
// shell runs community detection — the snapshot carries the partition
// from the server. Keeping it out keeps the heavy clustering deps out of the
// client bundle (verified 2026-09-13: chunks contained it while this
// line existed). Same logic as layout-settle.ts below.
export * from "./layout.ts";
export * from "./plan-tree.ts";
export * from "./phases.ts";
export * from "./pending.ts";
export * from "./prompt-segments.ts";
export * from "./math-delims.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage), the
// and the input-events contract — all
// pure logic, browser-safe.
export * from "./native-messages.ts";
export * from "./chat-images.ts";
export * from "./image-dimensions.ts";
export { copyImmutableData } from "./immutable-data.ts";
export * from "./compaction.ts";
export * from "./input-events.ts";
export { parseFilePaths, quoteFilePath, filePathLabel, isDirectoryReference, directoryReferencePath } from "./file-paths.ts";
export type { FilePathPart } from "./file-paths.ts";
export * from "./citations.ts";
export { parseComposerTokens } from "./composer-tokens.ts";
export type { ComposerToken } from "./composer-tokens.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./view.ts";
export * from "./tool-parts.ts";
export * from "./answer-presentation.ts";
export * from "./prices.ts";
export * from "./context-usage.ts";
export type { ChatGPTStatus, ChatGPTControlBridge } from "./contracts/chatgpt.ts";
export { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";
export type { NativeSubscriptionProviderId, NativeSubscriptionLogicalId, NativeSubscriptionStatus, NativeSubscriptionSnapshot, NativeSubscriptionScope, NativeSubscriptionControlBridge, SubscriptionInteraction, SubscriptionPrompt } from "./contracts/subscriptions.ts";
export * from "./cost-summary.ts";
export { CLAUDE_CODE_PROVIDER, CLAUDE_CODE_MINIMUM_VERSION, type ClaudeCodeStatus } from "./contracts/claude-code.ts";
export * from "./fuzzy.ts";
// 01-T83 search-and-ask palette: pure corpus/ranking/actions/cursor. Browser-safe.
export * from "./search-palette.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "./settings.ts";
export * from "./file-access.ts";
// themes.ts (theme wave, 2026-11-04): the 12-color theme vocabulary, the
// presets and the theme → CSS-token adapter — pure, shared by the layout,
// the provider, Settings and the themes API.
export * from "./themes.ts";
export * from "./theme-contrast.ts";
// T120: the five ported scene backdrops' pure config (scale/frame gap/pixel flags).
export * from "./letcode-scenes.ts";
export * from "./dictation.ts";
// graph-deletion.ts (wave 6): the whole module is PURE but storage-port
// driven — the deletion RUNS server-side only. The shell needs exactly one
// two type-only things from it: the ChatDeleteMode union (the delete
// dialog's two-option design + the DELETE query param) and the stats
// shape its success line describes, hence this type-only re-export.
export type { ChatDeleteMode, ChatDeletionStats } from "./graph-deletion.ts";
export * from "./settings-resolution.ts";
export * from "./search.ts"; // search port (search wave, 2026-09-20)
export * from "./session-find.ts";
export * from "./session-navigation.ts";
export * from "./prompt-navigation.ts";
export * from "./tiles.ts";
// T27 snap workspace: pure layout types/geometry + defensive persistence.
// T38 adds the atomic workspaceReducer, the duplicate invariant/helpers and
// slot-shaped columns; T34 adds free-resize math (sizeWindow/resetSizes and
// the 200x120 floors) — all re-exported by this same barrel.
export * from "./workspace.ts";
// T33: the single two-finger horizontal wheel router (axis lock, pointer-target
// picking, carry accumulation) + the wheel/keyboard scroll amount helpers.
export * from "./wheel-router.ts";
// auth-keys.ts (auth-keys wave, 2026-09-19): the curated key catalog +
// shape rules + masking — pure, browser-safe (the auth page binds to the
// /api/keys routes built on it).
export * from "./auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "./keyboard.ts";
export * from "./plugin-shortcuts.ts";
export * from "./coverage.ts";
// session-markdown.ts (2026-09-27 engine; first consumer 2026-10-06): the
// ONE session→markdown formatter — the extractor's view and the user-facing
// export share it. Pure, browser-safe.
export * from "./session-markdown.ts";
// side-chat.ts (shared side conversations): ask-input validation,
// thread lookup and the side model's lesson document. Pure, browser-safe.
export * from "./side-chat.ts";
// side-thread-windows.ts (floating follow-up layout): pure localStorage
// shape/key and defensive parse/serialize. Browser-safe.
export * from "./side-thread-windows.ts";
// T52: idle transparency for floating follow-ups — pure opacity decision +
// device-local storage parsing. Browser-safe.
export * from "./follow-up-idle.ts";
// T50: the pure registry/renderable id seam. Collapsed follow-ups stay in the
// workspace registry (so their layout survives) but are never drawn as windows.
export * from "./follow-up-windows.ts";
// T29: pure, scroll-independent follow-up window geometry. Browser-safe.
export * from "./follow-up-frame.ts";
export * from "./plugins.ts";
export * from "./plugin-questions.ts";
export * from "./plugin-problems.ts";
export * from "./plugin-view-context.ts";
export * from "./plugin-submissions.ts";
export type * from "./plugin-ui.ts";
export type * from "./plugin-tree.ts";
export * from "./plugin-agents.ts";
export * from "./study/model.ts";
// T184: pure fuzzy subject search (name / instructor / topic), ranked with a match label.
export * from "./study/subject-search.ts";
export * from "./study/colors.ts";
export * from "./study/deadlines.ts";
export * from "./study/inbox.ts";
export * from "./study/overview.ts";
// T85: the one hash-deduplicated reading-totals helper shared by the subject
// page, the subjects list and Today.
export * from "./study/reading-totals.ts";
// 01-T124: the Workspace Files-panel rules. Nested barrel because components
// may import ONLY from this one core barrel (import law in eslint.config.mjs).
export * from "./study-space/index.ts";
// 02-T129: pure note-file text replacement (the note tile's .md autosave seam).
export * from "./study/note-file.ts";
// T78: subject page's pure progress totals and pick-up suggestions.
export * from "./study/subject-view.ts";
// T79: subject Files tab's idea-aware cards and toolbar rules.
export * from "./study/subject-files.ts";
// T80: the picked map idea's source overlay text and placed-chat prompt.
export * from "./study/idea-actions.ts";
export * from "./study/board.ts";
export * from "./study/lecture-meta.ts";
export * from "./study/notes.ts";
export * from "./study/cards.ts";
export * from "./study/generated.ts";
export * from "./study/map.ts";
export * from "./study/map-layout.ts";
export * from "./study/diagram.ts";
export * from "./study/ideas.ts";
// 02-T161: pure idea → subtopic promotion and redirected-idea resolution.
export * from "./study/promotion.ts";
// 01-T160: the pure topic hierarchy (children, depth, cycle-safe moves, migration, branch files).
export * from "./study/topic-tree.ts";
export * from "./study/coverage.ts";
export * from "./study/fields.ts";
export * from "./study/knowledge-graph.ts";
// 01-T162: cross-subject topic/idea links (own store, pure rules; suggestions only).
export * from "./study/links.ts";
// 02-T135: the pure global library index (hash-cached summaries + outlines).
// The four index DATA types are intentionally NOT re-exported here: T136 owns
// the public retrieval shapes of those names (see ./library-index.ts below).
// Every T135 function remains available through this same barrel.
export {
	emptyLibraryIndex, materialHashesOf, pageChunkSections, updateLibraryIndex,
	renderIndexMarkdown, parseIndexJson, parseIndexCache,
} from "./study/library-index.ts";
export type {
	IndexSubject, LibraryIndex, IndexCacheEntry, IndexUpdateResult,
	IndexSummariseInput, IndexSummariser, IndexSummarise,
} from "./study/library-index.ts";
// T136: token-lean retrieval — the capped index header, BM25 ranker, the
// viewContext→fileId parser and the section-selection/neighbourhood rules.
export * from "./library-index.ts";
// Study media: pure helpers for rendering filed image/audio materials and notes.
// Browser-safe (the modules only import pure core study rules).
export { MEDIA_EXTENSIONS, fileDateLabel, filedMediaName, mediaExtension, mediaType } from "./study/media.ts";
export type { MediaExtension, MediaType } from "./study/media.ts";
export {
	noteMediaUrl,
	notePhotoUrl,
	resolveNoteMediaUrl,
	splitNoteMedia,
	type NoteMediaInfo,
	type NoteMediaLookup,
	type NoteMediaValue,
	type NoteSegment,
} from "./study/note-media.ts";
export { parseByteRange } from "./study/byte-range.ts";
export type { ByteRange, ParsedByteRange } from "./study/byte-range.ts";
// T62/T63/T64 Today: local dates, wire shapes, the `/?view=map` escape hatch
// and the pure calendar grid. All are pure and browser-safe.
export * from "./today/date.ts";
export * from "./today/model.ts";
export * from "./today/route.ts";
export * from "./today/calendar.ts";
// T65: the tasks card's pure heading and optimistic group reducers.
export * from "./today/tasks-view.ts";
// T116: ambient widget colour parsing (pure, browser-safe).
export { parseCssColor } from "./today/widgets.ts";
export type { Rgb } from "./today/widgets.ts";

// T118: picture widget names/ids/size/MIME helpers (pure, browser-safe).
export {
	IMAGE_EXTENSIONS,
	isImageName,
	isSafePictureName,
	pictureWidgetId,
	nameFromPictureWidgetId,
	pictureSizeFromAspect,
	pictureMime,
	pictureLabel,
} from "./today/widget-pictures.ts";

// T117: weekly rain helpers (pure, browser-safe).
export { rainIntensity, weekdayRainCounts } from "./today/widgets.ts";

// T66: widget formatting and the deterministic mini-map layout. Pure/browser-safe.
export * from "./today/widgets.ts";
