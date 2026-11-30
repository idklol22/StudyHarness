/**
 * Deterministic layout of the Study map: every subject is a hub at the centre of its own cluster; topics (and
 * the subject's own ideas) ring around it, and each topic's ideas fan out beyond the topic.
 * Clusters sit on a ring with related subjects next to each other (one subject alone sits at the centre).
 * Pure: same map in, same positions out.
 */
import type { MapLink, StudyMap } from "./map.ts";

export type MapNodeKind = "subject" | "topic" | "idea";
export interface MapNode { id: string; kind: MapNodeKind; label: string; x: number; y: number; r: number; subjectId: string; href: string; /** An idea's topic. */ parentId?: string }
export interface MapEdge { from: string; to: string; subjectId: string }
export interface MapLayout {
	nodes: MapNode[];
	edges: MapEdge[];
	links: MapLink[];
	/** Everything fits in [0, w] × [0, h]. */
	w: number;
	h: number;
}

export const SUBJECT_R = 34;
export const TOPIC_R = 18;
/** 02-T161: subtopics are smaller topic nodes, placed on a ring around their parent. */
export const SUBTOPIC_R = 12;
const SUBTOPIC_RING = 44;
/** Review 02-T161 #6: sibling subtopics need a full node diameter plus a gap of arc. */
const SUBTOPIC_ARC = 2 * SUBTOPIC_R + 12;
export const LEAF_R = 7;
const BRANCH_SPACING = 64; // arc length per branch on the subject's ring
const MIN_RING = 130;
const CLUSTER_GAP = 70;
const MARGIN = 80;

interface Cluster { subjectId: string; nodes: MapNode[]; edges: MapEdge[]; radius: number }

const IDEA_GAP = 44; // minimum distance between neighbouring ideas of one fan
const FAN_SPREAD = 1.5; // the widest a topic's fan of ideas may open (radians)
const FIRST_ROW = 66;
const ROW_STEP = 42;

/** A topic's ideas as rows of a fan: each row holds as many ideas as fit with IDEA_GAP between them. */
function fanRows(count: number): Array<{ dist: number; n: number; spread: number }> {
	const rows: Array<{ dist: number; n: number; spread: number }> = [];
	let left = count;
	for (let r = 0; left > 0; r++) {
		const dist = FIRST_ROW + r * ROW_STEP;
		const capacity = Math.max(1, Math.floor((FAN_SPREAD * dist) / IDEA_GAP) + 1);
		const n = Math.min(left, capacity);
		rows.push({ dist, n, spread: n === 1 ? 0 : ((n - 1) * IDEA_GAP) / dist });
		left -= n;
	}
	return rows;
}

interface Twig {
	kind: "topic" | "idea";
	id: string;
	label: string;
	href: string;
	parentId?: string;
	ideas: Array<{ id: string; label: string }>;
	children: Twig[];
}

