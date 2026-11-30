/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./graph.ts";
export * from "./source-organization.ts";
import { study } from "./study-runtime.ts";

/** Bound convenience wrappers for routes/tests; the service methods remain the source of truth. */
export const editText = (id: string, text: string): Promise<void> => study.editText(id, text);
export { findStudyMediaFile, SERVED_MEDIA_HEADERS } from "./study-served-file.ts";
export type { ServedStudyMediaFileDeps } from "./study-served-file.ts";
export { study } from "./study-runtime.ts";
export { StudyInputError, MAX_MATERIAL_BYTES, MAX_TEXT_BYTES } from "./study.ts";
// 01-T162: /api/study/links reaches the new service methods through `study` (already exported above);
// the wire types are re-exported here so routes need only this barrel.
export type { StudyLink, LinksFile, SameSuggestion, LinkRelation, LinkEndpoint, ProgressStat } from "../core/study/links.ts";
export { changeCards, readCards } from "./study-cards.ts";
export { addBlocks, createNotebook, editNote, generateNotes, learnerInk, notebooksOf, readNotebook, subjectNotebooks, checkedScope as checkedNotesScope, type NotebookEntry } from "./study-notes.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./stores.ts";
// G1: the only graph-update channels (daily scheduler, Refresh, Create notes).
export * from "./graph-update.ts";
export * from "./graph-update-scheduler.ts";
export { chatsInScope } from "./study-digest.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { themeStore } from "../store/themes.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore } from "../store/auth.ts";
export * from "./settings-body.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
// CrowLLM: cached free-model catalog (T25).
export * from "./crowllm-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport } from "./plugins.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
export { studyMapView } from "./study-map.ts";
export { createCapture, listCaptures, retryCapture, MAX_CAPTURE_FILE_BYTES, MAX_CAPTURE_FILES, MAX_CAPTURE_TEXT } from "./study-inbox.ts";
export { classifySubject, digestMaterial, redigestPendingMaterials, seedAcceptedTopics } from "./study-digest-job.ts";
export { absorbResult, absorbWithApp } from "./planner-absorb.ts";
export {
	PlannerNoteInputError,
	plannerNoteFileName,
	plannerNoteMap,
	plannerNoteMarkdown,
	parsePlannerNoteMap,
	upsertPlannerNote,
	validatePlannerNote,
	type PlannerNote,
	type PlannerNoteDeps,
	type PlannerNoteMap,
} from "./planner-notes.ts";
export {
	createPlannerPhotos,
	findPlannerPhoto,
	MAX_PLANNER_PHOTO_BYTES,
	parsePlannerPhotoDataUrl,
	parsePlannerPhotoIndex,
	plannerPhotoFolder,
	plannerPhotoStamp,
	plannerPhotoUrl,
	plannerPhotos,
	safePlannerPhotoName,
	savePlannerNotePhotos,
	PLANNER_PHOTOS_INDEX,
	type ParsedPlannerPhoto,
	type PlannerPhotoDeps,
	type PlannerPhotoExt,
	type PlannerPhotoFile,
	type PlannerPhotoIndex,
	type PlannerPhotoInput,
	type PlannerPhotosOptions,
	type PlannerPhotoRewrite,
	type PlannerPhotoSaved,
	type PlannerPhotoStore,
} from "./planner-photos.ts";
// T100: subject delete also soft-deletes the linked Planner tasks through the hub.
export {
	emptyPendingSubjectDeletes,
	flushPendingSubjectDeletes,
	planSubjectDeleteOps,
	queueSubjectDelete,
	readPendingSubjectDeletes,
	writePendingSubjectDeletes,
	type PendingSubjectDeletes,
	type SubjectDeleteDeps,
	type SubjectDeleteHub,
	type SubjectDeleteResult,
	type SubjectDeleteRows,
} from "./cloud-agent/subject-deletion.ts";
// Planner hub config, shared by Today's task sync and the background runner.
export { loadCloudAgentConfig, type CloudAgentConfig } from "./cloud-agent/config.ts";
