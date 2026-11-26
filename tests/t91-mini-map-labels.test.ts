/**
 * T91: pure tests for cluster-aware subject labels in the mini map. A label
 * sits 8px below its subject's WHOLE cluster (not just the hub), its box is
 * clamped into the 12px padding, and no two visible labels overlap.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KnowledgeGraphData } from "../src/core/study/knowledge-graph.ts";
import { layoutMiniMap, MINI_SMALL_NODE_ALPHA, type MiniMapNode } from "../src/core/today/widgets.ts";

const PADDING = 12;
const LABEL_HEIGHT = 12;
const SIZES = [[320, 180], [160, 120], [130, 85]] as const;

type Box = { left: number; right: number; top: number; bottom: number };

/** The same 14-char / 5.2px estimate the layout and canvas use. */
function labelBox(node: MiniMapNode): Box {
	const hx = Math.min(14, node.label.length) * 5.2 / 2;
	const centre = node.labelX ?? node.x;
	const top = node.labelY ?? node.y + node.r + 8;
	return { left: centre - hx, right: centre + hx, top, bottom: top + LABEL_HEIGHT };
}

/** The layout keeps 2px of clearance between accepted label boxes. */
function overlaps(a: Box, b: Box): boolean {
	return a.left < b.right + 2 && a.right > b.left - 2 && a.top < b.bottom + 2 && a.bottom > b.top - 2;
}

function assertPairwiseClean(nodes: MiniMapNode[]): void {
	const shown = nodes.filter((node) => node.showLabel === true);
	for (let i = 0; i < shown.length; i++) {
		for (let j = i + 1; j < shown.length; j++) {
			assert.ok(!overlaps(labelBox(shown[i]!), labelBox(shown[j]!)), `${shown[i]!.id} / ${shown[j]!.id}`);
		}
	}
}

function assertInside(nodes: MiniMapNode[], width: number, height: number): void {
	for (const node of nodes) {
		assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.r), `finite ${node.id}`);
		if (node.showLabel !== true) continue;
		const box = labelBox(node);
		assert.ok(box.left >= PADDING - 1e-9 && box.right <= width - PADDING + 1e-9, `label x: ${node.id}`);
		assert.ok(box.top >= PADDING - 1e-9 && box.bottom <= height - PADDING + 1e-9, `label y: ${node.id}`);
	}
}

/** A topic hangs BELOW the hub, so a hub-only clearance would sit on it. */
function belowFixture(): KnowledgeGraphData {
	return {
		nodes: [
			{ id: "above", label: "Topic above", kind: "topic", subjectId: "s1" },
			{ id: "below", label: "Topic below", kind: "topic", subjectId: "s1" },
			{ id: "i1", label: "Idea one", kind: "idea", subjectId: "s1" },
		],
		edges: [{ from: "above", to: "i1" }],
		parents: { i1: "above" },
		clusters: [{ id: "s1", label: "Subject one", members: ["above", "below", "i1"] }],
		anchors: { s1: [1, 0, 0] },
	};
}

/** Three long subject labels whose natural positions collide. */
function crowdedFixture(): KnowledgeGraphData {
	return {
		nodes: [
			{ id: "t0", label: "Topic zero", kind: "topic", subjectId: "s0" },
			{ id: "t1", label: "Topic one", kind: "topic", subjectId: "s1" },
			{ id: "t2", label: "Topic two", kind: "topic", subjectId: "s2" },
		],
		edges: [],
		parents: {},
		clusters: [
			{ id: "s0", label: "A very long subject name", members: ["t0"] },
			{ id: "s1", label: "Another long subject", members: ["t1"] },
			{ id: "s2", label: "Third subject name", members: ["t2"] },
		],
		anchors: {},
	};
}

/** An idea named in two clusters must not make their labels collide. */
function sharedIdeaFixture(): KnowledgeGraphData {
	return {
		nodes: [
			{ id: "t0", label: "Topic zero", kind: "topic", subjectId: "s0" },
			{ id: "t1", label: "Topic one", kind: "topic", subjectId: "s1" },
			{ id: "t2", label: "Topic two", kind: "topic", subjectId: "s2" },
			{ id: "shared", label: "Shared idea", kind: "idea", subjectId: "s0" },
		],
		edges: [{ from: "t0", to: "shared" }, { from: "t1", to: "shared" }],
		parents: { shared: "t0" },
		clusters: [
			{ id: "s0", label: "A very long subject name", members: ["t0", "shared"] },
			{ id: "s1", label: "Another long subject", members: ["t1", "shared"] },
			{ id: "s2", label: "Third subject name", members: ["t2"] },
		],
		anchors: {},
	};
}

