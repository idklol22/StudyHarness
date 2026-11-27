/** Focus-distance floors: never dolly closer than a kind-specific fraction of the whole-graph fit. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FOCUS_MIN_FIT, NODE_HUB, clusterBounds, focusDistance, focusGroup, frameDistance, type FocusKind } from "../components/graph-3d-layout.ts";

const FOV_Y = 50;
const FIT = 400;
const close = (a: number, b: number, eps = 1e-9): void => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

/** Exact sphere silhouette projection, as in tests/graph-3d-frame.test.ts. */
const projectedFill = (radius: number, dist: number, fovY: number): number => {
	const halfFov = (fovY * Math.PI) / 360;
	const projectedRadius = radius / Math.sqrt(1 - (radius / dist) ** 2);
	return projectedRadius / (dist * Math.tan(halfFov));
};

describe("focusDistance", () => {
	it("applies kind-specific floors for an empty / tiny subject (radius 0)", () => {
		close(focusDistance("subject", 0, FIT), 180); // 0.45 × 400
		close(focusDistance("topic", 0, FIT), 120);   // 0.30 × 400
		close(focusDistance("idea", 0, FIT), 80);     // 0.20 × 400
		close(focusDistance("root", 0, FIT), 180);    // root shares the subject floor
	});

	it("exceeds the floor for a large group and still fully frames its silhouette", () => {
		const radius = 60, dist = focusDistance("subject", radius, FIT);
		assert.ok(dist > 180, `expected ${dist} > floor 180`);
		assert.ok(projectedFill(radius, dist, FOV_Y) <= 0.7 + 1e-9);
		close(dist, frameDistance(radius, FOV_Y, 0.7));
	});

	it("orders the floors subject > topic > idea for a small radius", () => {
		assert.ok(focusDistance("subject", 1, FIT) > focusDistance("topic", 1, FIT));
		assert.ok(focusDistance("topic", 1, FIT) > focusDistance("idea", 1, FIT));
	});

	it("frames each kind separately at a large radius (no clipping)", () => {
		const radius = 60;
		for (const kind of ["subject", "topic", "idea"] as FocusKind[]) {
			const fill = kind === "subject" ? 0.7 : kind === "topic" ? 0.6 : 0.5;
			const dist = focusDistance(kind, radius, FIT);
			close(dist, frameDistance(radius, FOV_Y, fill));
			assert.ok(projectedFill(radius, dist, FOV_Y) <= fill + 1e-9, `${kind} clipped`);
		}
	});

	it("returns 0 for a non-positive or non-finite fit distance", () => {
		assert.equal(focusDistance("subject", 10, 0), 0);
		assert.equal(focusDistance("subject", 10, -1), 0);
		assert.equal(focusDistance("subject", 10, NaN), 0);
		assert.equal(focusDistance("subject", 10, Infinity), 0);
	});

	it("treats a negative / non-finite radius as 0 so the floor applies", () => {
		close(focusDistance("subject", -5, FIT), 180);
		close(focusDistance("topic", NaN, FIT), 120);
		close(focusDistance("idea", -Infinity, FIT), 80);
	});

	it("falls back to the idea floor for an unknown kind", () => {
		close(focusDistance("bogus" as FocusKind, 0, FIT), 80);
		assert.ok(FOCUS_MIN_FIT.idea === 0.2);
	});

	it("never returns a non-finite or negative distance", () => {
		const kinds: FocusKind[] = ["subject", "topic", "idea", "root"];
		for (const k of kinds) for (const r of [0, 1, 60, -1, NaN, Infinity]) for (const f of [0, -1, NaN, Infinity, FIT]) {
			const d = focusDistance(k, r, f);
			assert.ok(Number.isFinite(d) && d >= 0, `${k}/${r}/${f} → ${d}`);
		}
	});
});

describe("focusDistance integration", () => {
	it("an empty Study subject (hub with no children) lands on the subject floor", () => {
		const layout = { ids: ["__lh_hub__:s", "__lh_root__"], kind: [NODE_HUB, 3], parent: [-1, -1] };
		const group = focusGroup({ layout, children: [[]], adjacency: [[], []], topicIds: new Set<string>(), focus: 0, study: true });
		const b = clusterBounds(group.map((k) => ({ x: 0, y: 0, z: 0, radius: 0 })));
		close(b.radius, 0);
		close(focusDistance("subject", b.radius, 400), 180);
	});
});
