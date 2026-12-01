/**
 * A file is understood the moment it arrives (owner 2026-11-19: "as soon as I upload a file, it starts to infer it").
 * For every new material, in the background and visible in the activity dock:
 *   1. full text of every page (no model: the PDF's own text) into the file's memory;
 *   2. no vision on upload (only a text-less scan gets a 3-page look); sparse pages are read lazily when a chat needs them;
 *   3. a compact outline of the whole document from that text;
 *   4. topics and ideas: a subject-wide file gets 1–2 broad SUGGESTED topics (accepted by the learner on the subject
 *      page); a file added to a topic adds its ideas to that topic straight away;
 *   5. the owning scope's context learns what the file contains.
 * After a suggestion is accepted, each topic's context is seeded from its pages.
 */
import { fieldOf, suggestTopics } from "../agent/subagents/study-workers.ts";
import { FIELDS, isField } from "../core/study/fields.ts";
import { ideasOf } from "../core/study/ideas.ts";
import { linkToForTopic } from "../core/study/links.ts";
import { parseRange } from "../core/study/material-memory.ts";
import { subjectOf, topicOf, topicsOf, type Material, type SuggestedTopic } from "../core/study/model.ts";
import { cleanPages } from "../core/study/text-quality.ts";
import { documentOutline } from "../core/study/outline.ts";
import { studyStore } from "../store/study.ts";
import { beginStudyWork } from "./study-activity.ts";
import { refreshContext, type StudyDeps } from "./study-context.ts";
import { ocrMaterial } from "./study-ocr.ts";
import { readMaterialPages } from "./study-reading.ts";
import { study } from "./study-runtime.ts";

const TEXT_BATCH = 40;
/** The cheap model reads a compact outline of the text layer (~3k tokens), never the whole file. */
export const DIGEST_OUTLINE_CHARS = 12000;
/** A `pending` digest older than this was interrupted by a reload/hot-reload and can be re-run. */
export const STALE_DIGEST_MS = 5 * 60 * 1000;
const running = new Set<string>();

/** The CLI answers a harness tool call itself when its MCP bridge is briefly unreachable: wait, then ask the model once more. */
export const MCP_REFUSED = /before MCP admission/;
export async function withMcpRetry<T>(failure: () => unknown, reset: () => void, run: () => Promise<T>, delayMs = 3000): Promise<T> {
	const first = await run();
	const f = failure();
	if (f === undefined || !MCP_REFUSED.test(f instanceof Error ? f.message : String(f))) return first;
	reset();
	await new Promise((resolve) => setTimeout(resolve, delayMs));
	return run();
}

/** The whole-document outline from the file's memory (page texts, else the skim's summaries). */
function outlineOf(m: Material): string {
	const memory = studyStore.readMemory(m.sha256);
	const pages = cleanPages(memory.pages);
	const withText = Object.values(pages).filter((t) => t.trim()).length;
	if (withText >= Math.min(3, m.pageCount)) return documentOutline({ pages, pageCount: m.pageCount, toc: memory.toc }, DIGEST_OUTLINE_CHARS);
	// A scanned file has no text layer: the skim is all there is.
	return memory.chunks.map((c) => `pages ${c.from}–${c.to}: ${c.summary} [${c.concepts.join(", ")}]`).join("\n") || `${m.fileName}: no readable text.`;
}

