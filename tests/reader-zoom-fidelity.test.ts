import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	combinedTextScale,
	cssScaleFactor,
	effectiveBackingScale,
	needsImmediateRender,
	pageZoomScrollDelta,
	zoomAnchorOffset,
} from "../lib/reader-zoom.ts";

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !== ${expected}`);

describe("reader zoom scale invariants", () => {
	it("splits the target scale into committed scale and CSS factor", () => {
		close(cssScaleFactor(0.25, 0.25), 1);
		close(cssScaleFactor(5, 0.25), 20);
		close(cssScaleFactor(0.25, 5), 0.05);
		close(cssScaleFactor(1, 2.5), 0.4);
		close(cssScaleFactor(2.5, 1), 2.5);
	});

	it("recombines committed scale and factor to the target at every frame", () => {
		for (const renderScale of [0.25, 1, 2.5, 5]) {
			for (const scale of [0.25, 1, 2.5, 5]) {
				close(combinedTextScale(renderScale, cssScaleFactor(scale, renderScale)), scale);
			}
		}
		close(combinedTextScale(1, 1), 1);
		close(combinedTextScale(2.5, 2), 5);
	});
});

describe("reader zoom backing store", () => {
	it("reports backing pixels per CSS pixel at dpr 1 and 2", () => {
		close(effectiveBackingScale(1, 1, 1), 1);
		close(effectiveBackingScale(1, 1, 2), 2);
		close(effectiveBackingScale(5, 1, 1), 0.2);
		close(effectiveBackingScale(5, 1, 2), 0.4);
		close(effectiveBackingScale(2.5, 2.5, 2), 2);
	});

	it("renders immediately only when the committed canvas would be under 1x", () => {
		assert.equal(needsImmediateRender(5, 1, 1), true);
		assert.equal(needsImmediateRender(1.1, 1, 2), false);
		assert.equal(needsImmediateRender(1, 1, 1), false);
		assert.equal(needsImmediateRender(5, 1, 2), true);
		assert.equal(needsImmediateRender(0.25, 1, 1), false);
	});
});

describe("reader zoom anchoring", () => {
	it("keeps the x document point fixed at 500%", () => {
		close(zoomAnchorOffset(100, 200, 1, 5), 1300);
		close(zoomAnchorOffset(1300, 200, 5, 1), 100);
		// content x before = 300; after = 1300 + 200 = 1500 = 300 * 5.
		close(zoomAnchorOffset(100, 200, 1, 5) + 200, (100 + 200) * 5);
	});

	it("keeps the y document point fixed at 500% even after scrolling to another page", () => {
		// Page 1 is 800px tall; scrollTop 900 means the cursor is over page 2.
		close(zoomAnchorOffset(900, 120, 1, 5), 4980);
		close(zoomAnchorOffset(4980, 120, 5, 1), 900);
		close(zoomAnchorOffset(900, 120, 1, 5) + 120, (900 + 120) * 5);
	});

	it("anchors to the page rect so fixed gaps and padding cannot shift the word", () => {
		// Pre-zoom page 2 rect at 100%; cursor at (250, 300) sits at 25%/50%.
		const before = { left: 100, top: -100, width: 600, height: 800 };
		const fractionX = (250 - before.left) / before.width; // 0.25
		const fractionY = (300 - before.top) / before.height; // 0.5
		// At 500% the same page is 3000x4000 and its top moved above the viewport.
		const after = { left: 100, top: -2600, width: 3000, height: 4000 };
		const delta = pageZoomScrollDelta(after, 250, 300, fractionX, fractionY);
		close(delta.left, 600);
		close(delta.top, -900);
		// Applying the delta puts the original fractional point back under the cursor.
		close(after.left - delta.left + fractionX * after.width, 250);
		close(after.top - delta.top + fractionY * after.height, 300);
	});

	it("leaves scroll alone when the page rect has no size", () => {
		assert.deepEqual(pageZoomScrollDelta({ left: 0, top: 0, width: 0, height: 800 }, 10, 10, 0.5, 0.5), { left: 0, top: 0 });
		assert.deepEqual(pageZoomScrollDelta({ left: 0, top: 0, width: 600, height: 0 }, 10, 10, 0.5, 0.5), { left: 0, top: 0 });
	});
});
