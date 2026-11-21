/**
 * Pure tests for the 2D subject map camera math (components/study/subject-map-zoom.ts).
 * No DOM, no canvas, no React: just the camera values the component applies to
 * force-graph via `zoom`/`centerAt`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ZOOM_MAX } from "../components/pan-zoom.ts";
import {
	MAP_ZOOM_MIN,
	ZOOM_STEP,
	cameraForResize,
	wheelFactor,
	zoomAtPoint,
	zoomByPinch,
	type MapCamera,
	type MapPoint,
	type MapSize,
} from "../components/study/subject-map-zoom.ts";

const size: MapSize = { w: 1000, h: 800 };
const camera: MapCamera = { zoom: 1, centerX: 40, centerY: -15 };
const focus: MapPoint = { x: 720, y: 240 }; // deliberately off-centre

/** graph = centre + (screen - size/2) / zoom (the forward transform). */
function graphAt(c: MapCamera, p: MapPoint, s: MapSize): MapPoint {
	return { x: c.centerX + (p.x - s.w / 2) / c.zoom, y: c.centerY + (p.y - s.h / 2) / c.zoom };
}

/** screen = size/2 + (graph - centre) * zoom (the inverse transform). */
function screenAt(c: MapCamera, p: MapPoint, s: MapSize): MapPoint {
	return { x: s.w / 2 + (p.x - c.centerX) * c.zoom, y: s.h / 2 + (p.y - c.centerY) * c.zoom };
}

function close(actual: number, expected: number, epsilon = 1e-9): void {
	assert.ok(Math.abs(actual - expected) < epsilon, `${actual} !== ${expected}`);
}

describe("zoomAtPoint — anchoring", () => {
	it("keeps the graph point under the cursor fixed (forward and inverse agree)", () => {
		for (const factor of [1.25, 0.8, 2, 0.5, 3.7]) {
			const before = graphAt(camera, focus, size);
			const after = zoomAtPoint(camera, factor, focus, size, MAP_ZOOM_MIN);
			const deferred = graphAt(after, focus, size);
			close(deferred.x, before.x);
			close(deferred.y, before.y);
			// And the inverse transform must land back on the same screen point.
			const screen = screenAt(after, before, size);
			close(screen.x, focus.x);
			close(screen.y, focus.y);
			close(after.zoom, camera.zoom * factor);
		}
	});

	it("anchors from an off-origin viewport centre, not from (0,0)", () => {
		const c: MapCamera = { zoom: 2, centerX: 123, centerY: -77 };
		const p: MapPoint = { x: 900, y: 100 };
		const before = graphAt(c, p, size);
		const after = zoomAtPoint(c, 1.5, p, size, MAP_ZOOM_MIN);
		close(graphAt(after, p, size).x, before.x);
		close(graphAt(after, p, size).y, before.y);
		// A naive centre-based zoom would leave the centre untouched; anchoring must move it.
		assert.notEqual(after.centerX, c.centerX);
		assert.notEqual(after.centerY, c.centerY);
	});

	it("moves the centre toward a point left/above centre", () => {
		const p: MapPoint = { x: 100, y: 100 };
		const after = zoomAtPoint(camera, 2, p, size, MAP_ZOOM_MIN);
		assert.ok(after.centerX < camera.centerX, "left-side focus pulls the centre left");
		assert.ok(after.centerY < camera.centerY, "top-side focus pulls the centre up");
	});
});

