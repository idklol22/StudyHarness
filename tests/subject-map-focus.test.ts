/**
 * Pure tests for subject-page click focus (components/study/subject-map-focus.ts).
 * No DOM, no canvas, no React: just the branch dimming, fade ramp and camera
 * glide targets the component applies through `applyCamera`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FOCUS_MIN_FIT } from "../components/graph-3d-layout.ts";
import {
	FOCUS_FADE_MS,
	MAP_FOCUS_ZOOM,
	focusAction,
	focusAlpha,
	focusCameraForNode,
	mapFocusEffect,
	type FocusLink,
	type FocusNode,
} from "../components/study/subject-map-focus.ts";
import type { MapCamera, MapSize } from "../components/study/subject-map-zoom.ts";

const subject = (id = "s"): FocusNode => ({ id, kind: "subject" });
const topic = (id: string, parent = "s"): FocusNode => ({ id, kind: "topic", parentId: parent });
const idea = (id: string, parent = "t"): FocusNode => ({ id, kind: "idea", parentId: parent });
const link = (id: string, from: string, to: string, kind: FocusLink["kind"]): FocusLink => ({ id, from, to, kind });

describe("mapFocusEffect — branch", () => {
	it("includes the clicked node, its ancestors and all descendants", () => {
		const nodes = [
			subject(), topic("t"), idea("t-i0"), idea("t-i1"),
			subject("s2"), topic("t2", "s2"), idea("t2-i0", "t2"),
		];
		const effect = mapFocusEffect(nodes, [], "t-i0");
		assert.deepEqual([...effect.branch].sort(), ["s", "t", "t-i0"]);
		assert.equal(effect.glowId, "t-i0");
	});

	it("walks more than one ancestor level", () => {
		const nodes = [subject(), topic("t"), idea("t-i0"), { id: "t-i0-leaf", kind: "idea" as const, parentId: "t-i0" }];
		const effect = mapFocusEffect(nodes, [], "t-i0-leaf");
		assert.deepEqual([...effect.branch].sort(), ["s", "t", "t-i0", "t-i0-leaf"]);
	});

	it("dims every node outside the branch", () => {
		const nodes = [subject(), topic("t"), idea("t-i0"), subject("s2"), topic("t2", "s2")];
		const effect = mapFocusEffect(nodes, [], "t");
		assert.deepEqual([...effect.dimmed].sort(), ["s2", "t2"]);
	});

	it("brightens hub/leaf links with both endpoints in the branch, never cross links", () => {
		const nodes = [subject(), topic("t"), idea("t-i0"), subject("s2")];
		const links = [
			link("hub", "s", "t", "hub"),
			link("leaf", "t", "t-i0", "leaf"),
			link("cross", "s", "s2", "cross"),
			link("outside", "s2", "t-i0", "leaf"),
		];
		const effect = mapFocusEffect(nodes, links, "t");
		assert.deepEqual([...effect.brightLinks].sort(), ["hub", "leaf"]);
		assert.equal(effect.brightLinks.has("cross"), false);
		assert.equal(effect.brightLinks.has("outside"), false);
	});

	it("never brightens a cross link even when both endpoints are in the branch", () => {
		const effect = mapFocusEffect(
			[subject(), topic("t"), topic("t2")],
			[link("cross", "t", "t2", "cross")],
			"s",
		);
		assert.equal(effect.brightLinks.size, 0);
	});
});

describe("mapFocusEffect — clearing", () => {
	it("returns empty sets and a null glow for null focus", () => {
		const nodes = [subject(), topic("t"), idea("t-i0")];
		const links = [link("hub", "s", "t", "hub"), link("leaf", "t", "t-i0", "leaf")];
		const effect = mapFocusEffect(nodes, links, null);
		assert.equal(effect.branch.size, 0);
		assert.equal(effect.dimmed.size, 0);
		assert.equal(effect.brightLinks.size, 0);
		assert.equal(effect.glowId, null);
	});

	it("clears safely for an unknown id", () => {
		const effect = mapFocusEffect([subject()], [], "missing");
		assert.equal(effect.branch.size, 0);
		assert.equal(effect.glowId, null);
	});
});

describe("focusAlpha", () => {
	it("is 0 at the start, 1 at the end, 0.5 at the midpoint", () => {
		assert.equal(focusAlpha(0, true), 0);
		assert.equal(focusAlpha(FOCUS_FADE_MS, true), 1);
		assert.equal(focusAlpha(FOCUS_FADE_MS / 2, true), 0.5);
	});

	it("clamps outside the ramp", () => {
		assert.equal(focusAlpha(-50, true), 0);
		assert.equal(focusAlpha(FOCUS_FADE_MS + 100, true), 1);
	});

	it("reverses on exit (clearing fades out)", () => {
		assert.equal(focusAlpha(0, false), 1);
		assert.equal(focusAlpha(FOCUS_FADE_MS / 2, false), 0.5);
		assert.equal(focusAlpha(FOCUS_FADE_MS, false), 0);
	});

	it("reduced motion jumps by passing elapsed >= 300", () => {
		assert.equal(focusAlpha(300, true), 1);
		assert.equal(focusAlpha(1000, false), 0);
	});
});

describe("focusCameraForNode", () => {
	const size: MapSize = { w: 1000, h: 800 };
	const current: MapCamera = { zoom: 0.5, centerX: 10, centerY: -20 };
	const fit = 1;

	it("centres the node and zooms in by 2x the fit zoom", () => {
		const next = focusCameraForNode(current, { x: 123, y: -45 }, size, fit, "topic");
		assert.equal(next.centerX, 123);
		assert.equal(next.centerY, -45);
		assert.equal(next.zoom, fit * MAP_FOCUS_ZOOM);
	});

	it("never zooms out below the fit zoom", () => {
		const next = focusCameraForNode({ zoom: 0.01, centerX: 0, centerY: 0 }, { x: 1, y: 2 }, size, 1, "topic");
		assert.equal(next.zoom, MAP_FOCUS_ZOOM); // the 2x focus floor, never the current 0.01
	});

	it("respects the per-kind cap floor / ratio", () => {
		for (const kind of ["subject", "topic", "idea"] as const) {
			const cap = fit / FOCUS_MIN_FIT[kind];
			// A very high current zoom is clamped to the kind's cap.
			const next = focusCameraForNode({ zoom: 1e6, centerX: 0, centerY: 0 }, { x: 0, y: 0 }, size, fit, kind);
			assert.equal(next.zoom, cap);
		}
	});

	it("never zooms out below the fit zoom", () => {
		const low = focusCameraForNode({ zoom: 0.01, centerX: 0, centerY: 0 }, { x: 0, y: 0 }, size, 2, "subject");
		assert.ok(low.zoom >= 2, "at least the fit zoom, never the tiny current zoom");
		// A current zoom above the focus target is preserved (never zoomed out).
		const high = focusCameraForNode({ zoom: 4, centerX: 0, centerY: 0 }, { x: 0, y: 0 }, size, 2, "idea");
		assert.equal(high.zoom, 4);
	});

	it("returns current unchanged for non-finite node coords, zero size or non-positive fit", () => {
		assert.equal(focusCameraForNode(current, { x: Number.NaN, y: 0 }, size, fit, "topic"), current);
		assert.equal(focusCameraForNode(current, { x: 0, y: Infinity }, size, fit, "topic"), current);
		assert.equal(focusCameraForNode(current, { x: 0, y: 0 }, { w: 0, h: 800 }, fit, "topic"), current);
		assert.equal(focusCameraForNode(current, { x: 0, y: 0 }, { w: 1000, h: 0 }, fit, "topic"), current);
		assert.equal(focusCameraForNode(current, { x: 0, y: 0 }, size, 0, "topic"), current);
		assert.equal(focusCameraForNode({ zoom: 0, centerX: 0, centerY: 0 }, { x: 0, y: 0 }, size, fit, "topic").zoom, 0);
	});
});

describe("focusAction — single open decision", () => {
	it("opens a double-click or the same focused node; focuses another node", () => {
		assert.equal(focusAction(null, "t", false), "focus");
		assert.equal(focusAction("t", "t", false), "open");
		assert.equal(focusAction(null, "t", true), "open");
		assert.equal(focusAction("t1", "t2", false), "focus");
	});
});
