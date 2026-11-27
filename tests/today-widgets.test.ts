/**
 * T66: the pure helpers behind the Today widget rail. Missing study values
 * must stay `—`, real zeroes must render as zeroes, and the mini-map layout
 * must always hand the canvas in-bounds coordinates.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KnowledgeGraphData } from "../src/core/study/knowledge-graph.ts";
import { WIDGET_REGISTRY } from "../src/core/today/widget-layout.ts";
import {
	formatCountdown,
	formatCount,
	formatDateTile,
	formatPercent,
	formatTimer,
	layoutMiniMap,
	parseCssColor,
} from "../src/core/today/widgets.ts";

describe("widget formatters", () => {
	it("formats readiness as a percentage, keeping null and zero apart", () => {
		assert.equal(formatPercent(null), "—");
		assert.equal(formatPercent(0), "0%");
		assert.equal(formatPercent(58), "58%");
		assert.equal(formatPercent(100), "100%");
	});

	it("formats a card count without inventing one", () => {
		assert.equal(formatCount(null), "—");
		assert.equal(formatCount(0), "0");
		assert.equal(formatCount(14), "14");
	});

	it("formats an exam countdown with Today for day zero", () => {
		assert.equal(formatCountdown(0), "Today");
		assert.equal(formatCountdown(7), "7d");
		assert.equal(formatCountdown(null), "—");
	});

	it("formats the focus timer as mm:ss", () => {
		assert.equal(formatTimer(1500), "25:00");
		assert.equal(formatTimer(61), "01:01");
		assert.equal(formatTimer(0), "00:00");
	});

	it("formats the date tile from a local date key", () => {
		assert.deepEqual(formatDateTile("2026-11-26"), { weekday: "THU", day: "26", month: "November" });
		assert.deepEqual(formatDateTile("2026-11-01"), { weekday: "SUN", day: "1", month: "November" });
		assert.deepEqual(formatDateTile("2024-02-29"), { weekday: "THU", day: "29", month: "February" });
		assert.deepEqual(formatDateTile("not a date"), { weekday: "", day: "—", month: "" });
	});
});

describe("ambient widget seam", () => {
	it("keeps the pure colour helper on the core barrel and the registry at fourteen ids", () => {
		assert.deepEqual(parseCssColor("#abcdef", [0, 0, 0]), [171, 205, 239]);
		assert.equal(WIDGET_REGISTRY.length, 14);
		for (const id of ["pond", "swirl", "clouds", "dino", "notes", "rain"] as const) {
			assert.ok(WIDGET_REGISTRY.some((meta) => meta.id === id));
		}
	});
});

const emptyGraph = (): KnowledgeGraphData => ({ nodes: [], edges: [], parents: {}, clusters: [], anchors: {} });

const populatedGraph = (): KnowledgeGraphData => ({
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

function assertInBounds(layout: ReturnType<typeof layoutMiniMap>, width: number, height: number): void {
	for (const node of layout.nodes) {
		assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `finite centre for ${node.id}`);
		assert.ok(node.x - node.r >= -1e-9 && node.x + node.r <= width + 1e-9, `x in bounds: ${node.id}`);
		assert.ok(node.y - node.r >= -1e-9 && node.y + node.r <= height + 1e-9, `y in bounds: ${node.id}`);
	}
	for (const edge of layout.edges) {
		for (const value of [edge.x1, edge.y1, edge.x2, edge.y2]) assert.ok(Number.isFinite(value));
		assert.ok(edge.x1 >= 0 && edge.x1 <= width && edge.x2 >= 0 && edge.x2 <= width);
		assert.ok(edge.y1 >= 0 && edge.y1 <= height && edge.y2 >= 0 && edge.y2 <= height);
	}
}

describe("layoutMiniMap", () => {
	it("lays out an empty graph with no nodes or edges", () => {
		const layout = layoutMiniMap(emptyGraph(), 320, 180);
		assert.deepEqual(layout, { nodes: [], edges: [] });
		assertInBounds(layout, 320, 180);
	});

	it("lays out every subject, topic and idea with deduplicated edges", () => {
		const layout = layoutMiniMap(populatedGraph(), 320, 180);
		assert.equal(layout.nodes.length, 6, "two subjects, two topics, two ideas");
		assert.equal(layout.nodes.filter((node) => node.kind === "subject").length, 2);
		assert.equal(layout.nodes.filter((node) => node.kind === "topic").length, 2);
		assert.equal(layout.nodes.filter((node) => node.kind === "idea").length, 2);
		// s1→t1, s2→t2, t1→i1, t2→i2, i1→i2; the parents repeat the two tree edges.
		assert.equal(layout.edges.length, 5);
		assert.deepEqual(new Set(layout.nodes.map((node) => node.id)), new Set(["s1", "s2", "t1", "t2", "i1", "i2"]));
		assertInBounds(layout, 320, 180);
	});

	it("keeps centres in bounds on a tiny canvas and survives bad dimensions", () => {
		const tiny = layoutMiniMap(populatedGraph(), 4, 4);
		assert.equal(tiny.nodes.length, 6);
		assertInBounds(tiny, 4, 4);
		assertInBounds(layoutMiniMap(populatedGraph(), 0, -20), 1, 1);
	});
});
