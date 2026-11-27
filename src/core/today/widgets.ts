/**
 * T66 — pure formatting and mini-map layout for the Today widget rail.
 * No IO, no React, no canvas: the rail formats its values here and the mini
 * map turns a knowledge graph into coordinates it can paint. Missing study
 * data stays missing (`—`); a real zero always renders as a zero.
 */
import type { KnowledgeGraphData } from "../study/knowledge-graph.ts";
import { isValidDateISO, localDateISO, parseDateISO } from "./date.ts";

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

/** An RGB triple, each channel 0–255. Used by the ambient canvas widgets. */
export type Rgb = readonly [number, number, number];

/**
 * T116 — CSS colour → RGB triplet for canvas painting. Accepts `#rrggbb`
 * (and `#rgb`) plus `rgb(r,g,b)`, ignores whitespace and falls back unchanged
 * when the value is malformed. Pure: no DOM, no globals.
 */
export function parseCssColor(value: string, fallback: Rgb): Rgb {
	const normalise = (input: string): Rgb | null => {
		if (typeof input !== "string") return null;
		const text = input.trim();
		const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
		if (hex) {
			const digits = hex[1]!;
			const full = digits.length === 3 ? digits.split("").map((c) => c + c).join("") : digits;
			return [
				parseInt(full.slice(0, 2), 16),
				parseInt(full.slice(2, 4), 16),
				parseInt(full.slice(4, 6), 16),
			];
		}
		const fn = /^rgb\(\s*([^)]*)\)$/i.exec(text);
		if (fn) {
			const parts = fn[1]!.split(/[\s,/]+/).filter(Boolean);
			if (parts.length !== 3) return null;
			const channels = parts.slice(0, 3).map((part) => Number(part));
			if (channels.some((channel) => !Number.isFinite(channel))) return null;
			return channels.map((channel) => Math.min(255, Math.max(0, Math.round(channel)))) as unknown as Rgb;
		}
		return null;
	};
	const parsed = normalise(value);
	return parsed ?? fallback;
}

/** T117 — one day's rain density: 0 tasks → no rain, 5+ → a full storm. */
export function rainIntensity(count: number): number {
	if (!Number.isFinite(count) || count <= 0) return 0;
	return Math.min(1, count / 5);
}

const RAIN_WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;

/**
 * T117 — Monday→Sunday counts for the ISO week containing `date`, read from
 * local `YYYY-MM-DD` keys. Missing or malformed values stay 0; a bad date
 * yields seven quiet days and never throws.
 */
export function weekdayRainCounts(
	date: string,
	counts: Record<string, number>,
): { label: string; count: number; intensity: number }[] {
	const quiet = (): { label: string; count: number; intensity: number }[] =>
		RAIN_WEEKDAYS.map((label) => ({ label, count: 0, intensity: 0 }));
	if (!isValidDateISO(date)) return quiet();
	const day = parseDateISO(date);
	const isoDay = day.getDay() === 0 ? 7 : day.getDay();
	const monday = new Date(day);
	monday.setDate(day.getDate() - (isoDay - 1));
	return RAIN_WEEKDAYS.map((label, index) => {
		const current = new Date(monday);
		current.setDate(monday.getDate() + index);
		const raw = counts?.[localDateISO(current)];
		const count = Number.isFinite(raw) && raw !== undefined && raw > 0 ? Math.floor(raw) : 0;
		return { label, count, intensity: rainIntensity(count) };
	});
}

export type MiniMapNodeKind = "subject" | "topic" | "idea";

/** T91 — topic/idea dots are faded so the subject labels stay readable. */
export const MINI_SMALL_NODE_ALPHA = 0.6;

/** Mini mode fits the graph into the padded tile; full mode keeps the legacy layout. */
export type MiniMapOptions = { mode?: "full" | "mini"; padding?: number };

