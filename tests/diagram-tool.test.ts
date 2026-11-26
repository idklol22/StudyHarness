/**
 * T69 — teacher's diagramType tool, the runner's maker gate, and the card
 * label. Deterministic: schema/pure checks, a scripted faux engine for the
 * runner, and static markup for the card. No network, no real Chrome.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React; // classic-JSX shim used by the other card tests

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Value } from "typebox/value";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { VisualOutputCard } from "../components/artifacts/visual-card.tsx";
import { DIAGRAM_TYPES } from "../src/agent/skills/diagram-design.ts";
import { jobTools, visualInputSchema } from "../src/agent/tools/jobs.ts";
import { headlessOverride, type HeadlessApi } from "../src/agent/subagents/headless.ts";
import { createJobRunner, diagramTypeForMaker, visualModelOverride } from "../src/agent/subagents/runner.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { JobRecord } from "../src/core/contracts.ts";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="white"/></svg>';

const DOCTRINE_LINES = [
	"For a process, structure, comparison or relationship whose meaning is in the shape (not exact coordinates), call `visual` with `diagramType`.",
	"Pick the closest type; most useful for study: flowchart, sequence, state, er, tree, timeline, layers, venn, quadrant, steps, nested, uml-class, fishbone.",
	"One idea per diagram: name the elements and the relation in the brief; do not combine unrelated claims.",
	"Keep mermaid only for the session plan; do not use mermaid for lesson figures when `visual` can draw them.",
	"Omit `diagramType` for geometry, plots, learner-image annotation, or when no listed type fits.",
];

describe("visual tool schema (T69)", () => {
	it("accepts a brief and every vendored id, rejects bad ids and a missing brief", () => {
		assert.equal(Value.Check(visualInputSchema, { brief: "b", diagramType: "flowchart" }), true);
		for (const { id } of DIAGRAM_TYPES) {
			assert.equal(Value.Check(visualInputSchema, { brief: "b", diagramType: id }), true, id);
		}
		assert.equal(Value.Check(visualInputSchema, {}), false, "brief stays required");
		for (const bad of ["Flowchart", "nope", ""]) {
			assert.equal(Value.Check(visualInputSchema, { brief: "b", diagramType: bad }), false, bad);
		}
	});

	it("the registered visual tool exposes the enum and revised description", () => {
		const tools = jobTools({ chatId: "c", jobStore: {} as never, spawn: () => {} });
		const props = visualInputSchema.properties as Record<string, { anyOf?: Array<{ const?: unknown }> }>;
		assert.deepEqual(props.diagramType?.anyOf?.map((variant) => variant.const), DIAGRAM_TYPES.map((d) => d.id));
		const description = tools.visual!.description;
		assert.ok(!description.includes("write mermaid inline instead"));
		assert.ok(description.includes("diagramType"));
		assert.ok(description.includes("session plan"));
	});

	it("the teacher prompt still carries the five doctrine lines", () => {
		const text = fs.readFileSync(path.join(process.cwd(), "src/agent/prompts/teacher/55-images.md"), "utf8");
		const lines = text.split(/\r?\n/);
		assert.ok(lines.includes("## Diagram type"), "the doctrine has its own heading");
		for (const line of DOCTRINE_LINES) {
			assert.ok(lines.includes(line), `missing doctrine line: ${line}`);
		}
	});
});

describe("diagramTypeForMaker (pure)", () => {
	it("passes the id only for a fresh figure with a non-empty id", () => {
		assert.equal(diagramTypeForMaker({ diagramType: "sequence" }), "sequence");
		assert.equal(diagramTypeForMaker({ diagramType: "sequence", image: "/a.png" }), undefined);
		assert.equal(diagramTypeForMaker({}), undefined);
		assert.equal(diagramTypeForMaker({ diagramType: "" }), undefined);
	});
});

/** A scripted pi engine that snapshots every provider-facing context. */
function scriptedModel(turns: FauxResponseStep[]): { engine: PiEngine; contexts: TranscriptContext[] } {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(turns);
	const contexts: TranscriptContext[] = [];
	return {
		contexts,
		engine: {
			model: faux.getModel(),
			streamFn: (model, context, options) => {
				contexts.push(structuredClone(context));
				return faux.streamSimple(model, context, options);
			},
		},
	};
}

