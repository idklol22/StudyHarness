/**
 * T159 — topic finding must always produce topics. Covers the three stubbed
 * model answers (submit tool call / well-formed JSON text / nothing usable →
 * pure outline fallback with the error recorded), the digest retry path, and
 * the pure outline/heading extractor. No live model calls anywhere.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
	createFauxCore, fauxAssistantMessage, fauxToolCall,
	type FauxResponseStep, type ToolCall,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { cleanFallbackName, entriesFromOutline, topicsFromOutline } from "../src/core/study/topic-fallback.ts";

// The digest job uses the singleton service, so the data-dir seam must be set
// before any config-loading import (all app imports below are dynamic).
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-t159-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

type SuggestTopics = typeof import("../src/agent/subagents/study-workers.ts").suggestTopics;
let suggestTopics: SuggestTopics;
let studyStore: typeof import("../src/store/study.ts").studyStore;
let study: typeof import("../src/server/study-runtime.ts").study;
let digestMaterial: typeof import("../src/server/study-digest-job.ts").digestMaterial;
let redigestPendingMaterials: typeof import("../src/server/study-digest-job.ts").redigestPendingMaterials;
let emptyLibrary: typeof import("../src/core/study/model.ts").emptyLibrary;
let createSubject: typeof import("../src/core/study/model.ts").createSubject;
let addMaterial: typeof import("../src/core/study/model.ts").addMaterial;
let emptyMemory: typeof import("../src/core/study/material-memory.ts").emptyMemory;
let recordBatch: typeof import("../src/core/study/material-memory.ts").recordBatch;

before(async () => {
	({ suggestTopics } = await import("../src/agent/subagents/study-workers.ts"));
	({ studyStore } = await import("../src/store/study.ts"));
	({ study } = await import("../src/server/study-runtime.ts"));
	({ digestMaterial, redigestPendingMaterials } = await import("../src/server/study-digest-job.ts"));
	({ emptyLibrary, createSubject, addMaterial } = await import("../src/core/study/model.ts"));
	({ emptyMemory, recordBatch } = await import("../src/core/study/material-memory.ts"));
});

after(() => {
	try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
});

const OUTLINE = [
	"Contents: Virtual memory (p.1); Concurrency (p.20)",
	"21 of 40 pages have text.",
	"p1: [Virtual memory] Paging and address translation.",
	"p20: [Concurrency] Locks and condition variables.",
].join("\n");
const INPUT = { fileName: "lecture.pdf", pageCount: 40, outline: OUTLINE, existing: [] };
const SUBMIT = {
	topics: [{
		name: "Dynamic programming", from: 1, to: 12, summary: "Recurrences and memoization.",
		ideas: [{ name: "Memoization", summary: "Cache sub-problem results.", pages: "3-6" }],
	}],
};

function toolStep(name: string, input: unknown): FauxResponseStep {
	return fauxAssistantMessage(
		[fauxToolCall(name, input as ToolCall["arguments"], { id: `${name}-call` })],
		{ stopReason: "toolUse" },
	);
}
function textStep(text: string): FauxResponseStep {
	return fauxAssistantMessage(text, { stopReason: "stop" });
}
function fauxEngine(steps: readonly FauxResponseStep[]): { engine: PiEngine; calls: () => number } {
	const faux = createFauxCore({});
	faux.setResponses([...steps]);
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple } as PiEngine, calls: () => faux.state.callCount };
}

async function settle(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
	assert.ok(predicate(), "the background digest settled in time");
}

describe("pure outline/heading topic extractor (T159)", () => {
	it("reads bookmarks and per-page headings as page-ordered entries", () => {
		const entries = entriesFromOutline(OUTLINE);
		assert.deepEqual(entries.map((e) => e.title), ["Virtual memory", "Concurrency"]);
		assert.deepEqual(entries.map((e) => e.page), [1, 20]);
	});

	it("makes one topic per major section when there are two", () => {
		const topics = topicsFromOutline(INPUT);
		assert.equal(topics.length, 2);
		assert.deepEqual(topics.map((t) => t.name), ["Virtual memory", "Concurrency"]);
		assert.deepEqual(topics.map((t) => t.from), [1, 20]);
		assert.equal(topics[0]!.ideas[0]!.name, "Virtual memory");
		assert.equal(topics[1]!.to, 40);
	});

	it("merges three or more headings into two bounded topics", () => {
		const outline = [
			"p1: [Introduction to algorithms] Overview.",
			"p5: [Sorting and searching] Quicksort.",
			"p12: [Dynamic programming] Memoization.",
			"p20: [Graph algorithms] Shortest paths.",
		].join("\n");
		const topics = topicsFromOutline({ fileName: "course.pdf", pageCount: 30, outline });
		assert.equal(topics.length, 2);
		assert.ok(topics[0]!.from <= topics[0]!.to && topics[1]!.from <= topics[1]!.to);
		assert.ok(topics[1]!.ideas.length >= 2, "the second topic keeps its own headings");
		assert.ok(topics.every((t) => t.name.split(" ").length <= 4 && t.name.length <= 32));
	});

	it("never leaves a scanned file topic-less", () => {
		const topics = topicsFromOutline({ fileName: "scan-2026.pdf", pageCount: 12, outline: "scanned.pdf: no readable text." });
		assert.equal(topics.length, 1);
		assert.equal(topics[0]!.name, "scan-2026");
		assert.deepEqual([topics[0]!.from, topics[0]!.to], [1, 12]);
		assert.equal(topics[0]!.ideas.length, 1);
	});

	it("keeps one topic with the file's own name when it was added into a topic", () => {
		const topics = topicsFromOutline({ ...INPUT, intoTopic: "Operating systems" });
		assert.equal(topics.length, 1);
		assert.equal(topics[0]!.name, "Operating systems");
		assert.equal(topics[0]!.ideas.length, 2);
	});

	it("bounds and cleans a long heading", () => {
		assert.equal(cleanFallbackName("## A very long chapter title about many things (p.42)", "fallback"), "A very long chapter");
		assert.equal(cleanFallbackName("   ", "fallback"), "fallback");
	});
});

describe("suggestTopics with a stubbed model (T159)", () => {
	it("(a) a submit tool call is accepted as-is", async () => {
		const fallbacks: unknown[] = [];
		const { engine, calls } = fauxEngine([toolStep("submit_topics", SUBMIT)]);
		const topics = await suggestTopics(INPUT, { engine, onTopicFallback: (e) => fallbacks.push(e) });
		assert.equal(calls(), 1);
		assert.equal(fallbacks.length, 0);
		assert.equal(topics[0]!.name, "Dynamic programming");
		assert.equal(topics[0]!.ideas[0]!.pages, "3-6");
	});

	it("(b) a well-formed JSON answer in text is parsed at the same schema seam", async () => {
		const fallbacks: unknown[] = [];
		const answer = `Here are the topics:\n\`\`\`json\n${JSON.stringify(SUBMIT)}\n\`\`\`\nHope that helps.`;
		const { engine } = fauxEngine([textStep(answer)]);
		const topics = await suggestTopics(INPUT, { engine, onTopicFallback: (e) => fallbacks.push(e) });
		assert.equal(fallbacks.length, 0, "a valid text answer is not a failure");
		assert.equal(topics[0]!.name, "Dynamic programming");
		assert.equal(topics[0]!.from, 1);
	});

	it("(d) a proposed parentTopicId survives the tool call and the JSON-text fallback", async () => {
		const withParent = { topics: [{ ...SUBMIT.topics[0], parentTopicId: "top_parent" }] };
		const tool = await suggestTopics(INPUT, { engine: fauxEngine([toolStep("submit_topics", withParent)]).engine });
		assert.equal(tool[0]!.parentTopicId, "top_parent");
		const answer = `Here are the topics:\n\`\`\`json\n${JSON.stringify(withParent)}\n\`\`\``;
		const text = await suggestTopics(INPUT, { engine: fauxEngine([textStep(answer)]).engine });
		assert.equal(text[0]!.parentTopicId, "top_parent", "the schema seam keeps the subtopic hint");
	});

	it("(c) nothing usable → one strict retry → outline fallback, with the error recorded", async () => {
		const fallbacks: unknown[] = [];
		const { engine, calls } = fauxEngine([textStep("I cannot do that."), textStep("Still no.")]);
		const topics = await suggestTopics(INPUT, { engine, onTopicFallback: (e) => fallbacks.push(e) });
		assert.equal(calls(), 2, "the stricter retry runs once");
		assert.equal(fallbacks.length, 1);
		assert.match(String(fallbacks[0]), /The topic finder did not submit/);
		assert.deepEqual(topics.map((t) => t.name), ["Virtual memory", "Concurrency"]);
		assert.ok(topics.every((t) => t.parentTopicId === undefined), "the pure outline fallback never invents a parent");
	});
});

describe("digest job records failures and re-runs on retry (T159)", () => {
	it("saves outline topics on failure, then a clean digest clears the pending state", async () => {
		const subject = createSubject(emptyLibrary(), "Algorithms");
		const material = addMaterial(subject.library, {
			sha256: "a".repeat(64), fileName: "lecture.txt", pageCount: 8, bytes: 10,
			scope: { subjectId: subject.subject.id }, kind: "text",
		}).material;
		studyStore.writeLibrary({ ...subject.library, materials: [material] });
		studyStore.writeMemory(material.sha256, recordBatch(emptyMemory(), {
			pages: [
				{ n: 1, text: "# Virtual memory\nPaging and address translation." },
				{ n: 5, text: "# Page replacement\nLRU and the clock algorithm." },
			],
			summary: "lecture", concepts: [],
		}));

		const broken = fauxEngine([textStep("no"), textStep("no"), textStep("no")]);
		digestMaterial(material.id, { engineFor: () => broken.engine });
		await settle(() => study.library().materials.find((m) => m.id === material.id)?.digest?.status === "failed");
		const failed = study.library();
		assert.ok(failed.suggestions?.some((s) => s.materialId === material.id), "outline fallback saved topics");
		assert.match(failed.materials.find((m) => m.id === material.id)!.digest!.error!, /did not submit/);

		const fixed = fauxEngine([toolStep("submit_topics", SUBMIT), toolStep("submit_context", { context: "Updated." })]);
		digestMaterial(material.id, { engineFor: () => fixed.engine });
		await settle(() => study.library().materials.find((m) => m.id === material.id)?.digest?.status === "done");
		assert.equal(study.library().materials.find((m) => m.id === material.id)!.digest?.error, undefined);
	});

	it("startup re-digests stale pending files but leaves a fresh digest running", async () => {
		const subject = createSubject(emptyLibrary(), "Operating systems");
		const old = addMaterial(subject.library, {
			sha256: "c".repeat(64), fileName: "interrupted.pdf", pageCount: 6, bytes: 10,
			scope: { subjectId: subject.subject.id }, kind: "text",
		}).material;
		const fresh = addMaterial(subject.library, {
			sha256: "d".repeat(64), fileName: "just-started.pdf", pageCount: 6, bytes: 10,
			scope: { subjectId: subject.subject.id }, kind: "text",
		}).material;
		const interrupted = { ...old, digest: { status: "pending" as const, at: new Date(Date.now() - 60 * 60 * 1000).toISOString() } };
		const running = { ...fresh, digest: { status: "pending" as const, at: new Date().toISOString() } };
		studyStore.writeLibrary({ ...subject.library, materials: [interrupted, running] });
		const worker = fauxEngine([toolStep("submit_topics", SUBMIT), toolStep("submit_context", { context: "Updated." })]);

		redigestPendingMaterials({ engineFor: () => worker.engine });
		await settle(() => study.library().materials.find((m) => m.id === interrupted.id)?.digest?.status === "done");
		assert.ok(worker.calls() >= 1, "the interrupted digest was re-run on startup");
		assert.equal(study.library().materials.find((m) => m.id === running.id)?.digest?.status, "pending", "a fresh digest keeps its grace period");
	});

	it("startup retries a failed digest once (retryFailed), but not without the option", async () => {
		const subject = createSubject(emptyLibrary(), "Scanned slides");
		const m = addMaterial(subject.library, {
			sha256: "e".repeat(64), fileName: "lec1.pdf", pageCount: 6, bytes: 10,
			scope: { subjectId: subject.subject.id }, kind: "text",
		}).material;
		const failed = { ...m, digest: { status: "failed" as const, at: new Date().toISOString(), error: "Path2D is not defined" } };
		studyStore.writeLibrary({ ...subject.library, materials: [failed] });
		const worker = fauxEngine([toolStep("submit_topics", SUBMIT), toolStep("submit_context", { context: "Updated." })]);
		redigestPendingMaterials({ engineFor: () => worker.engine });
		assert.equal(study.library().materials.find((x) => x.id === m.id)?.digest?.status, "failed", "no retry without the option");
		redigestPendingMaterials({ engineFor: () => worker.engine }, { retryFailed: true });
		await settle(() => study.library().materials.find((x) => x.id === m.id)?.digest?.status === "done");
		assert.ok(worker.calls() >= 1);
	});
});
