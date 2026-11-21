/**
 * Pure tests for the 2D subject map's fit math (components/study/subject-map-fit.ts).
 * No DOM, no canvas — just the camera values the force-graph call site applies,
 * with the reported off-origin bbox as the headline case.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FIT_ZOOM_MAX } from "../components/pan-zoom.ts";
import { fitView, type Bbox2 } from "../components/study/subject-map-fit.ts";

// An off-origin box, like the post-warmup graph after forceCenter re-centres it.
const bbox: Bbox2 = { x: [100, 500], y: [-50, 150] };

describe("fitView — bails", () => {
	it("returns null when the bbox is missing", () => {
		assert.equal(fitView(null, 1000, 800, 20), null);
	});

	it("returns null for a zero or padding-swallowed viewport", () => {
		assert.equal(fitView(bbox, 0, 800, 20), null);
		assert.equal(fitView(bbox, 1000, 0, 20), null);
		assert.equal(fitView(bbox, 40, 800, 20), null); // w <= 2p
		assert.equal(fitView(bbox, 1000, 40, 20), null); // h <= 2p
	});

	it("returns null for any non-finite input", () => {
		assert.equal(fitView(bbox, Number.NaN, 800, 20), null);
		assert.equal(fitView(bbox, 1000, Number.POSITIVE_INFINITY, 20), null);
		assert.equal(fitView(bbox, 1000, 800, Number.NaN), null);
		assert.equal(fitView({ x: [Number.NaN, 500], y: [-50, 150] }, 1000, 800, 20), null);
		assert.equal(fitView({ x: [100, 500], y: [-50, Number.NEGATIVE_INFINITY] }, 1000, 800, 20), null);
	});
});

describe("fitView — geometry", () => {
	it("centres an off-origin bbox on its midpoint, not on (0,0)", () => {
		const view = fitView(bbox, 1000, 600, 20);
		assert.ok(view);
		assert.equal(view.centerX, 300);
		assert.equal(view.centerY, 50);
		assert.ok(view.zoom > 0);
	});

	it("binds on height for a wide viewport", () => {
		const view = fitView(bbox, 1600, 300, 20);
		assert.ok(view);
		assert.equal(view.zoom, (300 - 2 * 20) / 200);
	});

	it("binds on width for a tall viewport", () => {
		const view = fitView(bbox, 400, 1600, 20);
		assert.ok(view);
		assert.equal(view.zoom, (400 - 2 * 20) / 400);
	});

	it("honours padding on the binding axis", () => {
		const loose = fitView(bbox, 600, 400, 10);
		const tight = fitView(bbox, 600, 400, 30);
		assert.ok(loose && tight);
		assert.equal(loose.zoom, (600 - 2 * 10) / 400);
		assert.equal(tight.zoom, (600 - 2 * 30) / 400);
		assert.ok(tight.zoom < loose.zoom);
	});

	it("caps the fit at FIT_ZOOM_MAX so a tiny box never blows up", () => {
		const view = fitView({ x: [0, 1], y: [0, 1] }, 1000, 1000, 18);
		assert.ok(view);
		assert.equal(view.zoom, FIT_ZOOM_MAX);
	});

	it("floors the zoom at 0.02 for a huge bbox", () => {
		const huge: Bbox2 = { x: [0, 1e6], y: [0, 1e6] };
		const view = fitView(huge, 100, 100, 10);
		assert.ok(view);
		assert.equal(view.zoom, 0.02);
	});

	it("returns a finite capped zoom for a single node / zero-extent bbox", () => {
		const view = fitView({ x: [7, 7], y: [-3, -3] }, 400, 400, 18);
		assert.ok(view);
		assert.equal(view.centerX, 7);
		assert.equal(view.centerY, -3);
		assert.ok(Number.isFinite(view.zoom));
		assert.equal(view.zoom, FIT_ZOOM_MAX);
	});

	it("never returns a negative zoom, even for a reversed bbox", () => {
		const view = fitView({ x: [500, 100], y: [150, -50] }, 800, 600, 20);
		assert.ok(view);
		assert.ok(view.zoom >= 0.02);
		assert.equal(view.centerX, 300);
		assert.equal(view.centerY, 50);
	});

	it("is deterministic: identical inputs give an identical result", () => {
		assert.deepEqual(fitView(bbox, 1000, 600, 20), fitView(bbox, 1000, 600, 20));
	});
});