function fakeHeadless(): HeadlessApi {
	return {
		available: () => true,
		unavailableReason: () => null,
		runDemo: async () => {
			throw new Error("unexpected demo run");
		},
		renderSvg: async () => {
			const canvas = createCanvas(1, 1);
			canvas.getContext("2d").fillRect(0, 0, 1, 1);
			return canvas.toBuffer("image/png");
		},
		renderPdfPages: async () => {
			throw new Error("unexpected pdf render");
		},
	};
}

after(() => {
	visualModelOverride.current = undefined;
	headlessOverride.current = undefined;
});

describe("runVisualJob carries the id to the maker", () => {
	async function run(input: { brief: string; diagramType?: string }) {
		const job: JobRecord = {
			id: "j-t69", kind: "visual", chatId: "c-t69", toolCallId: "t-t69",
			status: "running", activity: "", createdAt: "", updatedAt: "",
		};
		const jobStore = {
			getJob: () => job,
			updateJob: (_id: string, patch: Partial<JobRecord>) => { Object.assign(job, patch); },
		} as never;
		const chatStore = { getChat: () => ({ id: job.chatId, messages: [] }) } as never;
		const { engine, contexts } = scriptedModel([
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: SVG }, { id: "w1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("render_svg", {}, { id: "r1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Verified.")]),
		]);
		const steers: unknown[] = [];
		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (steer) => { steers.push(steer); },
		});
		visualModelOverride.current = engine;
		headlessOverride.current = fakeHeadless();
		try {
			await runner.runJob(job.id, input);
		} finally {
			visualModelOverride.current = undefined;
			headlessOverride.current = undefined;
		}
		return { job, contexts, steers };
	}

	it("the maker gets the diagram guide and the job result carries the type", async () => {
		const { job, contexts, steers } = await run({ brief: "Draw the onboarding flow.", diagramType: "flowchart" });
		const result = job.result as { svg: string; diagramType?: string; diagramTitle?: string };
		assert.equal(result.svg, SVG);
		assert.equal(result.diagramType, "flowchart");
		assert.equal(result.diagramTitle, DIAGRAM_TYPES.find((d) => d.id === "flowchart")?.title);
		const system = JSON.stringify(contexts[0]!.messages.find((m) => m.role === "system"));
		assert.ok(system.includes("Diagram Design mode"), "the id reached the maker");
		assert.equal(steers.length, 1, "the result still steers");
	});

	it("without an id the maker gets the plain prompt and no metadata", async () => {
		const { job, contexts } = await run({ brief: "Draw a number line." });
		const result = job.result as { svg: string; diagramType?: string; diagramTitle?: string };
		assert.equal(result.svg, SVG);
		assert.ok(!("diagramType" in result) && !("diagramTitle" in result));
		const system = JSON.stringify(contexts[0]!.messages.find((m) => m.role === "system"));
		assert.ok(!system.includes("Diagram Design mode"));
	});
});

describe("VisualOutputCard diagram label (T69)", () => {
	const render = (output: unknown) =>
		renderToStaticMarkup(
			React.createElement(
				InteractionLayersProvider,
				null,
				React.createElement(VisualOutputCard, { output }),
			),
		);

	it("shows the title beside Figure and keeps the controls at the right edge", () => {
		const html = render({ svg: SVG, diagramType: "flowchart", diagramTitle: "Flowchart" });
		assert.match(html, /data-testid="visual-diagram-type"/);
		assert.match(html, />Flowchart</);
		assert.match(html, />Figure</, "the existing caption label survives");
		assert.match(html, /data-testid="visual-download"/);
		const label = parseHTML(html).document.querySelector('[data-testid="visual-diagram-type"]')!;
		assert.equal(label.textContent, "Flowchart");
		const cls = label.getAttribute("class")!;
		assert.ok(cls.includes("text-[11px]") && cls.includes("text-muted-foreground"));
		assert.ok(!cls.includes("#"), "no hard-coded color — every theme reuses the muted token");
	});

	it("stays absent for plain, failed, annotated and half-labelled outputs", () => {
		for (const output of [
			{ svg: SVG },
			{ svg: "", diagramType: "flowchart", diagramTitle: "Flowchart" },
			{ svg: SVG, image: { path: "/a.png", snapshotId: "snap" } },
			{ svg: SVG, diagramType: "flowchart" },
			{ svg: SVG, diagramTitle: "Flowchart" },
		]) {
			assert.ok(!render(output).includes('data-testid="visual-diagram-type"'), JSON.stringify(output));
		}
	});
});