export type MiniMapNode = {
	id: string;
	label: string;
	kind: MiniMapNodeKind;
	/** CSS pixel centre, always inside the canvas. */
	x: number;
	y: number;
	/** 3–5px for subjects/topics, 2px for ideas. */
	r: number;
	/** Mini mode: true only for visible subject labels; false/absent otherwise. */
	showLabel?: boolean;
	/** Mini mode only: text centre in final CSS pixels. */
	labelX?: number;
	/** Mini mode only: TOP of the 12px-tall label box in final CSS pixels. */
	labelY?: number;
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
export function layoutMiniMap(
	data: KnowledgeGraphData,
	width: number,
	height: number,
	options?: MiniMapOptions,
): MiniMapLayout {
	if (options?.mode === "mini") {
		return layoutMiniMapMini(data, width, height, options.padding ?? 12);
	}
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

/**
 * T71/T91 — mini mode: the same deterministic graph, drawn smaller and fitted
 * into the padded tile. Subjects get one label each, placed BELOW their whole
 * cluster (an 8px gap from its lowest member). When the tile is too small for
 * the padding inset, geometry falls back to the whole tile so nothing clips.
 */
function layoutMiniMapMini(data: KnowledgeGraphData, width: number, height: number, padding: number): MiniMapLayout {
	const totalWidth = Number.isFinite(width) && width > 0 ? width : 1;
	const totalHeight = Number.isFinite(height) && height > 0 ? height : 1;
	const p = Number.isFinite(padding) ? padding : 12;
	const w = Math.max(1, totalWidth - 2 * p);
	const h = Math.max(1, totalHeight - 2 * p);
	const cx = w / 2;
	const cy = h / 2;
	const short = Math.min(w, h);
	const nodes: MiniMapNode[] = [];
	const byId = new Map<string, MiniMapNode>();

	const place = (node: MiniMapNode, radius: number): void => {
		const r = Math.min(radius, w / 2, h / 2);
		const placed: MiniMapNode = {
			...node,
			r,
			x: clamp(node.x, r, Math.max(w - r, r)),
			y: clamp(node.y, r, Math.max(h - r, r)),
		};
		nodes.push(placed);
		byId.set(placed.id, placed);
	};

	const clusters = data.clusters ?? [];
	const graphNodes = data.nodes ?? [];
	const subjectOrbit = Math.max(0, short * 0.32 - 3.5);
	const topicOrbit = Math.max(4, short * 0.13);
	const ideaOrbit = Math.max(3, short * 0.06);

	clusters.forEach((cluster, index) => {
		const angle = (index * 2 * Math.PI) / Math.max(1, clusters.length) - Math.PI / 2;
		place({
			id: cluster.id,
			label: cluster.label,
			kind: "subject",
			r: 3.5,
			x: cx + Math.cos(angle) * subjectOrbit,
			y: cy + Math.sin(angle) * subjectOrbit,
		}, 3.5);
	});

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
				r: 2,
				x: hub.x + Math.cos(angle) * topicOrbit,
				y: hub.y + Math.sin(angle) * topicOrbit,
			}, 2);
		});
	});

	const ideas = graphNodes.filter((node) => node.kind === "idea");
	ideas.forEach((idea, index) => {
		const parentId = data.parents?.[idea.id];
		const anchor = (parentId ? byId.get(parentId) : undefined) ?? byId.get(idea.subjectId);
		const angle = (index * 2 * Math.PI) / Math.max(1, ideas.length) + Math.PI / 7;
		place({
			id: idea.id,
			label: idea.label,
			kind: "idea",
			r: 1.25,
			x: (anchor?.x ?? cx) + Math.cos(angle) * ideaOrbit,
			y: (anchor?.y ?? cy) + Math.sin(angle) * ideaOrbit,
		}, 1.25);
	});

	if (nodes.length === 0) return { nodes: [], edges: [] };

	const showLabels = totalWidth >= 120 && totalHeight >= 80;
	const safeClamp = (value: number, low: number, high: number, fallbackLow: number, fallbackHigh: number): number =>
		low <= high ? clamp(value, low, high) : clamp(value, fallbackLow, fallbackHigh);

	// A subject's cluster is its declared members, every node that names it as
	// its subject, and the hub itself — a shared idea can belong to two of them.
	const membersByCluster = new Map<string, string[]>();
	for (const cluster of clusters) {
		const ids = new Set<string>(cluster.members ?? []);
		for (const node of graphNodes) if (node.subjectId === cluster.id) ids.add(node.id);
		ids.add(cluster.id);
		membersByCluster.set(cluster.id, [...ids].filter((id) => byId.has(id)));
	}

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const node of nodes) {
		minX = Math.min(minX, node.x - node.r);
		minY = Math.min(minY, node.y - node.r);
		maxX = Math.max(maxX, node.x + node.r);
		maxY = Math.max(maxY, node.y + node.r);
	}
	const midX = (minX + maxX) / 2;
	const midY = (minY + maxY) / 2;

	const halfWidth = (label: string): number => Math.min(14, label.length) * 5.2 / 2;
	type LabelBox = { left: number; right: number; top: number; bottom: number };
	type LabelPlacement = { x: number; y: number; hx: number; show: boolean };
	const LABEL_HEIGHT = 12;
	const LABEL_GAP = 8;
	const LABEL_STEP = 14;
	const LABEL_CLEARANCE = 2;

	/** Label candidates in final CSS pixels, one per subject, in cluster order. */
	const resolveLabels = (finalNodes: MiniMapNode[]): Map<string, LabelPlacement> => {
		const finalById = new Map(finalNodes.map((node) => [node.id, node]));
		const accepted: LabelBox[] = [];
		const labels = new Map<string, LabelPlacement>();
		const maxSteps = Math.min(1000, Math.ceil((totalHeight + LABEL_GAP * 2 + LABEL_HEIGHT) / LABEL_STEP) + 1);
		for (const cluster of clusters) {
			const hub = finalById.get(cluster.id);
			if (!hub) continue;
			const hx = halfWidth(cluster.label);
			const x = safeClamp(hub.x, p + hx, totalWidth - p - hx, hx, totalWidth - hx);
			const members = (membersByCluster.get(cluster.id) ?? [cluster.id])
				.map((id) => finalById.get(id))
				.filter((node): node is MiniMapNode => Boolean(node));
			const below = Math.max(...members.map((node) => node.y + node.r)) + LABEL_GAP;
			const above = Math.min(...members.map((node) => node.y - node.r)) - LABEL_GAP - LABEL_HEIGHT;
			const fitsBelow = (y: number): boolean => y + LABEL_HEIGHT <= totalHeight - p + 1e-9;
			const fitsAbove = (y: number): boolean => y >= p - 1e-9;
			const candidates: number[] = [];
			if (fitsBelow(below)) {
				for (let step = 0; step <= maxSteps && fitsBelow(below + step * LABEL_STEP); step++) {
					candidates.push(below + step * LABEL_STEP);
				}
			}
			if (fitsAbove(above)) {
				for (let step = 0; step <= maxSteps && fitsAbove(above - step * LABEL_STEP); step++) {
					candidates.push(above - step * LABEL_STEP);
				}
			}
			let chosen: number | undefined;
			for (const y of candidates) {
				const box: LabelBox = { left: x - hx, right: x + hx, top: y, bottom: y + LABEL_HEIGHT };
				const taken = accepted.some((other) =>
					box.left < other.right + LABEL_CLEARANCE && box.right > other.left - LABEL_CLEARANCE
					&& box.top < other.bottom + LABEL_CLEARANCE && box.bottom > other.top - LABEL_CLEARANCE);
				if (taken) continue;
				chosen = y;
				accepted.push(box);
				break;
			}
			// Keep the nominal below box even when it cannot be shown: the fit
			// pass needs it so a crowded graph shrinks enough to fit its labels.
			labels.set(cluster.id, { x, y: chosen ?? below, hx, show: chosen !== undefined });
		}
		return labels;
	};

	const placeAt = (scale: number, shiftX: number, shiftY: number): MiniMapNode[] => nodes.map((node): MiniMapNode => {
		const r = Math.max(1, node.r * scale);
		return {
			...node,
			r,
			x: safeClamp(p + cx + (node.x - midX) * scale + shiftX, p + r, totalWidth - p - r, r, totalWidth - r),
			y: safeClamp(p + cy + (node.y - midY) * scale + shiftY, p + r, totalHeight - p - r, r, totalHeight - r),
		};
	});

	const contentBox = (finalNodes: MiniMapNode[], labels: Map<string, LabelPlacement>) => {
		let loX = Infinity, loY = Infinity, hiX = -Infinity, hiY = -Infinity;
		const include = (x0: number, y0: number, x1: number, y1: number): void => {
			loX = Math.min(loX, x0);
			loY = Math.min(loY, y0);
			hiX = Math.max(hiX, x1);
			hiY = Math.max(hiY, y1);
		};
		for (const node of finalNodes) include(node.x - node.r, node.y - node.r, node.x + node.r, node.y + node.r);
		for (const label of labels.values()) include(label.x - label.hx, label.y, label.x + label.hx, label.y + LABEL_HEIGHT);
		return { loX, loY, hiX, hiY };
	};

	// Fit twice (or as often as needed): the label boxes are recomputed from
	// the scaled clusters each time, then scale and centring are adjusted to
	// hold the recomputed 8px gap inside the padded tile.
	let scale = 1;
	let shiftX = 0;
	let shiftY = 0;
	let placed = placeAt(scale, shiftX, shiftY);
	let labels: Map<string, LabelPlacement> = new Map();
	if (showLabels) labels = resolveLabels(placed);
	for (let pass = 0; pass < 8; pass++) {
		const box = contentBox(placed, labels);
		const boxWidth = Math.max(1e-6, box.hiX - box.loX);
		const boxHeight = Math.max(1e-6, box.hiY - box.loY);
		const nextScale = Math.min(scale, scale * w / boxWidth, scale * h / boxHeight);
		const nextShiftX = shiftX + (p + cx) - (box.loX + box.hiX) / 2;
		const nextShiftY = shiftY + (p + cy) - (box.loY + box.hiY) / 2;
		if (Math.abs(nextScale - scale) < 1e-9 && Math.abs(nextShiftX - shiftX) < 1e-9 && Math.abs(nextShiftY - shiftY) < 1e-9) break;
		scale = nextScale;
		shiftX = nextShiftX;
		shiftY = nextShiftY;
		placed = placeAt(scale, shiftX, shiftY);
		if (showLabels) labels = resolveLabels(placed);
	}

	const output: MiniMapNode[] = placed.map((node): MiniMapNode => {
		const label = labels.get(node.id);
		if (node.kind !== "subject" || label?.show !== true) return { ...node, showLabel: false };
		return { ...node, showLabel: true, labelX: label.x, labelY: label.y };
	});

	const finalById = new Map(output.map((node) => [node.id, node]));
	const edges: MiniMapEdge[] = [];
	const seen = new Set<string>();
	const addEdge = (from: string | undefined, to: string | undefined): void => {
		if (!from || !to || from === to) return;
		const a = finalById.get(from);
		const b = finalById.get(to);
		if (!a || !b) return;
		const key = from < to ? `${from}|${to}` : `${to}|${from}`;
		if (seen.has(key)) return;
		seen.add(key);
		edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
	};
	for (const topic of topics) addEdge(topic.subjectId, topic.id);
	for (const edge of data.edges ?? []) addEdge(edge.from, edge.to);
	for (const [idea, topic] of Object.entries(data.parents ?? {})) addEdge(topic, idea);

	return { nodes: output, edges };
}