/** Understand a newly added file in the background. Never throws; safe to call twice (a running file is skipped). */
export function digestMaterial(materialId: string, deps: StudyDeps, chatId?: string): void {
	if (running.has(materialId)) return;
	running.add(materialId);
	void (async () => {
		const first = study.library().materials.find((x) => x.id === materialId);
		// A file deleted between dispatch and the async body must still release
		// the running guard, or every later retry for that id is silently skipped.
		if (!first) { running.delete(materialId); return; }
		const work = beginStudyWork(`Understanding ${first.fileName}`, `New file in ${first.scope.topicId ? "the topic" : "the subject"}: ${first.pageCount} page${first.pageCount === 1 ? "" : "s"}`);
		try { study.setDigestStatus(materialId, "pending"); } catch { /* status is best-effort */ }
		let fallbackError: unknown;
		try {
			// 1. Full text, no model.
			if (first.kind !== "text") {
				let withText = 0;
				for (let from = 1; from <= first.pageCount; from += TEXT_BATCH) {
					const to = Math.min(first.pageCount, from + TEXT_BATCH - 1);
					work.say(`Extracting the text of pages ${from}–${to} of ${first.pageCount}…`);
					withText += await study.extractText(first.sha256, parseRange(`${from}-${to}`, first.pageCount));
				}
				// Scanned pages: offline OCR (free) gives every page its full text; falls back to the page reader.
				if (withText < first.pageCount) {
					try { if (await ocrMaterial(first, work)) withText = Object.values(studyStore.readMemory(first.sha256).pages).filter((t) => t.trim()).length; }
					catch (error) { work.say(`Offline OCR failed: ${error instanceof Error ? error.message : String(error)}`); }
				}
				work.say(withText ? `Text extracted from ${withText} of ${first.pageCount} pages.` : "No text layer (a scanned file): relying on the page reader.");
				// 2. Token diet (2026-11-20): NO vision on upload. Pages with a text layer feed the cheap-model outline; only a
				//    file with no usable text at all (a scan) gets a tiny vision look at its first pages so there is something to read.
				if (withText < Math.min(3, first.pageCount)) {
					const look = Math.min(3, first.pageCount);
					work.say(`No text layer: looking at the first ${look} page${look === 1 ? "" : "s"} with the page reader…`);
					const { summaries } = await readMaterialPages(first, parseRange(`1-${look}`, first.pageCount), deps, chatId);
					if (summaries.length) work.say(`Skimmed: ${summaries.join(" ").slice(0, 300)}`);
				}
			}
			// 3–4. Outline → topics and ideas.
			const m = study.library().materials.find((x) => x.id === materialId);
			if (!m) return;
			const lib = study.library();
			const topic = m.scope.topicId ? topicOf(lib, m.scope.topicId) : undefined;
			work.say(topic ? `Working out which ideas of "${topic.name}" this file covers…` : "Working out which topics this file covers…");
			const outline = outlineOf(m);
			const proposals = await withMcpRetry(() => fallbackError, () => { fallbackError = undefined; }, () => suggestTopics({
				fileName: m.fileName, pageCount: m.pageCount, outline,
				existing: topicsOf(lib, m.scope.subjectId).map((t) => ({ id: t.id, name: t.name, context: t.context })),
				...(topic ? { intoTopic: topic.name } : {}),
			}, {
				engine: deps.engineFor("extractor"), signal: deps.signal, chatId, onUsage: (u) => deps.onUsage?.(u),
				// The pure outline fallback still produced topics, but the model failed: record it so the UI can offer Retry.
				onTopicFallback: (error) => { fallbackError = error; },
			}));
			const suggested: SuggestedTopic[] = proposals.map((p) => {
				// BU owns emitting these from the finder; pass them through when present (no prompt/schema edits here).
				const extra = p as typeof p & { parentTopicId?: string; linkTo?: SuggestedTopic["linkTo"] };
				// T183: a pending topic with the same name as an existing topic in ANOTHER subject
				// gets a `linkTo` hint, so accepting it creates both the topic and its same link.
				// The digest has no model configured in many installs — this is pure, deterministic.
				const linkTo = extra.linkTo ?? linkToForTopic(lib, p.name, m.scope.subjectId, studyStore.readLinks());
				return {
					name: p.name,
					...(p.existingTopicId ? { topicId: p.existingTopicId } : {}),
					pages: { from: p.from, to: p.to },
					summary: p.summary,
					ideas: p.ideas,
					...(extra.parentTopicId ? { parentTopicId: extra.parentTopicId } : {}),
					...(linkTo ? { linkTo } : {}),
				};
			});
			if (topic) {
				const ideas = suggested[0]?.ideas ?? [];
				study.addIdeas(m.scope, ideas.map((i) => ({ name: i.name, summary: i.summary, file: { materialId: m.id, pages: i.pages } })));
				work.say(`Added ${ideas.length} idea${ideas.length === 1 ? "" : "s"} to ${topic.name}: ${ideas.map((i) => i.name).join(", ")}`);
			} else if (suggested.length) {
				study.suggestTopics(m.id, suggested);
				work.say(`Suggested ${suggested.length === 1 ? "a topic" : "2 topics"}: ${suggested.map((s) => `${s.name} (pages ${s.pages.from}–${s.pages.to})`).join(", ")} — accept on the subject page.`);
			}
			// 5. The owning scope learns what the file holds.
			const digest = suggested.map((s) => `${s.name} (pages ${s.pages.from}–${s.pages.to}): ${s.summary}\nIdeas: ${s.ideas.map((i) => `${i.name} — ${i.summary}`).join("; ")}`).join("\n\n");
			try {
				if (digest) await refreshContext(m.scope, `New file ${m.fileName} (${m.pageCount} pages):\n${digest}`, deps, chatId, "Learning from new files");
			} catch (error) {
				// Topics are already saved: a context-keeper failure must not undo them
				// or mask the topic finder's outcome below.
				console.error("[study] could not refresh context after digest:", error);
				work.say(`The scope context could not be updated: ${error instanceof Error ? error.message : String(error)}`);
			}
			if (fallbackError !== undefined) {
				const message = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
				study.setDigestStatus(m.id, "failed", message);
				work.say(`Topic finder could not submit (${message}); topics came from the file's own outline. Retry to ask the model again.`);
			} else {
				study.setDigestStatus(m.id, "done");
			}
			work.say(`Understood ${m.fileName}.`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			try { study.setDigestStatus(materialId, "failed", message); } catch { /* status is best-effort */ }
			console.error("[study] could not digest a file:", error);
			work.say(`Could not finish understanding ${first.fileName}: ${message}`);
		} finally { work.done(); running.delete(materialId); }
	})().catch((error) => {
		running.delete(materialId);
		console.error("[study] digest job failed before it started:", error);
	});
}

/**
 * T159 — startup sweep for files that have no topics:
 *  - files added before digest statuses existed (no status, suggestion or ideas), and
 *  - files left `pending` by an interrupted reload/hot-reload (older than the grace period).
 * A fresh `pending` digest is still running and is left alone; a successful or
 * dismissed digest is never repeated. Safe on every boot; each file keeps its
 * own "running" guard.
 */
export function redigestPendingMaterials(deps: StudyDeps, opts: { retryFailed?: boolean } = {}): void {
	const lib = study.library();
	const suggested = new Set((lib.suggestions ?? []).map((s) => s.materialId));
	const withIdeas = new Set(
		lib.materials.flatMap((m) => ideasOf(lib, m.scope).flatMap((i) => i.files.map((f) => f.materialId))),
	);
	const now = Date.now();
	for (const m of lib.materials) {
		const started = m.digest?.status === "pending" ? Date.parse(m.digest.at) : Number.NaN;
		const stale = m.digest?.status === "pending" && (!Number.isFinite(started) || now - started > STALE_DIGEST_MS);
		if (stale || (opts.retryFailed && m.digest?.status === "failed") || (!m.digest && !suggested.has(m.id) && !withIdeas.has(m.id))) digestMaterial(m.id, deps);
	}
}

/** After topics were accepted: each topic's context is seeded from its summary, ideas and the text of its pages. */
export function seedAcceptedTopics(accepted: ReadonlyArray<{ topicId: string; material: Material; suggested: SuggestedTopic }>, deps: StudyDeps): void {
	void (async () => {
		for (const { topicId, material, suggested } of accepted) {
			const lib = study.library();
			const topic = topicOf(lib, topicId);
			if (!topic || !subjectOf(lib, topic.subjectId)) continue;
			const memory = studyStore.readMemory(material.sha256);
			const pages: Record<number, string> = {};
			for (let n = suggested.pages.from; n <= suggested.pages.to; n++) if (memory.pages[n]) pages[n] = memory.pages[n]!;
			const outline = documentOutline({ pages, pageCount: material.pageCount }, 8000);
			const ideas = ideasOf(lib, { subjectId: topic.subjectId, topicId }).map((i) => `${i.name} — ${i.summary}`).join("; ");
			await refreshContext({ subjectId: topic.subjectId, topicId }, `This topic now holds ${material.fileName}, pages ${suggested.pages.from}–${suggested.pages.to}.\nSummary: ${suggested.summary}\nIdeas: ${ideas}\nOutline of its pages:\n${outline}`, deps, undefined, "Building the topic");
		}
	})().catch((error) => console.error("[study] could not seed accepted topics:", error));
}

/** File a new subject under its broad field with a cheap model (the keyword guess stands until then). Never throws. */
export function classifySubject(subjectId: string, deps: StudyDeps): void {
	void (async () => {
		const subject = subjectOf(study.library(), subjectId);
		if (!subject) return;
		const field = await fieldOf(subject.name, FIELDS, { engine: deps.engineFor("extractor"), signal: deps.signal });
		if (isField(field)) study.setField(subjectId, field);
	})().catch((error) => console.error("[study] could not classify a subject:", error));
}
