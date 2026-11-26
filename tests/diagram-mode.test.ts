/**
 * T68 — Diagram Design mode in the visual maker. Deterministic: pure prompt
 * checks plus the scripted faux engine / fake headless seams from
 * demos.test.tsx (no network, no real Chrome).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	buildVisualSystemPrompt,
	LEARNER_IMAGE_HREF,
	LEARNER_IMAGE_INSTRUCTIONS,
	replaceSvgRequirements,
	runVisualMaker,
	VISUAL_INSTRUCTIONS,
} from "../src/agent/subagents/visual-maker.ts";
import { DIAGRAM_TYPES, diagramGuide } from "../src/agent/skills/diagram-design.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { LearnerImage } from "../src/agent/tools/learner-image.ts";

/** A scripted pi engine that snapshots every provider-facing context. */
function scriptedModel(
	turns: FauxResponseStep[],
	withImage = false,
): { engine: PiEngine; contexts: TranscriptContext[] } {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(turns);
	const base = faux.getModel();
	const contexts: TranscriptContext[] = [];
	return {
		contexts,
		engine: {
			model: withImage ? { ...base, input: ["text", "image"] } : base,
			streamFn: (model, context, options) => {
				contexts.push(structuredClone(context));
				return faux.streamSimple(model, context, options);
			},
		},
	};
}

function fakeHeadless(): HeadlessApi & { svgRenders: string[] } {
	const svgRenders: string[] = [];
	return {
		svgRenders,
		available: () => true,
		unavailableReason: () => null,
		runDemo: async () => {
			throw new Error("unexpected demo run");
		},
		renderSvg: async (svg) => {
			svgRenders.push(svg);
			// The loop decodes renders with the shared image processor.
			const canvas = createCanvas(1, 1);
			canvas.getContext("2d").fillRect(0, 0, 1, 1);
			return canvas.toBuffer("image/png");
		},
		renderPdfPages: async () => {
			throw new Error("unexpected pdf render");
		},
	};
}

function systemPrompt(context: TranscriptContext): string {
	const system = context.messages.find((message) => message.role === "system");
	assert.ok(system, "the system prompt is a leading system message");
	if (typeof system.content === "string") return system.content;
	return system.content
		.filter((part) => part.type === "text")
		.map((part) => (part as { text: string }).text)
		.join("\n");
}

const SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="white"/></svg>';

