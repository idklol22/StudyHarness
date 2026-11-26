/**
 * T66 — pure formatting and mini-map layout for the Today widget rail.
 * No IO, no React, no canvas: the rail formats its values here and the mini
 * map turns a knowledge graph into coordinates it can paint. Missing study
 * data stays missing (`—`); a real zero always renders as a zero.
 */
import type { KnowledgeGraphData } from "../study/knowledge-graph.ts";
import { isValidDateISO, parseDateISO } from "./date.ts";

const MISSING = "—";

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
const MONTHS = [
	"January", "February", "March", "April", "May", "June",
	"July", "August", "September", "October", "November", "December",
] as const;

/** `58` → `58%`, `0` → `0%`, missing → `—`. */
export function formatPercent(value: number | null): string {
	return value == null || !Number.isFinite(value) ? MISSING : `${Math.round(value)}%`;
}

/** `14` → `14`, `0` → `0`, missing → `—`. */
export function formatCount(value: number | null): string {
	return value == null || !Number.isFinite(value) ? MISSING : String(Math.trunc(value));
}

/** `0` → `Today`, `7` → `7d`, missing → `—`. */
export function formatCountdown(days: number | null): string {
	if (days == null || !Number.isFinite(days)) return MISSING;
	return days === 0 ? "Today" : `${Math.trunc(days)}d`;
}

/** Whole seconds → `mm:ss`; the timer stops at `00:00`. */
export function formatTimer(seconds: number): string {
	if (!Number.isFinite(seconds)) return "00:00";
	const total = Math.max(0, Math.floor(seconds));
	const minutes = Math.floor(total / 60);
	return `${String(minutes).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** The three pieces of the date tile, read from a local `YYYY-MM-DD` key. */
export function formatDateTile(date: string): { weekday: string; day: string; month: string } {
	if (!isValidDateISO(date)) return { weekday: "", day: MISSING, month: "" };
	const parsed = parseDateISO(date);
	return {
		weekday: WEEKDAYS[parsed.getDay()] ?? "",
		day: String(parsed.getDate()),
		month: MONTHS[parsed.getMonth()] ?? "",
	};
}

export type MiniMapNodeKind = "subject" | "topic" | "idea";

export type MiniMapNode = {
	id: string;
	label: string;
	kind: MiniMapNodeKind;
	/** CSS pixel centre, always inside the canvas. */
	x: number;
	y: number;
	/** 3–5px for subjects/topics, 2px for ideas. */
	r: number;
};

export type MiniMapEdge = { x1: number; y1: number; x2: number; y2: number };

export type MiniMapLayout = { nodes: MiniMapNode[]; edges: MiniMapEdge[] };

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/**
 * A deterministic, non-interactive layout: subjects on an oval, each subject's
 * topics around it, ideas around their topic (or their subject when they are
 * subject-wide). Every centre is clamped into the canvas, so an empty graph,
 * a single node and a crowded graph are all safe to paint.
 */
export function layoutMiniMap(data: KnowledgeGraphData, width: number, height: number): MiniMapLayout {
	const w = Number.isFinite(width) && width > 0 ? width : 1;
	const h = Number.isFinite(height) && height > 0 ? height : 1;
	const cx = w / 2;
	const cy = h / 2;
	const short = Math.min(w, h);
	const nodes: MiniMapNode[] = [];
	const byId = new Map<string, MiniMapNode>();

	const place = (node: MiniMapNode): void => {
		// On a canvas smaller than a node, shrink the node rather than let it
		// spill outside; at normal sizes this keeps the specified 3–5px radii.
		const r = Math.min(node.r, w / 2, h / 2);
		const placed: MiniMapNode = {
			...node,
			r,
			x: clamp(node.x, r, Math.max(w - r, r)),
			y: clamp(node.y, r, Math.max(h - r, r)),
		};
		nodes.push(placed);
		byId.set(node.id, placed);
	};

	const clusters = data.clusters ?? [];
	const graphNodes = data.nodes ?? [];
	const subjectR = clamp(short * 0.05, 3, 5);
	const topicR = clamp(short * 0.04, 3, 4);
	const subjectOrbit = Math.max(0, short * 0.32 - subjectR);
	const topicOrbit = Math.max(4, short * 0.13);
	const ideaOrbit = Math.max(3, short * 0.06);

	// Subjects first: their hubs are the anchors for everything else.
	clusters.forEach((cluster, index) => {
		const angle = (index * 2 * Math.PI) / Math.max(1, clusters.length) - Math.PI / 2;
		place({
			id: cluster.id,
			label: cluster.label,
			kind: "subject",
			r: subjectR,
			x: cx + Math.cos(angle) * subjectOrbit,
			y: cy + Math.sin(angle) * subjectOrbit,
		});
	});

	// Topics sit round their subject's hub.
	const topics = graphNodes.filter((node) => node.kind === "topic");
	clusters.forEach((cluster) => {
		const mine = topics.filter((node) => node.subjectId === cluster.id);
		const hub = byId.get(cluster.id);
		if (!hub) return;
		mine.forEach((topic, index) => {
			const angle = (index * 2 * Math.PI) / Math.max(1, mine.length) - Math.PI / 2;
			place({
				id: topic.id,
				label: topic.label,
				kind: "topic",
				r: topicR,
				x: hub.x + Math.cos(angle) * topicOrbit,
				y: hub.y + Math.sin(angle) * topicOrbit,
			});
		});
	});

	// Ideas sit round their parent topic (or their subject hub when unparented).
	const ideas = graphNodes.filter((node) => node.kind === "idea");
	ideas.forEach((idea, index) => {
		const parentId = data.parents?.[idea.id];
		const anchor = (parentId ? byId.get(parentId) : undefined) ?? byId.get(idea.subjectId);
		const angle = (index * 2 * Math.PI) / Math.max(1, ideas.length) + Math.PI / 7;
		place({
			id: idea.id,
			label: idea.label,
			kind: "idea",
			r: 2,
			x: (anchor?.x ?? cx) + Math.cos(angle) * ideaOrbit,
			y: (anchor?.y ?? cy) + Math.sin(angle) * ideaOrbit,
		});
	});

	const edges: MiniMapEdge[] = [];
	const seen = new Set<string>();
	const addEdge = (from: string | undefined, to: string | undefined): void => {
		if (!from || !to || from === to) return;
		const a = byId.get(from);
		const b = byId.get(to);
		if (!a || !b) return;
		const key = from < to ? `${from}|${to}` : `${to}|${from}`;
		if (seen.has(key)) return;
		seen.add(key);
		edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
	};
	for (const topic of topics) addEdge(topic.subjectId, topic.id);
	for (const edge of data.edges ?? []) addEdge(edge.from, edge.to);
	for (const [idea, topic] of Object.entries(data.parents ?? {})) addEdge(topic, idea);

	return { nodes, edges };
}
