/** Pure click-to-focus framing maths: bounding spheres, fill-based dolly distance, card offset. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_FIT_MARGIN, FIT_RADIUS_FLOOR, FRAME_FILL, STUDY_FIT_MARGIN, clusterBounds, fitDistance, fitTargetFrame, firstViewTarget, frameDistance, isStaleCamera, screenPixelsToWorld, subjectBounds } from "../components/graph-3d-layout.ts";

const close = (a: number, b: number, eps = 1e-9): void => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

describe("clusterBounds", () => {
	it("an empty cluster has no centre or extent", () => {
		assert.deepEqual(clusterBounds([]), { cx: 0, cy: 0, cz: 0, radius: 0 });
	});

	it("centres on the mean position and reaches the furthest node's surface", () => {
		assert.deepEqual(clusterBounds([{ x: 0, y: 0, z: 0, radius: 2 }, { x: 10, y: 0, z: 0, radius: 1 }]),
			{ cx: 5, cy: 0, cz: 0, radius: 7 });
	});

	it("works in 3D and ignores negative radii", () => {
		const b = clusterBounds([{ x: -3, y: 4, z: 0, radius: 1 }, { x: 3, y: -4, z: 12, radius: -5 }]);
		close(b.cx, 0); close(b.cy, 0); close(b.cz, 6);
		close(b.radius, Math.sqrt(61) + 1);
	});

	it("encloses every input sphere, including point nodes", () => {
		const nodes = [
			{ x: 10, y: -2, z: 3, radius: 4 }, { x: -8, y: 6, z: 1, radius: 2 },
			{ x: 0, y: 0, z: 9 }, { x: 1, y: 1, z: 1, radius: 3 },
		];
		const b = clusterBounds(nodes);
		for (const n of nodes) {
			assert.ok(Math.hypot(n.x - b.cx, n.y - b.cy, n.z - b.cz) + Math.max(0, n.radius ?? 0) <= b.radius + 1e-9);
		}
	});
});

describe("frameDistance", () => {
	it("is linear in the cluster radius", () => {
		close(frameDistance(200, 50, 0.7), 2 * frameDistance(100, 50, 0.7));
	});

	it("moves closer for a larger fill and for a wider field of view", () => {
		assert.ok(frameDistance(10, 50, FRAME_FILL.subject) < frameDistance(10, 50, FRAME_FILL.topic));
		assert.ok(frameDistance(10, 50, FRAME_FILL.topic) < frameDistance(10, 50, FRAME_FILL.idea));
		assert.ok(frameDistance(10, 60, 0.6) < frameDistance(10, 50, 0.6));
	});

	it("solves the sphere silhouette exactly", () => {
		const k = 0.6 * Math.tan((50 * Math.PI) / 360);
		close(frameDistance(12, 50, 0.6), 12 * Math.hypot(1, 1 / k));
	});

	it("projects a cluster diameter at the requested fraction of viewport height", () => {
		const radius = 12, fill = 0.5, dist = frameDistance(radius, 50, fill);
		const halfFov = (50 * Math.PI) / 360;
		const projectedRadius = radius / Math.sqrt(1 - (radius / dist) ** 2);
		close(projectedRadius / (dist * Math.tan(halfFov)), fill, 1e-12);
		assert.ok(dist > radius, "the camera stays outside the cluster");
	});

	it("returns 0 for degenerate input", () => {
		assert.equal(frameDistance(0, 50, 0.7), 0);
		assert.equal(frameDistance(10, 0, 0.7), 0);
		assert.equal(frameDistance(10, 50, -1), 0);
	});
});

describe("screenPixelsToWorld", () => {
	it("scales with pixels and distance, inversely with viewport height", () => {
		close(screenPixelsToWorld(190, 200, 50, 800), 2 * screenPixelsToWorld(190, 100, 50, 800));
		close(screenPixelsToWorld(190, 200, 50, 800), 2 * screenPixelsToWorld(95, 200, 50, 800));
		close(screenPixelsToWorld(190, 200, 50, 800), 0.5 * screenPixelsToWorld(190, 200, 50, 400));
		const expected = (190 * 2 * 200 * Math.tan((50 * Math.PI) / 360)) / 800;
		close(screenPixelsToWorld(190, 200, 50, 800), expected);
	});

	it("returns 0 for a viewport with no height", () => {
		assert.equal(screenPixelsToWorld(190, 200, 50, 0), 0);
	});
});

describe("first view", () => {
	it("uses a tight Study margin that frames closer than the old 1.3", () => {
		assert.equal(STUDY_FIT_MARGIN, 1.08);
		const radius = 300;
		assert.ok(fitDistance(radius, 50, 1.6, STUDY_FIT_MARGIN) < fitDistance(radius, 50, 1.6, 1.3));
	});

	it("targets the centre of the visible subject hubs, not the origin", () => {
		const b = subjectBounds([{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }]);
		assert.deepEqual(b, { cx: 50, cy: 0, cz: 0, radius: 50 });
		assert.deepEqual(firstViewTarget(b), [50, 0, 0]);
		assert.notDeepEqual(firstViewTarget(b), [0, 0, 0]);
	});

	it("keeps an empty subject's hub in the bounds alongside a populated one", () => {
		// applyVisible() keeps a hub visible when its group has no ideas; subjectViewBounds() then
		// includes it, so a subject with no topics/ideas still gets its label framed.
		const hubs = [
			{ x: 0, y: 0, z: 0, radius: 5 },       // populated subject (has visible ideas)
			{ x: 200, y: 0, z: 0, radius: 5 },      // empty subject (no topics/ideas yet)
		];
		const b = subjectBounds(hubs);
		assert.deepEqual(b, { cx: 100, cy: 0, cz: 0, radius: 105 });
		assert.deepEqual(firstViewTarget(b), [100, 0, 0]);
		for (const hub of hubs) assert.ok(Math.hypot(hub.x - b.cx, hub.y - b.cy, hub.z - b.cz) + hub.radius <= b.radius + 1e-9);
	});

	it("stays finite with no visible subjects", () => {
		assert.deepEqual(subjectBounds([]), { cx: 0, cy: 0, cz: 0, radius: 0 });
		const target = firstViewTarget(subjectBounds([]));
		assert.ok(target.every((n) => Number.isFinite(n)));
		const frame = fitTargetFrame({ study: true, firstView: true, nodes: [], subjects: subjectBounds([]), fovDegrees: 50, aspect: 1.6 });
		assert.deepEqual(frame.target, [0, 0, 0]);
		close(frame.radius, FIT_RADIUS_FLOOR);
		close(frame.dist, fitDistance(FIT_RADIUS_FLOOR, 50, 1.6, STUDY_FIT_MARGIN));
	});

	it("rejects a stale saved camera but keeps a valid one", () => {
		const b = subjectBounds([{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }]);
		assert.equal(isStaleCamera(null, b), true);
		assert.equal(isStaleCamera(undefined, b), true);
		assert.equal(isStaleCamera({ position: [0, 0, 0], target: [50, 0, 0] }, b), false);
		assert.equal(isStaleCamera({ position: [0, 0, 0], target: [500, 0, 0] }, b), true);
		assert.equal(isStaleCamera({ position: [0, 0, 0], target: [60, 0, 0] }, b), false); // within tolerance (radius + 40)
		assert.equal(isStaleCamera({ position: [0, 0, 0], target: [Number.NaN, 0, 0] }, b), true);
		assert.equal(isStaleCamera({ position: [0, 0, 0], target: [Infinity, 0, 0] }, b), true);
	});

	it("keeps the subject-centred target through the settle re-fit, then restores the whole-graph centre", () => {
		const hubs = [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }];
		const subjects = subjectBounds(hubs);
		const nodes = [...hubs, { x: 0, y: 0, z: -500 }]; // centre/ideas far from the subject cluster
		const input = { study: true, nodes, subjects, fovDegrees: 50, aspect: 1.6 };
		// The first fit AND the post-settle re-fit are both "firstView"; they must agree.
		const first = fitTargetFrame({ ...input, firstView: true });
		const settle = fitTargetFrame({ ...input, firstView: true });
		assert.deepEqual(settle.target, first.target);
		assert.deepEqual(first.target, firstViewTarget(subjects));
		assert.notDeepEqual(first.target, [0, 0, 0]);
		close(settle.dist, first.dist);
		// After an interaction the flag is cleared: later fits frame everything from the barycentre.
		const later = fitTargetFrame({ ...input, firstView: false });
		const bary = clusterBounds(nodes);
		const wholeRadius = Math.max(FIT_RADIUS_FLOOR, ...nodes.map((n) => Math.hypot(n.x - bary.cx, n.y - bary.cy, n.z - bary.cz)));
		close(later.dist, fitDistance(wholeRadius, 50, 1.6, STUDY_FIT_MARGIN));
		assert.notDeepEqual(later.target, first.target);
		// Home never uses the first-view override and keeps its own margin.
		const home = fitTargetFrame({ study: false, firstView: true, nodes, subjects, fovDegrees: 50, aspect: 1.6 });
		close(home.dist, fitDistance(wholeRadius, 50, 1.6, DEFAULT_FIT_MARGIN));
	});

	it("frames every hub inside the silhouette using the actual fitTarget inputs at the Study margin", () => {
		const count = 16, ringR = 300;
		const hubs = Array.from({ length: count }, (_, i) => {
			const a = (i * 2 * Math.PI) / count;
			return { x: Math.cos(a) * ringR, y: Math.sin(a) * ringR * 0.4, z: Math.sin(a) * ringR * 0.9, radius: 8 };
		});
		const subjects = subjectBounds(hubs);
		// This is the same pure decision the renderer's fitTarget() uses on the first view.
		const frame = fitTargetFrame({ study: true, firstView: true, nodes: hubs, subjects, fovDegrees: 50, aspect: 1.6 });
		assert.equal(STUDY_FIT_MARGIN, 1.08); // reverting the margin to 1.3 fails here
		assert.deepEqual(frame.target, firstViewTarget(subjects)); // removing the override fails here
		close(frame.radius, Math.max(FIT_RADIUS_FLOOR, subjects.radius));
		close(frame.dist, fitDistance(frame.radius, 50, 1.6, STUDY_FIT_MARGIN));
		// At that distance the sphere of radius `frame.radius` fits the vertical FOV with 8% margin.
		const silhouette = frame.dist * Math.tan((50 * Math.PI) / 360) / STUDY_FIT_MARGIN;
		for (const hub of hubs) {
			const d = Math.hypot(hub.x - frame.target[0], hub.y - frame.target[1], hub.z - frame.target[2]);
			assert.ok(d + Math.max(0, hub.radius ?? 0) <= silhouette + 1e-9, `${JSON.stringify(hub)} falls outside the frame`);
		}
	});
});