function writeRenderFinish(text: string, svg = SVG): FauxResponseStep[] {
	return [
		fauxAssistantMessage([fauxToolCall("write_svg", { svg }, { id: "w1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("render_svg", {}, { id: "r1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText(text)]),
	];
}

describe("buildVisualSystemPrompt (pure)", () => {
	it("plain mode returns the original instructions byte-for-byte", () => {
		const prompt = buildVisualSystemPrompt({});
		assert.equal(prompt, VISUAL_INSTRUCTIONS);
		assert.ok(prompt.includes("SVG requirements:"));
		assert.ok(!prompt.includes("Diagram Design mode"));
	});

	it("image mode ignores the guide and keeps the annotation prompt byte-for-byte", () => {
		const marker = "GUIDE_G_SHOULD_NOT_LEAK";
		const prompt = buildVisualSystemPrompt({ image: true, diagramGuide: marker });
		assert.equal(prompt, `${VISUAL_INSTRUCTIONS}\n\n${LEARNER_IMAGE_INSTRUCTIONS}`);
		assert.ok(!prompt.includes(marker));
	});

	it("diagram mode injects the full guide in place of the SVG requirements block", () => {
		const guide = "# Guide body\nDraw sparse diagrams.";
		const prompt = buildVisualSystemPrompt({ diagramGuide: guide });
		assert.ok(prompt.includes(guide));
		assert.ok(prompt.includes("Output ONLY the <svg>"));
		assert.ok(prompt.includes("font-family 'IBM Plex Sans', system-ui, sans-serif"));
		assert.ok(!prompt.includes("SVG requirements:"));
		assert.ok(!prompt.includes(LEARNER_IMAGE_INSTRUCTIONS));
		for (const kept of [
			"Your three tools:",
			"THE ONE RULE THAT MATTERS MOST:",
			"Workflow:",
			"Your FINAL message:",
		]) {
			assert.ok(prompt.includes(kept), `${kept} must survive unchanged`);
		}
		assert.ok(prompt.indexOf(guide) < prompt.indexOf("Your FINAL message:"));
	});

	it("replaceSvgRequirements splices only the marked block on a short fixture", () => {
		const fixture = "Intro\n\nSVG requirements:\n- one\n- two\n\nYour FINAL message: notes";
		assert.equal(
			replaceSvgRequirements(fixture, "REPLACEMENT\n\n"),
			"Intro\n\nREPLACEMENT\n\nYour FINAL message: notes",
		);
		assert.equal(replaceSvgRequirements("No block here.", "x"), "No block here.");
	});
});

describe("runVisualMaker in Diagram Design mode", () => {
	it("sends the real guide to the model and labels the delivered result", async () => {
		const guide = diagramGuide("flowchart");
		assert.ok(guide, "the real flowchart guide loads");
		const { engine, contexts } = scriptedModel(writeRenderFinish("Flowchart verified."));
		const result = await runVisualMaker(
			{ brief: "Draw the onboarding flow.", diagramType: "flowchart" },
			{ engine, headless: fakeHeadless() },
		);

		assert.ok(systemPrompt(contexts[0]!).includes(guide!), "the full guide is in the system prompt");
		assert.equal(result.svg, SVG);
		assert.equal(result.notes, "Flowchart verified.");
		assert.equal(result.diagramType, "flowchart");
		assert.equal(result.diagramTitle, DIAGRAM_TYPES.find((d) => d.id === "flowchart")?.title);
		assert.ok(result.diagramTitle && result.diagramTitle.length > 0);
	});

	it("unknown and traversal ids fall back to the plain prompt with no metadata", async () => {
		for (const id of ["not-a-type", "../style-guide"]) {
			const { engine, contexts } = scriptedModel(writeRenderFinish("Plain figure."));
			const result = await runVisualMaker({ brief: "b", diagramType: id }, { engine, headless: fakeHeadless() });
			assert.equal(systemPrompt(contexts[0]!), VISUAL_INSTRUCTIONS, id);
			assert.ok(!("diagramType" in result) && !("diagramTitle" in result), id);
		}
	});

	it("a learner image wins over diagramType: old prompt, no label, no bump", async () => {
		const canvas = createCanvas(4, 3);
		canvas.getContext("2d").fillRect(0, 0, 4, 3);
		const image: LearnerImage = {
			path: "/tmp/maker.png",
			snapshotId: "snapshot-id",
			mimeType: "image/png",
			data: canvas.toBuffer("image/png").toString("base64"),
			width: 4,
			height: 3,
		};
		const annotated = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><image href="${LEARNER_IMAGE_HREF}" x="0" y="0" width="4" height="3"/></svg>`;
		const { engine, contexts } = scriptedModel(writeRenderFinish("Circled the feature.", annotated), true);
		const result = await runVisualMaker(
			{ brief: "b", image, diagramType: "flowchart" },
			{ engine, headless: fakeHeadless() },
		);

		assert.equal(systemPrompt(contexts[0]!), `${VISUAL_INSTRUCTIONS}\n\n${LEARNER_IMAGE_INSTRUCTIONS}`);
		assert.equal(result.svg, annotated);
		assert.ok(!("diagramType" in result) && !("diagramTitle" in result));
		assert.deepEqual(result.image, { path: image.path, snapshotId: image.snapshotId });
	});

	it("defaults to 10 rounds in diagram mode; an explicit cap still wins", async () => {
		const tenTurns = Array.from({ length: 10 }, (_, i) =>
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: SVG }, { id: `w${i}` })], { stopReason: "toolUse" }),
		);
		const diagram = scriptedModel(tenTurns);
		const result = await runVisualMaker(
			{ brief: "b", diagramType: "flowchart" },
			{ engine: diagram.engine, headless: fakeHeadless() },
		);
		assert.equal(diagram.contexts.length, 10);
		assert.match(result.notes ?? "", /iteration limit \(10\)/);

		const capped = scriptedModel(tenTurns);
		const limited = await runVisualMaker(
			{ brief: "b", diagramType: "flowchart" },
			{ engine: capped.engine, headless: fakeHeadless(), maxIterations: 1 },
		);
		assert.equal(capped.contexts.length, 1);
		assert.match(limited.notes ?? "", /iteration limit \(1\)/);
	});

	it("still renders and looks at the final SVG before delivery", async () => {
		const { engine } = scriptedModel([
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: SVG }, { id: "w1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Done — but never looked.")]),
			fauxAssistantMessage([fauxText("Looked at it — correct.")]),
		]);
		const headless = fakeHeadless();
		const result = await runVisualMaker({ brief: "b", diagramType: "flowchart" }, { engine, headless });

		assert.equal(result.svg, SVG);
		assert.equal(result.notes, "Looked at it — correct.");
		assert.equal(headless.svgRenders.length, 1, "the unlooked-finish gate rendered the final SVG");
		assert.equal(result.diagramType, "flowchart");
	});
});
