/** T121 — Study frames subjects by their projection on the camera's image plane, not a 3D sphere. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { FIT_RADIUS_FLOOR, STUDY_FIT_MARGIN_PROJECTED, fitDistance, projectedFit } from "../components/graph-3d-layout.ts";

const FOV = 50;
const ASPECT = 1.6;
const MARGIN = 1.1;
const VIEW: readonly [number, number, number] = [0.22, 1, 0.42];
const UP: readonly [number, number, number] = [0, 1, 0];
const TAN_V = Math.tan((FOV * Math.PI) / 360);
const TAN_H = TAN_V * ASPECT;

type V = readonly [number, number, number];
type P = { x: number; y: number; z: number };
const dot = (p: P, v: V): number => p.x * v[0] + p.y * v[1] + p.z * v[2];
const sub = (p: P, t: readonly number[]): P => ({ x: p.x - t[0]!, y: p.y - t[1]!, z: p.z - t[2]! });
const close = (a: number, b: number, eps = 1e-6): void => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b} (eps ${eps})`);

/** The same camera basis `projectedFit` builds: z = viewDir, x = up × z, y = z × x. */
function basis(viewDir: V, up: V): { x: V; y: V; z: V } {
	const zl = Math.hypot(...viewDir);
	const z: V = [viewDir[0] / zl, viewDir[1] / zl, viewDir[2] / zl];
	const rawX: V = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
	const xl = Math.hypot(...rawX);
	const x: V = [rawX[0] / xl, rawX[1] / xl, rawX[2] / xl];
	const y: V = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
	return { x, y, z };
}

