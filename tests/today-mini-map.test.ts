/**
 * T71/T91: pure tests for the decluttered mini-map layout. The mini mode keeps
 * the graph and its deduplicated edges, shrinks every node, fits circles and
 * cluster-aware subject labels inside the tile padding, and never labels topics
 * or ideas.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KnowledgeGraphData } from "../src/core/study/knowledge-graph.ts";
import { layoutMiniMap, type MiniMapNode } from "../src/core/today/widgets.ts";

const fixture = (): KnowledgeGraphData => ({
	nodes: [
		{ id: "t1", label: "Topic one", kind: "topic", subjectId: "s1" },
		{ id: "i1", label: "Idea one", kind: "idea", subjectId: "s1" },
		{ id: "t2", label: "Topic two", kind: "topic", subjectId: "s2" },
		{ id: "i2", label: "Idea two", kind: "idea", subjectId: "s2" },
	],
	edges: [
		{ from: "t1", to: "i1" },
		{ from: "t2", to: "i2" },
		{ from: "i1", to: "i2" },
	],
	parents: { i1: "t1", i2: "t2" },
	clusters: [
		{ id: "s1", label: "Subject one", members: ["t1", "i1"] },
		{ id: "s2", label: "Subject two", members: ["t2", "i2"] },
	],
	anchors: { s1: [1, 0, 0], s2: [-1, 0, 0] },
});

const IDS = ["s1", "s2", "t1", "t2", "i1", "i2"];
const SIZES = [[320, 180], [160, 120]] as const;

/** The same cluster-based box the canvas paints (12px tall, centred on labelX). */
function labelBox(node: MiniMapNode): { left: number; right: number; top: number; bottom: number } {
	const hx = Math.min(14, node.label.length) * 5.2 / 2;
	const centre = node.labelX ?? node.x;
	const top = node.labelY ?? node.y + node.r + 8;
	return { left: centre - hx, right: centre + hx, top, bottom: top + 12 };
}

describe("layoutMiniMap in mini mode", () => {
	it("keeps every node and the five deduplicated edges", () => {
		for (const [width, height] of SIZES) {
			const layout = layoutMiniMap(fixture(), width, height, { mode: "mini" });
			assert.equal(layout.nodes.length, 6);
			assert.equal(layout.edges.length, 5);
			assert.deepEqual(new Set(layout.nodes.map((node) => node.id)), new Set(IDS));
		}
	});

	it("shows labels on subjects only", () => {
		const layout = layoutMiniMap(fixture(), 320, 180, { mode: "mini" });
		for (const node of layout.nodes) {
			assert.equal(node.showLabel, node.kind === "subject", `label flag for ${node.id}`);
		}
		assert.equal(layout.nodes.filter((node) => node.showLabel === true).length, 2);
		assert.equal(layout.nodes.filter((node) => node.kind === "topic" && node.showLabel === true).length, 0);
		assert.equal(layout.nodes.filter((node) => node.kind === "idea" && node.showLabel === true).length, 0);
	});

	it("never grows a node beyond its full-mode radius", () => {
		for (const [width, height] of SIZES) {
			const full = new Map(layoutMiniMap(fixture(), width, height).nodes.map((node) => [node.id, node]));
			const mini = layoutMiniMap(fixture(), width, height, { mode: "mini" });
			for (const node of mini.nodes) {
				const original = full.get(node.id);
				assert.ok(original, `full-mode node for ${node.id}`);
				assert.ok(Number.isFinite(node.r) && node.r >= 1, `visible radius for ${node.id}`);
				assert.ok(node.r <= original!.r + 1e-9, `smaller radius for ${node.id}`);
			}
		}
	});

	it("fits every circle and subject label inside the 12px padding", () => {
		const padding = 12;
		for (const [width, height] of SIZES) {
			const layout = layoutMiniMap(fixture(), width, height, { mode: "mini" });
			for (const node of layout.nodes) {
				assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.r));
				assert.ok(node.x - node.r >= padding - 1e-9 && node.x + node.r <= width - padding + 1e-9, `circle x: ${node.id}`);
				assert.ok(node.y - node.r >= padding - 1e-9 && node.y + node.r <= height - padding + 1e-9, `circle y: ${node.id}`);
				if (node.showLabel === true) {
					const box = labelBox(node);
					assert.ok(box.left >= padding - 1e-9 && box.right <= width - padding + 1e-9, `label x: ${node.id}`);
					assert.ok(box.top >= padding - 1e-9 && box.bottom <= height - padding + 1e-9, `label y: ${node.id}`);
				}
			}
		}
	});

	it("hides labels and stays finite and in bounds on a 4x4 tile", () => {
		const layout = layoutMiniMap(fixture(), 4, 4, { mode: "mini" });
		assert.equal(layout.nodes.length, 6);
		for (const node of layout.nodes) {
			assert.equal(node.showLabel, false, `no label for ${node.id}`);
			assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.r), `finite node ${node.id}`);
			assert.ok(node.x - node.r >= -1e-9 && node.x + node.r <= 4 + 1e-9, `x in bounds: ${node.id}`);
			assert.ok(node.y - node.r >= -1e-9 && node.y + node.r <= 4 + 1e-9, `y in bounds: ${node.id}`);
		}
		for (const edge of layout.edges) {
			for (const value of [edge.x1, edge.y1, edge.x2, edge.y2]) {
				assert.ok(Number.isFinite(value) && value >= 0 && value <= 4, `finite edge coordinate ${value}`);
			}
		}
	});

	it("keeps full mode's subject+topic labelling rule with showLabel absent", () => {
		const full = layoutMiniMap(fixture(), 320, 180);
		for (const node of full.nodes) {
			assert.ok(!("showLabel" in node), `full mode leaves showLabel absent on ${node.id}`);
		}
		// Today's rule is "everything that is not an idea gets a label".
		assert.deepEqual(new Set(full.nodes.filter((node) => node.kind !== "idea").map((node) => node.id)), new Set(["s1", "s2", "t1", "t2"]));
		assert.deepEqual(new Set(full.nodes.filter((node) => node.kind === "idea").map((node) => node.id)), new Set(["i1", "i2"]));
	});
});
