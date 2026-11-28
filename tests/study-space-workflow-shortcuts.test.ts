/** 02-T148 — pure workflow shortcut + pinch helpers (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyStudySpace } from "../src/core/study-space/layout.ts";
import {
	activeWorkflow,
	PINCH_ZOOM_THRESHOLD,
	workflowReducer,
	workflowSwitchDirection,
	zoomStepFromPinch,
	type Workflow,
	type WorkflowState,
} from "../src/core/study-space/workflows.ts";

type KeyEvent = {
	key?: string;
	ctrlKey?: boolean;
	altKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
};

const key = (over: KeyEvent = {}): KeyEvent => ({
	key: "ArrowLeft", ctrlKey: true, altKey: true, metaKey: false, shiftKey: false, ...over,
});

const wf = (id: string, name: string): Workflow => ({ id, name, grid: emptyStudySpace() });
const root = (workflows: Workflow[], active = workflows[0]!.id, zoom: WorkflowState["zoom"] = "grid"): WorkflowState => ({
	workflows, activeWorkflowId: active, zoom,
});

describe("02-T148 — workflowSwitchDirection exact-modifier detection", () => {
	it("accepts Ctrl+Alt+ArrowLeft/Right", () => {
		assert.equal(workflowSwitchDirection(key({ key: "ArrowLeft" })), -1);
		assert.equal(workflowSwitchDirection(key({ key: "ArrowRight" })), 1);
		// Lower-case keys are accepted too (the pure helper lower-cases `key`).
		assert.equal(workflowSwitchDirection(key({ key: "arrowleft" })), -1);
		assert.equal(workflowSwitchDirection(key({ key: "arrowright" })), 1);
	});

	it("rejects every other chord and key", () => {
		assert.equal(workflowSwitchDirection(key({ ctrlKey: false })), null, "Alt only is not enough");
		assert.equal(workflowSwitchDirection(key({ altKey: false })), null, "Ctrl only is not enough");
		assert.equal(workflowSwitchDirection(key({ metaKey: true })), null, "Meta must be absent");
		assert.equal(workflowSwitchDirection(key({ shiftKey: true })), null, "Shift must be absent");
		assert.equal(workflowSwitchDirection(key({ key: "ArrowUp" })), null);
		assert.equal(workflowSwitchDirection(key({ key: "ArrowDown" })), null);
		assert.equal(workflowSwitchDirection(key({ key: "a" })), null);
		assert.equal(workflowSwitchDirection(key({ key: "" })), null);
		assert.equal(workflowSwitchDirection(null), null);
		assert.equal(workflowSwitchDirection(undefined), null);
		assert.equal(workflowSwitchDirection({ ctrlKey: true, altKey: true }), null, "no key is a no-op");
	});

	it("wraps at both ends via switchWorkflow", () => {
		const state = root([wf("wf-1", "A"), wf("wf-2", "B"), wf("wf-3", "C")], "wf-1", "workflows");
		const prev = workflowReducer(state, { type: "switchWorkflow", direction: workflowSwitchDirection(key({ key: "ArrowLeft" }))! });
		assert.equal(prev.activeWorkflowId, "wf-3", "left from the first wraps to the last");
		assert.equal(prev.zoom, "grid");
		const next = workflowReducer(root(state.workflows, "wf-3"), { type: "switchWorkflow", direction: workflowSwitchDirection(key({ key: "ArrowRight" }))! });
		assert.equal(next.activeWorkflowId, "wf-1", "right from the last wraps to the first");
		assert.equal(next.zoom, "grid");
	});
});

describe("02-T148 — zoomStepFromPinch", () => {
	it("accumulates pixel-mode deltas and fires at the threshold", () => {
		let acc = 0;
		let step = zoomStepFromPinch(50, 0, acc);
		assert.equal(step.fired, false);
		assert.equal(step.acc, 50);
		acc = step.acc;
		step = zoomStepFromPinch(50, 0, acc);
		assert.equal(step.fired, true);
		assert.equal(step.acc, 0, "the accumulator resets after a step");
		assert.equal(step.dir, 1, "positive delta means zoom out");
	});

	it("converts line-mode deltas by 16 pixels", () => {
		const step = zoomStepFromPinch(5, 1, 0); // 5 lines * 16 = 80px
		assert.equal(step.fired, true);
		assert.equal(step.dir, 1);
		assert.equal(zoomStepFromPinch(4, 1, 0).fired, false, "64px stays below the threshold");
	});

	it("fires zoom-in on negative deltas and ignores NaN", () => {
		const out = zoomStepFromPinch(-90, 0, 0);
		assert.equal(out.fired, true);
		assert.equal(out.dir, -1, "negative delta means zoom in");
		assert.equal(out.acc, 0);
		const ignored = zoomStepFromPinch(Number.NaN, 0, 0);
		assert.equal(ignored.fired, false);
		assert.equal(ignored.acc, 0);
		assert.equal(zoomStepFromPinch(Infinity, 0, 0).acc, 0, "non-finite deltas are treated as zero");
	});

	it("uses the shared 80px threshold", () => {
		assert.equal(PINCH_ZOOM_THRESHOLD, 80);
		assert.equal(zoomStepFromPinch(79, 0, 0).fired, false);
		assert.equal(zoomStepFromPinch(80, 0, 0).fired, true);
	});
});

describe("02-T148 — zoomOut / zoomIn stage order", () => {
	it("walks grid → overview → workflows and back, staying at the ends", () => {
		let state = root([wf("wf-1", "A")]);
		assert.equal(state.zoom, "grid");
		state = workflowReducer(state, { type: "zoomOut" });
		assert.equal(state.zoom, "overview");
		state = workflowReducer(state, { type: "zoomOut" });
		assert.equal(state.zoom, "workflows");
		assert.equal(workflowReducer(state, { type: "zoomOut" }), state, "stays at workflows");
		state = workflowReducer(state, { type: "zoomIn" });
		assert.equal(state.zoom, "overview");
		state = workflowReducer(state, { type: "zoomIn" });
		assert.equal(state.zoom, "grid");
		assert.equal(workflowReducer(state, { type: "zoomIn" }), state, "stays at grid");
	});

	it("selecting or switching a workflow always returns to grid", () => {
		const state = root([wf("wf-1", "A"), wf("wf-2", "B")], "wf-1", "workflows");
		assert.equal(workflowReducer(state, { type: "selectWorkflow", id: "wf-2" }).zoom, "grid");
		assert.equal(workflowReducer(state, { type: "switchWorkflow", direction: 1 }).zoom, "grid");
		assert.equal(activeWorkflow(state).id, "wf-1", "activeWorkflow resolves the active id");
	});
});