describe("projectedFit", () => {
	it("fills at least 80% of the limiting FOV for a flat ring of subjects spread through depth", () => {
		const { x, y, z } = basis(VIEW, UP);
		const ring: P[] = Array.from({ length: 40 }, (_, i) => {
			const a = (i * 2 * Math.PI) / 40, c = Math.cos(a) * 100, s = Math.sin(a) * 100;
			return { x: x[0] * c + y[0] * s, y: x[1] * c + y[1] * s, z: x[2] * c + y[2] * s };
		});
		const { target, dist } = projectedFit(ring, VIEW, UP, FOV, ASPECT, MARGIN);
		let ratio = 0;
		for (const p of ring) {
			const d = sub(p, target);
			const depth = dist - dot(d, z);
			assert.ok(depth > 0, "every point stays in front of the camera");
			ratio = Math.max(ratio,
				Math.abs(dot(d, y)) / (depth * TAN_V),
				Math.abs(dot(d, x)) / (depth * TAN_H));
		}
		assert.ok(ratio >= 0.8 && ratio <= 1, `ring fills ${ratio} of the limiting FOV; expected 0.8..1`);
		// The old sphere fit would include the ring's full 3D radius and waste the canvas.
		const sphereDist = fitDistance(100, FOV, ASPECT, MARGIN);
		assert.ok(dist < sphereDist, `projected distance ${dist} should beat sphere distance ${sphereDist}`);
	});

	it("keeps nodes at positive and negative depth inside the frustum", () => {
		const pts: P[] = [
			{ x: 0, y: 0, z: 0 }, { x: 120, y: -40, z: 300 }, { x: -90, y: 70, z: -250 },
			{ x: 300, y: 200, z: 80 }, { x: -220, y: -160, z: -120 }, { x: 50, y: 300, z: 420 },
		];
		const view: V = [0.35, 0.25, 1];
		const { x, y, z } = basis(view, UP);
		const { target, dist } = projectedFit(pts, view, UP, FOV, ASPECT, MARGIN);
		const maxW = Math.max(...pts.map((p) => dot(p, z)));
		assert.ok(dist > maxW + 1, `distance ${dist} must exceed the nearest node depth ${maxW}`);
		for (const p of pts) {
			const d = sub(p, target), depth = dist - dot(d, z);
			assert.ok(depth > 0);
			assert.ok(Math.abs(dot(d, x)) <= depth * TAN_H + 1e-9, `right edge clipped for ${JSON.stringify(p)}`);
			assert.ok(Math.abs(dot(d, y)) <= depth * TAN_V + 1e-9, `top edge clipped for ${JSON.stringify(p)}`);
		}
	});

	it("centres an off-origin cluster on the projected midpoint and mean depth", () => {
		const pts: P[] = [
			{ x: 500, y: -200, z: 100 }, { x: 520, y: -120, z: 180 }, { x: 460, y: -260, z: 20 },
			{ x: 540, y: -230, z: 230 }, { x: 480, y: -170, z: 60 },
		];
		const { x, y, z } = basis(VIEW, UP);
		const rs = pts.map((p) => dot(p, x)), us = pts.map((p) => dot(p, y)), ws = pts.map((p) => dot(p, z));
		const rMid = (Math.max(...rs) + Math.min(...rs)) / 2;
		const uMid = (Math.max(...us) + Math.min(...us)) / 2;
		const meanW = ws.reduce((a, b) => a + b, 0) / ws.length;
		const { target, dist } = projectedFit(pts, VIEW, UP, FOV, ASPECT, MARGIN);
		close(target[0], rMid * x[0] + uMid * y[0] + meanW * z[0]);
		close(target[1], rMid * x[1] + uMid * y[1] + meanW * z[1]);
		close(target[2], rMid * x[2] + uMid * y[2] + meanW * z[2]);
		const rel = pts.map((p) => sub(p, target));
		const rRel = rel.map((p) => dot(p, x)), uRel = rel.map((p) => dot(p, y));
		close(Math.max(...rRel) + Math.min(...rRel), 0);
		close(Math.max(...uRel) + Math.min(...uRel), 0);
		assert.ok(Number.isFinite(dist) && dist > 0);
	});

	it("uses the empty/tiny-library floor and stays finite for degenerate input", () => {
		const floor = fitDistance(FIT_RADIUS_FLOOR, FOV, ASPECT, MARGIN);
		for (const nodes of [[], [{ x: 0, y: 0, z: 0 }], [{ x: 1, y: -1, z: 2 }]]) {
			const f = projectedFit(nodes, VIEW, UP, FOV, ASPECT, MARGIN);
			assert.equal(f.dist, floor);
			assert.ok(f.target.every(Number.isFinite), `non-finite target for ${JSON.stringify(nodes)}`);
			if (!nodes.length) assert.deepEqual(f.target, [0, 0, 0]);
		}
		const pts: P[] = [{ x: 10, y: 20, z: 30 }, { x: -40, y: 60, z: -20 }];
		const cases: Array<readonly [string, P[], V, V, number, number, number]> = [
			["zero viewDir", pts, [0, 0, 0], UP, FOV, ASPECT, MARGIN],
			["parallel up", pts, [0, 1, 0], [0, 1, 0], FOV, ASPECT, MARGIN],
			["non-finite viewDir", pts, [NaN, 0, 0], UP, FOV, ASPECT, MARGIN],
			["non-finite up", pts, VIEW, [Infinity, 0, 0], FOV, ASPECT, MARGIN],
			["non-finite node", [{ x: NaN, y: 0, z: 0 }, ...pts], VIEW, UP, FOV, ASPECT, MARGIN],
			["non-finite settings", pts, VIEW, UP, NaN, NaN, NaN],
		];
		for (const [name, nodes, viewDir, up, fov, aspect, margin] of cases) {
			const f = projectedFit(nodes, viewDir, up, fov, aspect, margin);
			assert.ok(f.target.every(Number.isFinite), `${name}: non-finite target ${JSON.stringify(f.target)}`);
			assert.ok(Number.isFinite(f.dist) && f.dist > 0, `${name}: bad distance ${f.dist}`);
		}
	});

	it("wires the projected fit into fitTarget after the view direction, keeping Home's sphere fit", () => {
		const src = readFileSync(new URL("../components/graph-3d.ts", import.meta.url), "utf8");
		const start = src.indexOf("private fitTarget(");
		assert.ok(start >= 0, "fitTarget() must exist");
		const next = src.indexOf("\n\tprivate ", start + 1);
		const body = src.slice(start, next < 0 ? undefined : next);
		const dirAt = body.indexOf("const dir =");
		const projectedAt = body.indexOf("projectedFit(");
		assert.ok(dirAt >= 0, "fitTarget() must derive dir before fitting");
		assert.ok(projectedAt > dirAt, "projectedFit must be called after dir is derived");
		assert.ok(body.includes("this.savedCamera"), "the fresh-view direction depends on savedCamera state");
		assert.ok(body.includes("fitTargetFrame(") && body.includes("study: false"), "Home keeps its own fit");
		assert.ok(body.includes("STUDY_FIT_MARGIN_PROJECTED"), "Study uses the projected-fit margin");
	});
});