function manySubjectsFixture(): KnowledgeGraphData {
	const names = ["A very long subject name", "Another long subject", "Third subject name", "Fourth long subject", "Fifth long name"];
	return {
		nodes: names.map((_, i) => ({ id: `t${i}`, label: `Topic ${i}`, kind: "topic" as const, subjectId: `s${i}` })),
		edges: [],
		parents: {},
		clusters: names.map((label, i) => ({ id: `s${i}`, label, members: [`t${i}`] })),
		anchors: {},
	};
}

describe("T91 mini-map subject labels", () => {
	it("places the label 8px below the lowest cluster member, not the hub", () => {
		for (const [width, height] of SIZES) {
			const data = belowFixture();
			const layout = layoutMiniMap(data, width, height, { mode: "mini" });
			const byId = new Map(layout.nodes.map((node) => [node.id, node]));
			const hub = byId.get("s1")!;
			const below = byId.get("below")!;
			const members = data.clusters[0]!.members.map((id) => byId.get(id)!).concat(hub);
			const lowest = Math.max(...members.map((node) => node.y + node.r));

			assert.ok(below.y + below.r > hub.y + hub.r, "the topic is below the hub");
			assert.ok(Math.abs(lowest - (below.y + below.r)) < 1e-9, "the topic is the lowest member");
			assert.equal(hub.showLabel, true);
			assert.equal(typeof hub.labelX, "number");
			assert.equal(typeof hub.labelY, "number");
			assert.ok(Math.abs(hub.labelY! - lowest - 8) < 1e-9, `gap from cluster: ${hub.labelY! - lowest}`);
			assert.ok(hub.labelY! - (hub.y + hub.r) > 8 + 1e-6, "the gap is not measured from the hub");
		}
	});

	it("keeps every visible label box inside the 12px padding", () => {
		for (const data of [belowFixture(), crowdedFixture(), sharedIdeaFixture(), manySubjectsFixture()]) {
			for (const [width, height] of SIZES) {
				const layout = layoutMiniMap(data, width, height, { mode: "mini" });
				assertInside(layout.nodes, width, height);
			}
		}
	});

	it("never overlaps labels in a crowded three-subject graph", () => {
		for (const [width, height] of SIZES) {
			const layout = layoutMiniMap(crowdedFixture(), width, height, { mode: "mini" });
			assert.equal(layout.nodes.filter((node) => node.kind === "subject").length, 3);
			assertInside(layout.nodes, width, height);
			assertPairwiseClean(layout.nodes);
		}
	});

	it("hides a label rather than drawing it over another one", () => {
		const layout = layoutMiniMap(manySubjectsFixture(), 130, 85, { mode: "mini" });
		const subjects = layout.nodes.filter((node) => node.kind === "subject");
		assert.ok(subjects.some((node) => node.showLabel === false), "a crowded label is hidden");
		for (const node of layout.nodes) {
			assert.equal(typeof node.showLabel, "boolean", `explicit flag for ${node.id}`);
		}
		assertInside(layout.nodes, 130, 85);
		assertPairwiseClean(layout.nodes);
	});

	it("keeps a shared idea from making either subject's label overlap", () => {
		for (const [width, height] of SIZES) {
			const layout = layoutMiniMap(sharedIdeaFixture(), width, height, { mode: "mini" });
			assertInside(layout.nodes, width, height);
			assertPairwiseClean(layout.nodes);
		}
	});

	it("stays finite for an empty graph, one subject and a very long name", () => {
		assert.deepEqual(layoutMiniMap({ nodes: [], edges: [], parents: {}, clusters: [], anchors: {} }, 320, 180, { mode: "mini" }), { nodes: [], edges: [] });
		const one: KnowledgeGraphData = {
			nodes: [],
			edges: [],
			parents: {},
			clusters: [{ id: "s1", label: "An extraordinarily long subject name that will not fit", members: [] }],
			anchors: {},
		};
		for (const [width, height] of SIZES) {
			const layout = layoutMiniMap(one, width, height, { mode: "mini" });
			assert.equal(layout.nodes.length, 1);
			assertInside(layout.nodes, width, height);
			assertPairwiseClean(layout.nodes);
		}
	});

	it("exports the faded small-node alpha", () => {
		assert.equal(MINI_SMALL_NODE_ALPHA, 0.6);
	});

	it("leaves full mode without the mini-only label fields", () => {
		for (const data of [belowFixture(), crowdedFixture()]) {
			for (const node of layoutMiniMap(data, 320, 180).nodes) {
				assert.ok(!("showLabel" in node), `showLabel absent on ${node.id}`);
				assert.ok(!("labelX" in node), `labelX absent on ${node.id}`);
				assert.ok(!("labelY" in node), `labelY absent on ${node.id}`);
			}
		}
	});
});