describe("zoomAtPoint — clamps and invalid input", () => {
	it("returns the same object for factor 1", () => {
		const same = zoomAtPoint(camera, 1, focus, size, MAP_ZOOM_MIN);
		assert.equal(same, camera);
	});

	it("clamps to the floor and to ZOOM_MAX", () => {
		const floored = zoomAtPoint(camera, 0.0001, focus, size, MAP_ZOOM_MIN);
		close(floored.zoom, MAP_ZOOM_MIN);
		const ceiling = 2;
		const capped = zoomAtPoint(camera, 100, focus, size, MAP_ZOOM_MIN, ceiling);
		close(capped.zoom, ceiling);
		close(zoomAtPoint(camera, 100, focus, size, MAP_ZOOM_MIN).zoom, ZOOM_MAX);
	});

	it("returns the same object when the clamp is a no-op", () => {
		const atFloor: MapCamera = { zoom: MAP_ZOOM_MIN, centerX: 0, centerY: 0 };
		assert.equal(zoomAtPoint(atFloor, 0.5, focus, size, MAP_ZOOM_MIN), atFloor);
		const atCeiling: MapCamera = { zoom: ZOOM_MAX, centerX: 0, centerY: 0 };
		assert.equal(zoomAtPoint(atCeiling, 5, focus, size, MAP_ZOOM_MIN), atCeiling);
	});

	it("returns the input camera for NaN/zero-size/non-positive-factor input", () => {
		assert.equal(zoomAtPoint(camera, Number.NaN, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 0, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, -2, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, focus, { w: 0, h: 800 }, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, focus, { w: 1000, h: 0 }, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, { x: Number.NaN, y: 0 }, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint({ zoom: 0, centerX: 0, centerY: 0 }, 2, focus, size, MAP_ZOOM_MIN).zoom, 0);
		assert.equal(zoomAtPoint(camera, 2, focus, size, Number.NaN), camera);
	});
});

describe("zoomByPinch", () => {
	it("doubles zoom when the distance doubles, anchored at the midpoint", () => {
		const mid: MapPoint = { x: 300, y: 600 };
		const before = graphAt(camera, mid, size);
		const after = zoomByPinch(camera, 100, 200, mid, size, MAP_ZOOM_MIN);
		close(after.zoom, camera.zoom * 2);
		close(graphAt(after, mid, size).x, before.x);
		close(graphAt(after, mid, size).y, before.y);
	});

	it("shrinks zoom when the distance shrinks", () => {
		const after = zoomByPinch(camera, 200, 100, focus, size, MAP_ZOOM_MIN);
		close(after.zoom, camera.zoom / 2);
	});

	it("is a no-op for degenerate or invalid distances", () => {
		assert.equal(zoomByPinch(camera, 0, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, 100, 0, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, -1, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, Number.NaN, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, 100, 100, focus, size, MAP_ZOOM_MIN), camera); // same distance -> factor 1
	});

	it("respects the clamp", () => {
		close(zoomByPinch(camera, 10, 10000, focus, size, MAP_ZOOM_MIN).zoom, ZOOM_MAX);
		close(zoomByPinch(camera, 10000, 10, focus, size, MAP_ZOOM_MIN).zoom, MAP_ZOOM_MIN);
	});
});

describe("wheelFactor", () => {
	it("treats deltaMode 0 as pixels", () => {
		close(wheelFactor(100, 0, 800), Math.exp(-100 * 0.002));
		close(wheelFactor(-100, 0, 800), Math.exp(100 * 0.002));
	});

	it("converts line and page deltaModes to pixels", () => {
		close(wheelFactor(3, 1, 800), Math.exp(-48 * 0.002)); // 3 * 16
		close(wheelFactor(0.25, 2, 800), Math.exp(-120 * 0.002)); // 0.25*800=200 -> capped at 120
		close(wheelFactor(0.1, 2, 800), Math.exp(-80 * 0.002)); // 0.1*800=80
	});

	it("caps at ±120 pixels", () => {
		close(wheelFactor(10000, 0, 800), wheelFactor(120, 0, 800));
		close(wheelFactor(-10000, 0, 800), wheelFactor(-120, 0, 800));
	});

	it("has the right sign and is 1 for zero delta", () => {
		assert.ok(wheelFactor(120, 0, 800) < 1, "positive delta zooms out");
		assert.ok(wheelFactor(-120, 0, 800) > 1, "negative delta zooms in");
		close(wheelFactor(0, 0, 800), 1);
	});

	it("returns 1 for non-finite input", () => {
		assert.equal(wheelFactor(Number.NaN, 0, 800), 1);
		assert.equal(wheelFactor(100, 0, Number.NaN), 1);
		assert.equal(wheelFactor(100, Number.NaN, 800), 1);
	});
});

describe("cameraForResize", () => {
	const from: MapSize = { w: 1000, h: 800 };
	const to: MapSize = { w: 600, h: 900 };

	it("preserves the centre and zoom when already above the new floor", () => {
		const c: MapCamera = { zoom: 1, centerX: 40, centerY: -15 };
		const next = cameraForResize(c, from, to, MAP_ZOOM_MIN);
		assert.equal(next, c);
	});

	it("raises the zoom to the new floor without refitting the centre", () => {
		const c: MapCamera = { zoom: 0.1, centerX: 40, centerY: -15 };
		const next = cameraForResize(c, from, to, 0.3);
		close(next.zoom, 0.3);
		assert.equal(next.centerX, 40);
		assert.equal(next.centerY, -15);
	});

	it("never refits: a viewport aspect change alone does not move the centre", () => {
		const c: MapCamera = { zoom: 0.8, centerX: 1000, centerY: -2000 };
		const next = cameraForResize(c, from, to, MAP_ZOOM_MIN);
		assert.equal(next.centerX, c.centerX);
		assert.equal(next.centerY, c.centerY);
		assert.equal(next.zoom, c.zoom);
	});

	it("returns the input for invalid input", () => {
		assert.equal(cameraForResize(camera, from, to, Number.NaN), camera);
		assert.equal(cameraForResize(camera, { w: 0, h: 0 }, to, MAP_ZOOM_MIN), camera);
		assert.equal(cameraForResize(camera, from, { w: 1000, h: 0 }, MAP_ZOOM_MIN), camera);
	});
});

describe("constants", () => {
	it("exposes the documented floor and step", () => {
		assert.equal(MAP_ZOOM_MIN, 0.05);
		assert.equal(ZOOM_STEP, 1.25);
	});
});

// The force-graph-backed component cannot be rendered under node:test (it
// imports canvas/d3 at runtime and needs a real layout), so assert its wiring
// against the source instead. This project uses source-smoke assertions elsewhere.
describe("component wiring (source smoke)", () => {
	const source = readFileSync(new URL("../components/study/subject-map.tsx", import.meta.url), "utf8");

	it("renders three theme-token controls with icons, labels, titles and testids", () => {
		for (const token of [
			'data-testid="subject-map-zoom-in"', 'data-testid="subject-map-zoom-out"', 'data-testid="subject-map-fit"',
			'aria-label="Zoom in (+)"', 'aria-label="Zoom out (-)"', 'aria-label="Fit (0)"',
			'title="Zoom in (+)"', 'title="Zoom out (-)"', 'title="Fit (0)"',
			"<ZoomIn", "<ZoomOut", "<Maximize2",
			"h-7 w-7", "gap-1", "z-20", "lh-no-drag",
			"border-border bg-card/90 text-muted-foreground", "hover:text-foreground", "focus-visible:ring-2 focus-visible:ring-ring",
		]) assert.ok(source.includes(token), token);
	});

	it("routes every zoom path through one camera ref and applyCamera", () => {
		for (const token of [
			"const cameraRef = useRef<MapCamera>", "const applyCamera = useCallback",
			"g.zoom(next.zoom, ms)", "g.centerAt(next.centerX, next.centerY, ms)",
			"wheelFactor(e.deltaY, e.deltaMode, rect.height)", "zoomAtPoint(cameraRef.current, factor, focus",
			"zoomByPinch(cameraRef.current, prev.distance, next.distance",
			"cameraForResize(cameraRef.current, resizeFrom.current, now, floor)",
			"g.minZoom(floor).maxZoom(ZOOM_MAX)",
		]) assert.ok(source.includes(token), token);
		assert.equal(source.includes("minZoom.current"), false, "no stale floor ref");
		assert.equal(source.includes("zoom.current"), false, "no stale zoom ref");
	});

	it("captures non-passive wheel/pinch events and never zooms over the idea card", () => {
		for (const token of [
			'addEventListener("wheel", onWheel, { capture: true, passive: false })',
			'addEventListener("touchstart", onStart, { capture: true, passive: false })',
			'addEventListener("touchmove", onMove, { capture: true, passive: false })',
			'addEventListener("touchend", onEnd, { capture: true, passive: false })',
			'addEventListener("touchcancel", onEnd, { capture: true, passive: false })',
			'closest(\'[data-testid="map-idea-card"]\')',
			"stopPropagation()", "preventDefault()",
		]) assert.ok(source.includes(token), token);
	});

	it("handles +/-/=/_/0/f keys but ignores typing targets and modified shortcuts", () => {
		for (const token of [
			'key !== "+" && key !== "=" && key !== "-" && key !== "_" && key !== "0" && key !== "f"',
			"isContentEditable", "/^(INPUT|TEXTAREA|SELECT)$/", "e.metaKey || e.ctrlKey || e.altKey",
			"ZOOM_STEP", "fitRef.current()", "zoomStep(key === \"+\" || key === \"=\" ? 1 : -1)",
		]) assert.ok(source.includes(token), token);
	});
});