function layoutCluster(subject: StudyMap["subjects"][number]): Cluster {
	const nodes: MapNode[] = [{ id: subject.id, kind: "subject", label: subject.name, x: 0, y: 0, r: SUBJECT_R, subjectId: subject.id, href: subject.href }];
	const edges: MapEdge[] = [];
	let extent = SUBJECT_R;

	// 02-T161: build the topic tree from parent ids. Unknown/cyclic parents are treated as top level.
	const byId = new Map(subject.topics.map((t) => [t.id, t]));
	const childMap = new Map<string, typeof subject.topics>();
	for (const t of subject.topics) {
		const pid = t.parentId && byId.has(t.parentId) && byId.get(t.parentId)!.id !== t.id ? t.parentId : null;
		if (pid) childMap.set(pid, [...(childMap.get(pid) ?? []), t]);
	}
	const twigOf = (t: StudyMap["subjects"][number]["topics"][number], depth: number): Twig => ({
		kind: "topic", id: t.id, label: t.name, href: t.href, parentId: t.parentId,
		ideas: t.ideas.map((i) => ({ id: i.id, label: i.name })),
		children: depth < 3 ? (childMap.get(t.id) ?? []).map((c) => twigOf(c, depth + 1)) : [],
	});
	const branches: Twig[] = [
		...subject.topics.filter((t) => !t.parentId || !byId.has(t.parentId) || byId.get(t.parentId)!.id === t.id).map((t) => twigOf(t, 1)),
		...subject.ideas.map((i) => ({ kind: "idea" as const, id: i.id, label: i.name, href: "", ideas: [] as Twig["ideas"], children: [] as Twig[] })),
	];

	/** A topic's ideas as fan rows, compressed into an angular cone so neighbouring branches never meet. */
	const placeIdeas = (ideas: Twig["ideas"], x: number, y: number, axis: number, parentId: string, coneHalf: number) => {
		let j = 0;
		for (const row of fanRows(ideas.length)) {
			for (let i = 0; i < row.n; i++, j++) {
				const raw = row.n === 1 ? axis : axis - row.spread / 2 + (row.spread * i) / (row.n - 1);
				const phi = !Number.isFinite(coneHalf) || row.spread === 0 ? raw : axis + (raw - axis) * Math.min(1, coneHalf / Math.max(row.spread / 2, 1e-6));
				const ix = x + Math.cos(phi) * row.dist, iy = y + Math.sin(phi) * row.dist;
				const item = ideas[j]!;
				nodes.push({ id: item.id, kind: "idea", label: item.label, x: ix, y: iy, r: LEAF_R, subjectId: subject.id, href: "", parentId });
				edges.push({ from: parentId, to: item.id, subjectId: subject.id });
				extent = Math.max(extent, Math.hypot(ix, iy) + LEAF_R);
			}
		}
	};

	/** Place one topic (or subject-wide idea branch), then its child subtopics and its own idea fan. */
	const placeTwig = (twig: Twig, x: number, y: number, axis: number, coneHalf: number, depth: number) => {
		const r = twig.kind === "idea" ? LEAF_R + 2 : depth === 1 ? TOPIC_R : SUBTOPIC_R;
		nodes.push({ id: twig.id, kind: twig.kind, label: twig.label, x, y, r, subjectId: subject.id, href: twig.href, ...(depth > 1 && twig.parentId ? { parentId: twig.parentId } : {}) });
		if (depth > 1 && twig.parentId) edges.push({ from: twig.parentId, to: twig.id, subjectId: subject.id });
		extent = Math.max(extent, Math.hypot(x, y) + r);
		const slots = twig.children.length + (twig.ideas.length ? 1 : 0);
		if (slots <= 1) {
			if (twig.children.length) {
				const child = twig.children[0]!;
				placeTwig(child, x + Math.cos(axis) * SUBTOPIC_RING, y + Math.sin(axis) * SUBTOPIC_RING, axis, coneHalf, depth + 1);
			} else if (twig.ideas.length) {
				placeIdeas(twig.ideas, x, y, axis, twig.id, coneHalf);
			}
			return;
		}
		const slot = (2 * coneHalf) / slots;
		// Widen the ring when the wedge is too narrow for the children: with three siblings
		// a 44px ring at an idea-sized cone leaves them overlapping. The arc between two
		// neighbours at radius `ring` is `2*ring*sin(slot/2)`, so solve for the radius that
		// guarantees at least SUBTOPIC_ARC between every pair.
		const childRing = twig.children.length > 1
			? Math.max(SUBTOPIC_RING, SUBTOPIC_ARC / (2 * Math.sin(Math.min(Math.PI / 2, slot / 2))))
			: SUBTOPIC_RING;
		twig.children.forEach((child, i) => {
			const a = axis - coneHalf + slot * (i + 0.5);
			placeTwig(child, x + Math.cos(a) * childRing, y + Math.sin(a) * childRing, a, slot / 2, depth + 1);
		});
		if (twig.ideas.length) {
			const a = axis - coneHalf + slot * (twig.children.length + 0.5);
			placeIdeas(twig.ideas, x, y, a, twig.id, slot / 2);
		}
	};

	// Each branch claims a wedge as wide as its whole subtree's fan (plus label room), so neighbouring fans never meet.
	const totalIdeas = (b: Twig): number => b.ideas.length + b.children.reduce((n, c) => n + totalIdeas(c), 0);
	const fans = branches.map((b) => fanRows(totalIdeas(b)));
	const widths = fans.map((rows) => Math.max(BRANCH_SPACING, ...rows.map((r) => 2 * r.dist * Math.sin(Math.min(Math.PI / 2, r.spread / 2)) + 70)));
	const total = widths.reduce((a, b) => a + b, 0);
	const ring = Math.max(MIN_RING, total / (2 * Math.PI));
	extent = branches.length ? ring + TOPIC_R : SUBJECT_R;
	let before = 0;
	branches.forEach((branch, k) => {
		const theta = -Math.PI / 2 + (2 * Math.PI * (before + widths[k]! / 2)) / Math.max(total, 1);
		before += widths[k]!;
		const bx = Math.cos(theta) * ring, by = Math.sin(theta) * ring;
		const half = widths[k]! / (2 * ring);
		placeTwig(branch, bx, by, theta, branch.children.length ? half : Infinity, 1);
		edges.push({ from: subject.id, to: branch.id, subjectId: subject.id });
	});
	return { subjectId: subject.id, nodes, edges, radius: extent + 50 /* label room */ };
}

/** Subjects in ring order: a greedy walk that always steps to the most related unvisited subject. */
function ringOrder(ids: string[], links: readonly MapLink[]): string[] {
	if (ids.length < 3) return ids;
	const weight = (a: string, b: string) => links.find((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))?.weight ?? 0;
	const total = (id: string) => links.reduce((sum, l) => sum + (l.a === id || l.b === id ? l.weight : 0), 0);
	const left = [...ids].sort((a, b) => total(b) - total(a) || a.localeCompare(b));
	const order = [left.shift()!];
	while (left.length) {
		const last = order.at(-1)!;
		left.sort((a, b) => weight(last, b) - weight(last, a) || total(b) - total(a) || a.localeCompare(b));
		order.push(left.shift()!);
	}
	return order;
}

export function layoutStudyMap(map: StudyMap): MapLayout {
	if (!map.subjects.length) return { nodes: [], edges: [], links: [], w: 0, h: 0 };
	const clusters = new Map(map.subjects.map((s) => [s.id, layoutCluster(s)]));
	const order = ringOrder(map.subjects.map((s) => s.id), map.links);
	const centres = new Map<string, { x: number; y: number }>();
	if (order.length === 1) centres.set(order[0]!, { x: 0, y: 0 });
	else if (order.length === 2) {
		const d = clusters.get(order[0]!)!.radius + clusters.get(order[1]!)!.radius + CLUSTER_GAP;
		centres.set(order[0]!, { x: -d / 2, y: 0 });
		centres.set(order[1]!, { x: d / 2, y: 0 });
	} else {
		const n = order.length;
		let R = 0;
		for (let i = 0; i < n; i++) {
			const need = clusters.get(order[i]!)!.radius + clusters.get(order[(i + 1) % n]!)!.radius + CLUSTER_GAP;
			R = Math.max(R, need / (2 * Math.sin(Math.PI / n)));
		}
		order.forEach((id, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; centres.set(id, { x: Math.cos(a) * R, y: Math.sin(a) * R }); });
	}
	const nodes: MapNode[] = [], edges: MapEdge[] = [];
	for (const [id, c] of clusters) {
		const at = centres.get(id)!;
		for (const n of c.nodes) nodes.push({ ...n, x: n.x + at.x, y: n.y + at.y });
		edges.push(...c.edges);
	}
	const minX = Math.min(...nodes.map((n) => n.x - n.r)) - MARGIN, minY = Math.min(...nodes.map((n) => n.y - n.r)) - MARGIN;
	const maxX = Math.max(...nodes.map((n) => n.x + n.r)) + MARGIN, maxY = Math.max(...nodes.map((n) => n.y + n.r)) + MARGIN;
	return { nodes: nodes.map((n) => ({ ...n, x: n.x - minX, y: n.y - minY })), edges, links: map.links, w: maxX - minX, h: maxY - minY };
}
