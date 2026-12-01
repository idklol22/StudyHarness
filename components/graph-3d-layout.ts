/**
 * The knowledge TREE layout for the 3D graph (pure: no DOM, no three.js).
 *
 * Owner, 2026-11-18: "everything connected to a central node; if a node references other nodes it's
 * a tree going from the central node out to them — expanding trees, with interconnections", then:
 * "fill the entire space around the centre, like a sphere, and minimise the interconnecting edges".
 *
 *   centre (ROOT_ID) → one hub per topic group (cluster: chat session, imported file or Study
 *   notebook) → that topic's ideas, expanding outward along their links.
 *
 * The graph store has no hierarchy yet, so the tree is DERIVED here (see buildKnowledgeTree): ideas
 * hang from their topic's hub; single-link leaves are twigs on the idea they link to. Links that are
 * not tree branches are "interconnections". When Study
 * notebooks give the store a real hierarchy (subject → notebook → concept), it replaces this
 * derivation without changing the renderer.
 *
 * Geometry — a hive of topic balls (owner, 2026-11-18, with an Obsidian "brain atlas" reference):
 *   - every topic is a dense BALL of its ideas; its hub sits at the ball's centre and its ideas fill
 *     the ball around it, so the edges inside a topic are all short;
 *   - the balls float in 3D around Knowledge (placeBalls): topics that share interconnections sit
 *     close, with a small gap, dissimilar ones further apart, and Knowledge is never on a straight line
 *     between them; the long spokes are only Knowledge → topic hub;
 *   - an idea linked to just one other idea of its topic is a short twig on that idea (at most three
 *     per idea);
 *   - ideas that link to another topic take the side of their ball that faces it; interconnections
 *     act as weak springs, while a guardrail keeps every idea inside its own ball.
 * Positions relax toward those targets with short-range repulsion, and existing positions are kept
 * when the graph changes, so new ideas grow into their branch instead of reshuffling everything.
 */

export interface Layout3DNode {
	id: string;
	/** Persisted 2D layout position (unused by the tree; kept for API parity). */
	x: number;
	y: number;
	cluster: string | null;
	/** Explicit tree parent (Study: an idea's topic). When any node has one, the tree is taken as given, not derived. */
	parent?: string;
}

export interface Layout3DEdge { from: string; to: string }

/** T183: translate link endpoints (ids) into index pairs a layout can consume. */
export function linkPairsFromEdges(ids: ReadonlyArray<string>, edges: Iterable<{ from: string; to: string }>): Array<readonly [number, number]> {
	const index = new Map(ids.map((id, i) => [id, i] as const));
	const out: Array<readonly [number, number]> = [];
	for (const e of edges) { const a = index.get(e.from), b = index.get(e.to); if (a !== undefined && b !== undefined) out.push([a, b]); }
	return out;
}

/**
 * T183: after a link set changes, nudge each subject cluster centre toward the subjects it
 * shares links with (strength scaled by link count, capped). Unlinked clusters stay put.
 * Pure: `centres` maps cluster id → [x,y,z]; `weights` maps "a|b" (sorted) → link count.
 */
export function pullLinkedClusters(
	centres: ReadonlyMap<string, readonly [number, number, number]>,
	weights: ReadonlyMap<string, number>,
	strength = 0.12,
	cap = 0.4,
): Map<string, [number, number, number]> {
	const out = new Map<string, [number, number, number]>();
	for (const [id, c] of centres) out.set(id, [c[0], c[1], c[2]]);
	for (const [key, w] of weights) {
		const [a, b] = key.split("|");
		const ca = out.get(a!), cb = out.get(b!);
		if (!ca || !cb) continue;
		const f = Math.min(cap, strength * w);
		const d: [number, number, number] = [(cb[0] - ca[0]) * f, (cb[1] - ca[1]) * f, (cb[2] - ca[2]) * f];
		for (let k = 0; k < 3; k++) { ca[k]! += d[k]! / 2; cb[k]! -= d[k]! / 2; }
	}
	return out;
}

/** Rotate v about the axis taking unit vector `from` onto unit vector `to` (Rodrigues). */
export function rotateOnto(v: readonly number[], from: readonly number[], to: readonly number[]): [number, number, number] {
	const ax = from[1]! * to[2]! - from[2]! * to[1]!, ay = from[2]! * to[0]! - from[0]! * to[2]!, az = from[0]! * to[1]! - from[1]! * to[0]!;
	const s = Math.hypot(ax, ay, az), c = from[0]! * to[0]! + from[1]! * to[1]! + from[2]! * to[2]!;
	if (s < 1e-9) return c > 0 ? [v[0]!, v[1]!, v[2]!] : [-v[0]!, -v[1]!, -v[2]!];
	const k = [ax / s, ay / s, az / s] as const;
	const kv = k[0] * v[0]! + k[1] * v[1]! + k[2] * v[2]!;
	const cr = [k[1] * v[2]! - k[2] * v[1]!, k[2] * v[0]! - k[0] * v[2]!, k[0] * v[1]! - k[1] * v[0]!];
	return [0, 1, 2].map((i) => v[i]! * c + cr[i]! * s + k[i]! * kv * (1 - c)) as [number, number, number];
}

/** Move subject centres together by shared-link weight, then keep every pair at least `minSep` apart. Unlinked pairs only move when overlapping. */
export function placeLinkedSubjects(centres: ReadonlyArray<readonly [number, number, number]>, weights: ReadonlyMap<string, number>, minSep: number): Array<[number, number, number]> {
	const m = new Map(centres.map((c, i) => [String(i), c] as const));
	const pulled = pullLinkedClusters(m, weights, 0.3, 0.7);
	const out = centres.map((_, i) => pulled.get(String(i))!);
	for (let pass = 0; pass < 12; pass++) {
		for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) {
			const d = [out[b]![0] - out[a]![0], out[b]![1] - out[a]![1], out[b]![2] - out[a]![2]];
			const len = Math.hypot(d[0]!, d[1]!, d[2]!) || 1e-6;
			if (len >= minSep) continue;
			const push = (minSep - len) / 2 / len;
			for (let k = 0; k < 3; k++) { out[a]![k]! -= d[k]! * push; out[b]![k]! += d[k]! * push; }
		}
	}
	return out;
}

/** Tilt subject directions on the shell toward linked subjects (by link weight), never closer than `minAngle`. */
export function pullDirections(dirs: ReadonlyArray<readonly [number, number, number]>, weights: ReadonlyMap<string, number>, minAngle: number): Array<[number, number, number]> {
	const out = dirs.map((d) => [d[0], d[1], d[2]] as [number, number, number]);
	const nrm = (v: number[]): [number, number, number] => { const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1; return [v[0]! / l, v[1]! / l, v[2]! / l]; };
	for (const [key, w] of weights) {
		const [a, b] = key.split("|").map(Number) as [number, number];
		const f = Math.min(0.35, 0.12 * w);
		for (let step = 0; step < 6; step++) {
			const na = nrm([0, 1, 2].map((q) => out[a]![q]! + (out[b]![q]! - out[a]![q]!) * f * 0.5));
			const nb = nrm([0, 1, 2].map((q) => out[b]![q]! + (out[a]![q]! - out[b]![q]!) * f * 0.5));
			if (Math.acos(Math.max(-1, Math.min(1, na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]))) < minAngle) break;
			out[a] = na; out[b] = nb;
		}
	}
	return out;
}

export const LAYOUT_LINK_DISTANCE = 40;

/**
 * Live view tuning for the Study graph (owner 2026-11-19: "sliders like edge length, edge width, node size, friction,
 * spacing, gravity, centre, colours, glow"). Layout fields move the nodes; look fields only change the drawing.
 */
export interface GraphTuning {
	/** Distance between levels (centre → subjects → topics → ideas). */
	edgeLength: number;
	/** How far subjects sit from the centre (relative to edgeLength). */
	centreDistance: number;
	/** Distance from a subject to its topics. */
	topicDistance: number;
	/** Distance from a topic to its ideas. */
	ideaDistance: number;
	/** How widely topics and ideas fan out, and how hard neighbours push apart. */
	spacing: number;
	/** How strongly every node is pulled to its place. */
	gravity: number;
	/** Damping of motion (0 = slides on ice, 1 = stops at once). */
	friction: number;
	nodeSize: number;
	edgeWidth: number;
	saturation: number;
	brightness: number;
	glow: number;
	/** Absolute drawing-buffer ratio for the 3D canvas (0.5–2). SSR-safe compile-time default; the
	 *  real first-run value is resolved from devicePixelRatio when the tuning record is read. */
	pixelRatio: number;
	/** When names appear while zooming (higher = they show from further away). */
	labels: number;
	/** Name every subject at all times. */
	subjectNames: boolean;
	rotate: boolean;
}
export const DEFAULT_TUNING: GraphTuning = { edgeLength: 1, centreDistance: 1, topicDistance: 1, ideaDistance: 1, spacing: 1, gravity: 1, friction: 0.4, nodeSize: 1, edgeWidth: 1, saturation: 0.26, brightness: 0.56, glow: 0.35, pixelRatio: 1, labels: 1, subjectNames: false, rotate: true };
/** The virtual centre every topic hangs from. */
export const ROOT_ID = "__lh_root__";
/** The virtual hub of one topic group. */
export const hubId = (cluster: string): string => `__lh_hub__:${cluster}`;
export const isVirtualId = (id: string): boolean => id === ROOT_ID || id.startsWith("__lh_hub__:");
const isImpId = (id: string): boolean => id.startsWith("arg_");

export const NODE_IDEA = 0;
export const NODE_JUNCTION = 1;
export const NODE_HUB = 2;
export const NODE_ROOT = 3;

/** Short twigs one idea may carry; more single-link leaves become spokes of the topic. */
const MAX_TWIGS = 3;
/** The anchor key for ideas with no topic (they share one region of their own). */
const LOOSE = "";

const MIN_ALPHA = 0.004;
const ALPHA_DECAY = 0.982;
const VELOCITY_DECAY = 0.6;
const FULL_PAIRS_LIMIT = 700;
const SAMPLE_PER_NODE = 90;
const TARGET_PULL = 0.22;
const LINK_PULL = 0.08;
const BALL_GUARD = 0.5;
/** The guardrail engages a little outside the ball's radius. */
const BALL_SLACK = 1.12;

/** Small deterministic hash in [0, 1): stable seeding without Math.random. */
export function hash01(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
	return ((h >>> 0) % 100000) / 100000;
}

/** Radius of one topic's ball of k ideas: about 0.9 link-lengths between neighbouring ideas. */
export function ballRadius(k: number): number {
	return LAYOUT_LINK_DISTANCE * Math.max(0.6, 0.55 * Math.cbrt(Math.max(k, 1)));
}

/** Ball centres, relative to Knowledge at the origin (owner, 2026-11-18: "interconnected topics closer in
 *  the third dimension, never polar opposites of the centre, not flat").
 *
 *  A small deterministic simulation over the balls alone: topics that share interconnections are pulled
 *  together until only a small gap remains (the more links, the smaller), unlinked topics keep a wider
 *  berth, and no two balls ever overlap. Knowledge is then placed so the picture is truly 3D: with up to
 *  three topics it sits OFF the line/plane the balls form (two topics and Knowledge make a triangle, never
 *  a straight line); with more, the balls are kept clear of their middle and Knowledge sits there.
 *  `weights` maps "a|b" (sorted) to the number of interconnections between topics. */
export function placeBalls(radii: ReadonlyMap<string, number>, weights: ReadonlyMap<string, number> = new Map(), anchors: ReadonlyMap<string, readonly [number, number, number]> = new Map()): Map<string, [number, number, number]> {
	const L = LAYOUT_LINK_DISTANCE;
	const keys = [...radii.keys()].sort((a, b) => (radii.get(b)! - radii.get(a)!) || (a < b ? -1 : 1));
	const k = keys.length, out = new Map<string, [number, number, number]>();
	if (!k) return out;
	const R = keys.map((key) => radii.get(key)!), maxR = Math.max(...R);
	const w = (a: number, b: number) => { const x = keys[a]!, y = keys[b]!; return weights.get(x < y ? `${x}|${y}` : `${y}|${x}`) ?? 0; };
	// Seed: an even spread (linked topics already neighbours), tilted off any axis so nothing starts flat.
	const sizes = new Map(keys.map((key, i) => [key, R[i]!]));
	const seed = placeTopics(sizes, weights);
	// Field-anchored (Study) balls sit closer in, so a subject's own branches stay readable at the fitted zoom.
	const spread = anchors.size ? maxR * 1.7 + L * 1.4 : maxR * 3 + L * 2;
	const tilt = (v: readonly number[]): [number, number, number] => [v[0]! * 0.94 + v[1]! * 0.2, v[1]! * 0.94 - v[0]! * 0.2 + v[2]! * 0.27, v[2]! * 0.96 - v[1]! * 0.27];
	// A ball with an anchor (Study: the subject's field) starts on, and is pulled toward, its anchor's direction.
	const A = keys.map((key) => anchors.get(key));
	const P = keys.map((key, i) => (A[i] ? (A[i]!.map((x, j) => x * spread + (hash01(key + j) - 0.5) * L) as [number, number, number]) : (tilt(seed.get(key)!).map((x) => x * spread) as [number, number, number])));
	const many = k >= 4;
	for (let it = 0; it < 500; it++) {
		const F = P.map(() => [0, 0, 0]);
		for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) {
			const dx = P[b]![0] - P[a]![0], dy = P[b]![1] - P[a]![1], dz = P[b]![2] - P[a]![2];
			const d = Math.hypot(dx, dy, dz) + 1e-6, links = w(a, b);
			const touch = R[a]! + R[b]! + L * 0.8;
			const rest = links > 0 ? R[a]! + R[b]! + L * (0.9 + 2.4 / (1 + links)) : R[a]! + R[b]! + L * 3.5;
			let f = 0;
			if (links > 0) f = (d - rest) * 0.06; // linked: settle at the small gap
			else if (d < rest) f = (d - rest) * 0.06; // unlinked: only keep a berth
			if (d < touch) f += (d - touch) * 0.3; // never overlap
			const ux = dx / d, uy = dy / d, uz = dz / d;
			F[a]![0]! += ux * f; F[a]![1]! += uy * f; F[a]![2]! += uz * f;
			F[b]![0]! -= ux * f; F[b]![1]! -= uy * f; F[b]![2]! -= uz * f;
		}
		let cx = 0, cy = 0, cz = 0;
		for (const p of P) { cx += p[0]; cy += p[1]; cz += p[2]; }
		cx /= k; cy /= k; cz /= k;
		for (let a = 0; a < k; a++) {
			// Gentle compaction toward the middle; with many topics, keep the middle clear for Knowledge.
			F[a]![0]! -= (P[a]![0] - cx) * 0.01; F[a]![1]! -= (P[a]![1] - cy) * 0.01; F[a]![2]! -= (P[a]![2] - cz) * 0.01;
			if (many) {
				const dx = P[a]![0] - cx, dy = P[a]![1] - cy, dz = P[a]![2] - cz, d = Math.hypot(dx, dy, dz) + 1e-6, clear = R[a]! + L * 2.5;
				if (d < clear) { const f = (clear - d) * 0.2; F[a]![0]! += (dx / d) * f; F[a]![1]! += (dy / d) * f; F[a]![2]! += (dz / d) * f; }
			}
		}
		for (let a = 0; a < k; a++) {
			const anchor = A[a];
			if (!anchor) continue;
			const d = Math.max(Math.hypot(P[a]![0], P[a]![1], P[a]![2]), spread * 0.8);
			for (let j = 0; j < 3; j++) F[a]![j]! += (anchor[j]! * d - P[a]![j]!) * 0.05;
		}
		for (let a = 0; a < k; a++) { const p = P[a]!, q = F[a]!; p[0] += q[0]!; p[1] += q[1]!; p[2] += q[2]!; }
	}
	// Study: balls placed by their fields already surround the centre, which stays at the origin.
	if (anchors.size) { keys.forEach((key, i) => out.set(key, [P[i]![0], P[i]![1], P[i]![2]])); return out; }
	// Where Knowledge goes.
	let cx = 0, cy = 0, cz = 0;
	for (const p of P) { cx += p[0]; cy += p[1]; cz += p[2]; }
	cx /= k; cy /= k; cz /= k;
	let knowledge: [number, number, number] = [cx, cy, cz];
	if (!many) {
		// Off the balls' line / plane, "above" them where possible.
		let nx = 0, ny = 1, nz = 0;
		if (k === 2) {
			const ux = P[1]![0] - P[0]![0], uy = P[1]![1] - P[0]![1], uz = P[1]![2] - P[0]![2], ul = Math.hypot(ux, uy, uz) || 1;
			const dot = uy / ul; nx = -dot * ux / ul; ny = 1 - dot * uy / ul; nz = -dot * uz / ul;
		} else if (k === 3) {
			const ax = P[1]![0] - P[0]![0], ay = P[1]![1] - P[0]![1], az = P[1]![2] - P[0]![2];
			const bx = P[2]![0] - P[0]![0], by = P[2]![1] - P[0]![1], bz = P[2]![2] - P[0]![2];
			nx = ay * bz - az * by; ny = az * bx - ax * bz; nz = ax * by - ay * bx;
			if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
		}
		const nl = Math.hypot(nx, ny, nz) || 1;
		const lift = Math.max(maxR * 2.4, L * 4);
		knowledge = [cx + (nx / nl) * lift, cy + (ny / nl) * lift, cz + (nz / nl) * lift];
	}
	keys.forEach((key, i) => out.set(key, [P[i]![0] - knowledge[0], P[i]![1] - knowledge[1], P[i]![2] - knowledge[2]]));
	return out;
}

/** k points spread evenly over the unit sphere. Deterministic. Small counts use the exact optimum
 *  (2: opposite sides, 3: a triangle around the equator, 4: a tetrahedron); more use a Fibonacci lattice. */
export function fibonacciSphere(k: number): Array<[number, number, number]> {
	const out: Array<[number, number, number]> = [];
	if (k <= 0) return out;
	if (k === 1) return [[0, 0, 1]];
	if (k === 2) return [[1, 0, 0], [-1, 0, 0]];
	if (k === 3) return [0, 1, 2].map((i) => [Math.cos((i * 2 * Math.PI) / 3), 0, Math.sin((i * 2 * Math.PI) / 3)]);
	if (k === 4) { const c = 1 / Math.sqrt(3); return [[c, c, c], [c, -c, -c], [-c, c, -c], [-c, -c, c]]; }
	const golden = Math.PI * (3 - Math.sqrt(5));
	for (let i = 0; i < k; i++) {
		const y = 1 - (2 * (i + 0.5)) / k;
		const r = Math.sqrt(Math.max(0, 1 - y * y));
		const t = golden * i;
		out.push([Math.cos(t) * r, y, Math.sin(t) * r]);
	}
	return out;
}

/** k unit directions spread evenly inside the cone of half-angle `w` around unit `axis`. One child
 *  continues straight along the axis, so a chain reads as a straight branch. */
export function coneDirections(axis: readonly [number, number, number], w: number, k: number): Array<[number, number, number]> {
	if (k <= 0) return [];
	if (k === 1) return [[axis[0], axis[1], axis[2]]];
	const [ax, ay, az] = axis;
	const helper: [number, number, number] = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0];
	let ux = helper[1] * az - helper[2] * ay, uy = helper[2] * ax - helper[0] * az, uz = helper[0] * ay - helper[1] * ax;
	const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
	const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
	const golden = Math.PI * (3 - Math.sqrt(5)), cosW = Math.cos(w), out: Array<[number, number, number]> = [];
	for (let i = 0; i < k; i++) {
		const z = 1 - (1 - cosW) * ((i + 0.5) / k);
		const r = Math.sqrt(Math.max(0, 1 - z * z)), t = golden * i;
		const a = Math.cos(t) * r, b = Math.sin(t) * r;
		out.push([a * ux + b * vx + z * ax, a * uy + b * vy + z * ay, a * uz + b * vz + z * az]);
	}
	return out;
}

const angleBetween = (a: readonly number[], b: readonly number[]) =>
	Math.acos(Math.max(-1, Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!)));

/** One region direction per topic. Directions come from an even lattice; the biggest topic takes the
 *  first, then each next topic is the one most interconnected with those already placed, taking the
 *  free direction that minimises its link-weighted angle to them — so linked topics are neighbours.
 *  Deterministic. `weights` maps "a|b" (sorted) to the number of interconnections between topics. */
export function placeTopics(sizes: ReadonlyMap<string, number>, weights: ReadonlyMap<string, number> = new Map()): Map<string, [number, number, number]> {
	const topics = [...sizes.keys()].sort((a, b) => (sizes.get(b)! - sizes.get(a)!) || (a < b ? -1 : 1));
	const dirs = fibonacciSphere(topics.length);
	const w = (a: string, b: string) => weights.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? 0;
	const out = new Map<string, [number, number, number]>();
	const free = new Set(dirs.map((_, i) => i));
	const left = new Set(topics);
	while (left.size) {
		let pick = "", best = -1;
		for (const t of topics) {
			if (!left.has(t)) continue;
			const score = [...out.keys()].reduce((s, p) => s + w(t, p), 0);
			if (score > best) { best = score; pick = t; }
		}
		let slot = -1, cost = Infinity;
		for (const i of free) {
			const c = [...out].reduce((s, [p, d]) => s + w(pick, p) * angleBetween(dirs[i]!, d), 0);
			if (c < cost - 1e-9) { cost = c; slot = i; }
		}
		out.set(pick, dirs[slot]!);
		free.delete(slot); left.delete(pick);
	}
	return out;
}

export interface KnowledgeTree {
	/** Every node id: the input nodes in order, then the hubs, then the root. */
	ids: string[];
	kind: number[];
	/** Tree parent per index (-1 for the root and for junctions). */
	parent: number[];
	depth: number[];
	/** The topic group each index belongs to (hubs: their own group; root/ungrouped/junctions: null). */
	group: (string | null)[];
	/** Idea ↔ idea links (junctions contracted) that are NOT tree branches. */
	cross: Array<[number, number]>;
}

/** Derive the centre → topic → idea tree (see the module doc). Pure and deterministic. */
export function buildKnowledgeTree(nodes: readonly { id: string; cluster: string | null; parent?: string }[], edges: readonly Layout3DEdge[], extraGroups: readonly string[] = []): KnowledgeTree {
	const ids = nodes.map((n) => n.id);
	const group: (string | null)[] = nodes.map((n) => (isImpId(n.id) ? null : n.cluster));
	const kind: number[] = nodes.map((n) => (isImpId(n.id) ? NODE_JUNCTION : NODE_IDEA));
	const index = new Map(ids.map((id, i) => [id, i]));
	// Idea ↔ idea adjacency, junctions contracted (a junction links all of its ideas).
	const adj: Set<number>[] = ids.map(() => new Set());
	const junctionMembers = new Map<number, number[]>();
	for (const e of edges) {
		const a = index.get(e.from), b = index.get(e.to);
		if (a === undefined || b === undefined || a === b) continue;
		const ja = kind[a] === NODE_JUNCTION, jb = kind[b] === NODE_JUNCTION;
		if (!ja && !jb) { adj[a]!.add(b); adj[b]!.add(a); }
		else if (ja && !jb) junctionMembers.set(a, [...(junctionMembers.get(a) ?? []), b]);
		else if (jb && !ja) junctionMembers.set(b, [...(junctionMembers.get(b) ?? []), a]);
	}
	for (const members of junctionMembers.values()) for (const a of members) for (const b of members) if (a !== b) adj[a]!.add(b);

	// Extra groups (Study: subjects with nothing in them yet) still get their hub.
	const groups = [...new Set([...group.filter((g): g is string => g !== null), ...extraGroups])].sort();
	const hubIndex = new Map<string, number>();
	for (const g of groups) { hubIndex.set(g, ids.length); ids.push(hubId(g)); kind.push(NODE_HUB); group.push(g); }
	const root = ids.length; ids.push(ROOT_ID); kind.push(NODE_ROOT); group.push(null);

	const parent = ids.map(() => -1), depth = ids.map(() => 0);
	for (const h of hubIndex.values()) parent[h] = root;
	const byGroup = new Map<string | null, number[]>();
	for (let i = 0; i < nodes.length; i++) if (kind[i] === NODE_IDEA) byGroup.set(group[i]!, [...(byGroup.get(group[i]!) ?? []), i]);
	// Owner, 2026-11-18: no long edges, keep the round shape. Every idea hangs straight off its
	// topic's hub (one spoke each, all about the same length); an idea linked to exactly ONE other
	// idea of its topic, which itself has other links there, sits as a short twig on that idea.
	// Everything else is an interconnection (shown on hover / selection only).
	const explicit = nodes.some((n) => n.parent !== undefined);
	for (const [g, members] of byGroup) {
		const top = g === null ? root : hubIndex.get(g)!;
		if (explicit) {
			// Study: the tree is given (subject hub → topic → subtopic → idea), subtopics may add a level.
			for (const i of members) { const p = nodes[i]!.parent !== undefined ? index.get(nodes[i]!.parent!) : undefined; parent[i] = p !== undefined && p !== i ? p : top; }
			continue;
		}
		const inTopic = (i: number) => [...adj[i]!].filter((j) => kind[j] === NODE_IDEA && group[j] === g);
		const twigCount = new Map<number, number>();
		for (const i of [...members].sort((a, b) => (ids[a]! < ids[b]! ? -1 : 1))) {
			const near = inTopic(i);
			const host = near.length === 1 && inTopic(near[0]!).length >= 2 ? near[0]! : -1;
			// At most MAX_TWIGS per idea: a hub-like idea's many leaves become spokes that fill the region.
			if (host >= 0 && (twigCount.get(host) ?? 0) < MAX_TWIGS) { parent[i] = host; twigCount.set(host, (twigCount.get(host) ?? 0) + 1); }
			else parent[i] = top;
		}
	}
	// 02-T161: depth is the length of the parent chain, so a subtopic's idea gets a fourth shell instead
	// of inheriting the flat topic radius. Cycle-safe: a repeated node stops the walk.
	for (let i = 0; i < ids.length; i++) {
		let d = 0, p = parent[i]!, seen = new Set<number>([i]);
		while (p >= 0 && !seen.has(p)) { seen.add(p); d++; p = parent[p]!; }
		depth[i] = d;
	}
	const cross: Array<[number, number]> = [];
	for (let a = 0; a < nodes.length; a++) for (const b of adj[a]!) if (a < b && parent[a] !== b && parent[b] !== a) cross.push([a, b]);
	return { ids, kind, parent, depth, group, cross };
}

export class Layout3D {
	ids: string[] = [];
	kind: number[] = [];
	parent: number[] = [];
	depth: number[] = [];
	group: (string | null)[] = [];
	/** x, y, z per node, packed. */
	pos = new Float32Array(0);
	/** The outer extent of the hive (cluster distance + the biggest ball). */
	radius = LAYOUT_LINK_DISTANCE * 4;
	private vel = new Float32Array(0);
	private target = new Float32Array(0);
	/** Per node: its topic ball's centre and the guardrail radius (NaN = unguarded). */
	private ballCentre = new Float32Array(0);
	private ballLimit: number[] = [];
	/** Twigs: their offset from their idea, so they follow the idea wherever it settles. */
	private twigOffset = new Float32Array(0);
	private isTwig: boolean[] = [];
	private cross: Array<[number, number]> = [];
	/** T183: explicit link pairs (indices) attracting their endpoints in the layout. */
	private linkPairs: Array<readonly [number, number]> = [];
	private index = new Map<string, number>();
	private junctions = new Map<number, number[]>();
	alpha = 0;
	private rng = 1;

	get count(): number { return this.ids.length; }
	indexOf(id: string): number { return this.index.get(id) ?? -1; }
	get settled(): boolean { return this.alpha < MIN_ALPHA; }

	private random(): number { this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0; return this.rng / 4294967296; }

	/** Replace the graph. Existing nodes keep their position; new ones start at their branch target. */
	/** Study: each group's preferred direction from the centre (its field). */
	private anchors: ReadonlyMap<string, readonly [number, number, number]> = new Map();
	/** Study data (explicit tree / anchors): shells instead of topic balls. */
	private explicit = false;
	/** Study topic ids, so a subtopic is identified by membership + depth, not by having children. */
	private topicIds: ReadonlySet<string> | null = null;
	tune: GraphTuning = { ...DEFAULT_TUNING };
	/** Study: true = shells around the centre; false = every subject is the centre of its own cluster. */
	private centred = true;

	/** Switch between the centred globe and subject-centred clusters. Returns true when the layout changed. */
	setCentred(on: boolean): boolean {
		if (on === this.centred) return false;
		this.centred = on;
		if (this.explicit && this.ids.length) { this.computeTargets(); this.alpha = Math.max(this.alpha, 0.7); }
		return true;
	}

	/** Apply new tuning: re-place the nodes and let them glide there. */
	setTuning(t: GraphTuning): void {
		const moved = t.edgeLength !== this.tune.edgeLength || t.centreDistance !== this.tune.centreDistance || t.topicDistance !== this.tune.topicDistance || t.ideaDistance !== this.tune.ideaDistance || t.spacing !== this.tune.spacing;
		this.tune = { ...t };
		if (moved && this.ids.length) this.computeTargets();
		this.alpha = Math.max(this.alpha, 0.5);
	}

	setGraph(nodes: Layout3DNode[], edges: Layout3DEdge[], anchors: ReadonlyMap<string, readonly [number, number, number]> = new Map(), topicIds?: ReadonlySet<string>): void {
		this.anchors = anchors;
		this.topicIds = topicIds ?? null;
		this.explicit = anchors.size > 0 || nodes.some((n) => n.parent !== undefined);
		const previous = new Map<string, [number, number, number]>();
		for (let i = 0; i < this.ids.length; i++) previous.set(this.ids[i]!, [this.pos[i * 3]!, this.pos[i * 3 + 1]!, this.pos[i * 3 + 2]!]);
		const tree = buildKnowledgeTree(nodes, edges, this.explicit ? [...anchors.keys()] : []);
		Object.assign(this, { ids: tree.ids, kind: tree.kind, parent: tree.parent, depth: tree.depth, group: tree.group, cross: tree.cross });
		const n = this.ids.length;
		this.index = new Map(this.ids.map((id, i) => [id, i]));
		this.junctions = new Map();
		for (const e of edges) {
			const a = this.index.get(e.from), b = this.index.get(e.to);
			if (a === undefined || b === undefined) continue;
			if (this.kind[a] === NODE_JUNCTION && this.kind[b] !== NODE_JUNCTION) this.junctions.set(a, [...(this.junctions.get(a) ?? []), b]);
			if (this.kind[b] === NODE_JUNCTION && this.kind[a] !== NODE_JUNCTION) this.junctions.set(b, [...(this.junctions.get(b) ?? []), a]);
		}
		this.computeTargets();
		this.pos = new Float32Array(n * 3);
		this.vel = new Float32Array(n * 3);
		let fresh = 0;
		for (let i = 0; i < n; i++) {
			if (this.kind[i] === NODE_ROOT) continue; // the centre stays exactly at the origin
			const old = previous.get(this.ids[i]!);
			if (old) { this.pos.set(old, i * 3); continue; }
			fresh++;
			const id = this.ids[i]!, j = LAYOUT_LINK_DISTANCE * 0.25;
			this.pos[i * 3] = this.target[i * 3]! + (hash01(id + "x") - 0.5) * j;
			this.pos[i * 3 + 1] = this.target[i * 3 + 1]! + (hash01(id + "y") - 0.5) * j;
			this.pos[i * 3 + 2] = this.target[i * 3 + 2]! + (hash01(id + "z") - 0.5) * j;
		}
		this.placeJunctions();
		this.alpha = previous.size === 0 ? 1 : Math.min(0.6, 0.08 + (fresh / Math.max(n, 1)) * 2);
	}

	/**
	 * T183: replace the cross-subject link edges driving the attraction force (ids, not indices).
	 * Called by the renderer whenever setData changes the link set. Repeated calls with the same
	 * links are a no-op for stability.
	 */
	setLinkEdges(edges: ReadonlyArray<{ from: string; to: string }>): void {
		const pairs = linkPairsFromEdges(this.ids, edges);
		const signature = JSON.stringify(pairs);
		if (signature === this.linkSignature) return;
		this.linkSignature = signature;
		this.linkPairs = pairs;
		// Subject-level attraction: re-place the clusters; the tick settles them smoothly.
		if (this.ids.length) { this.computeTargets(); this.alpha = Math.max(this.alpha, 0.5); }
	}

	private linkSignature = "";

	/** The topic an index is anchored to (ungrouped ideas share the LOOSE region). */
	private regionKey(i: number): string | null {
		if (this.kind[i] === NODE_ROOT || this.kind[i] === NODE_JUNCTION) return null;
		return this.group[i] ?? LOOSE;
	}

	/** Branch targets: each topic a ball of ideas around its hub, the balls far out around Knowledge. */
	private computeTargets(): void {
		const n = this.ids.length, L = LAYOUT_LINK_DISTANCE;
		this.target = new Float32Array(n * 3);
		this.ballCentre = new Float32Array(n * 3);
		this.ballLimit = new Array<number>(n).fill(Number.NaN);
		this.twigOffset = new Float32Array(n * 3);
		this.isTwig = new Array<boolean>(n).fill(false);
		const children: number[][] = this.ids.map(() => []);
		let root = -1;
		for (let i = 0; i < n; i++) {
			if (this.kind[i] === NODE_ROOT) root = i;
			const p = this.parent[i]!;
			if (p >= 0) children[p]!.push(i);
		}
		if (root < 0) return;
		if (this.explicit) { this.computeShellTargets(children, root); return; }
		for (const c of children) c.sort((a, b) => (children[b]!.length - children[a]!.length) || (this.ids[a]! < this.ids[b]! ? -1 : 1));

		// Topics: ball sizes from their idea counts; neighbours by shared interconnections.
		const ideas = new Map<string, number>();
		for (let i = 0; i < n; i++) if (this.kind[i] === NODE_IDEA) { const k = this.regionKey(i)!; ideas.set(k, (ideas.get(k) ?? 0) + 1); }
		const weights = new Map<string, number>();
		for (const [a, b] of this.cross) {
			const ka = this.regionKey(a), kb = this.regionKey(b);
			if (ka === null || kb === null || ka === kb) continue;
			const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
			weights.set(key, (weights.get(key) ?? 0) + 1);
		}
		const ball = new Map([...ideas].map(([k, c]) => [k, ballRadius(c)]));
		const centres = placeBalls(ball, weights, this.anchors);
		this.radius = Math.max(L * 4, ...[...centres].map(([k, c]) => Math.hypot(...c) + ball.get(k)!));
		const centre = (k: string): [number, number, number] => centres.get(k)!;
		const setTarget = (i: number, p: readonly number[]) => { this.target[i * 3] = p[0]!; this.target[i * 3 + 1] = p[1]!; this.target[i * 3 + 2] = p[2]!; };
		const guard = (i: number, k: string, extra = 0) => {
			const c = centre(k);
			this.ballCentre[i * 3] = c[0]; this.ballCentre[i * 3 + 1] = c[1]; this.ballCentre[i * 3 + 2] = c[2];
			this.ballLimit[i] = ball.get(k)! * BALL_SLACK + extra;
		};

		// Which way each idea would like to lean: toward the topics it (or its twigs) link to.
		const pref = new Float32Array(n * 3);
		for (const [a, b] of this.cross) {
			const ka = this.regionKey(a), kb = this.regionKey(b);
			if (ka === null || kb === null || ka === kb) continue;
			// Toward the linked ball: the direction from this ball's centre to the other's.
			const ca = centre(ka), cb = centre(kb), d = Math.hypot(cb[0] - ca[0], cb[1] - ca[1], cb[2] - ca[2]) || 1;
			for (let k = 0; k < 3; k++) { const u = (cb[k]! - ca[k]!) / d; pref[a * 3 + k]! += u; pref[b * 3 + k]! -= u; }
		}
		for (let i = 0; i < n; i++) if (this.isTwigCandidate(i)) { const p = this.parent[i]!; for (let k = 0; k < 3; k++) pref[p * 3 + k]! += pref[i * 3 + k]!; }

		// Slots filling a ball evenly (directions from the lattice, radii by volume), outermost first.
		const ballSlots = (k: number, R: number): Array<[number, number, number]> => {
			const d = fibonacciSphere(k);
			return d.map((u, j) => { const r = R * Math.cbrt((j + 0.5) / k); return [u[0] * r, u[1] * r, u[2] * r] as [number, number, number]; })
				.sort((a, b) => Math.hypot(...b) - Math.hypot(...a));
		};
		/** Ideas with the strongest lean take the slot reaching furthest toward their lean. */
		const assign = (members: number[], slots: Array<[number, number, number]>): Array<[number, number, number]> => {
			const out = new Array<[number, number, number]>(members.length), free = new Set(slots.map((_, j) => j));
			const lean = (c: number) => Math.hypot(pref[c * 3]!, pref[c * 3 + 1]!, pref[c * 3 + 2]!);
			const order = members.map((c, j) => ({ c, j })).sort((x, y) => lean(y.c) - lean(x.c) || x.j - y.j);
			for (const { c, j } of order) {
				let slot = -1;
				if (lean(c) > 1e-9) {
					let best = -Infinity;
					for (const f of free) { const p = slots[f]!, dot = p[0] * pref[c * 3]! + p[1] * pref[c * 3 + 1]! + p[2] * pref[c * 3 + 2]!; if (dot > best) { best = dot; slot = f; } }
				} else slot = [...free].pop()!; // no lean: the innermost free slot, leaving the surface to linked ideas
				out[j] = slots[slot]!; free.delete(slot);
			}
			return out;
		};
		const twigStep = L * 0.35;
		const fillBall = (key: string, members: number[]) => {
			const c = centre(key), R = ball.get(key)!;
			const slots = assign(members, ballSlots(members.length, R));
			members.forEach((m, j) => {
				const o = slots[j]!;
				setTarget(m, [c[0] + o[0], c[1] + o[1], c[2] + o[2]]); guard(m, key);
				const twigs = children[m]!;
				if (!twigs.length) return;
				// Twigs: just outside their idea, pointing away from the ball's centre.
				const len = Math.hypot(...o);
				const out: [number, number, number] = len > 1e-6 ? [o[0] / len, o[1] / len, o[2] / len] : (() => { const c = centre(key), l = Math.hypot(...c) || 1; return [c[0] / l, c[1] / l, c[2] / l] as [number, number, number]; })();
				// Many children (a Study topic's ideas) open a wider cone further out, so they never bunch up.
				const step = twigs.length > 3 ? L * (0.62 + 0.05 * Math.min(twigs.length, 12)) : twigStep;
				const cone = twigs.length === 1 ? 0 : twigs.length > 3 ? Math.min(1.25, 0.55 + 0.07 * twigs.length) : 0.7;
				coneDirections(out, cone, twigs.length).forEach((td, t) => {
					const tw = twigs[t]!;
					this.isTwig[tw] = true;
					for (let k = 0; k < 3; k++) this.twigOffset[tw * 3 + k] = td[k]! * step;
					setTarget(tw, [c[0] + o[0] + td[0] * step, c[1] + o[1] + td[1] * step, c[2] + o[2] + td[2] * step]);
					guard(tw, key, step);
				});
			});
		};
		const loose: number[] = [];
		for (const top of children[root]!) {
			if (this.kind[top] !== NODE_HUB) { loose.push(top); continue; }
			const key = this.group[top]!;
			setTarget(top, centre(key)); guard(top, key);
			fillBall(key, children[top]!);
		}
		if (loose.length) fillBall(LOOSE, loose);
	}

	/** 02-T161 review: a subtopic is a topic node one level below another topic (root → hub → topic → subtopic).
	 *  Classifying by "has children" reclassified idea twigs in non-Study graphs, so use topic membership + depth. */
	private isSubtopic(i: number): boolean {
		return !!this.topicIds && this.topicIds.has(this.ids[i]!) && this.depth[i] === 3;
	}

	/**
	 * Study layout (owner 2026-11-19): even shells growing outward from the centre. Every subject sits on the same
	 * sphere (its direction = its field anchor), its topics on a wider sphere inside a cone around it, their ideas on
	 * the next sphere around each topic. Cones are narrowed so neighbouring subjects never overlap.
	 */
	private computeShellTargets(children: number[][], root: number): void {
		if (!this.centred) { this.computeClusterTargets(children, root); return; }
		const L = LAYOUT_LINK_DISTANCE * this.tune.edgeLength, sp = this.tune.spacing;
		const R1 = L * 2.4 * this.tune.centreDistance, R2 = R1 + L * 1.8 * this.tune.topicDistance, R3 = R2 + L * 1.4 * this.tune.ideaDistance;
		// 02-T161: the fourth shell sits between topics and ideas, so a subtopic hugs its parent topic.
		const R2b = R2 + (R3 - R2) * 0.45;
		const setTarget = (i: number, d: readonly number[], r: number) => { this.target[i * 3] = d[0]! * r; this.target[i * 3 + 1] = d[1]! * r; this.target[i * 3 + 2] = d[2]! * r; };
		const norm = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1; return [v[0]! / l, v[1]! / l, v[2]! / l]; };
		const tops = children[root]!;
		const fallback = fibonacciSphere(tops.length);
		const dirs0 = tops.map((t, k) => norm(this.kind[t] === NODE_HUB ? this.anchors.get(this.group[t]!) ?? fallback[k]! : fallback[k]!));
		const links = this.subjectLinks(tops);
		const minA0 = dirs0.length > 1 ? Math.min(...dirs0.flatMap((d, k) => dirs0.map((o, j) => (j === k ? Infinity : angleBetween(d, o))))) : Math.PI;
		const dirs = links.weights.size ? pullDirections(dirs0, links.weights, minA0) : dirs0;
		const room = dirs.map((d, k) => (dirs.length > 1 ? Math.min(...dirs.map((o, j) => (j === k ? Infinity : angleBetween(d, o)))) / 2 : Math.PI / 2));
		tops.forEach((top, k) => {
			setTarget(top, dirs[k]!, R1);
			const kids = children[top]!;
			const wT = Math.min(room[k]! * 0.85, (0.12 + 0.09 * kids.length) * sp);
			const tdirs = coneDirections(dirs[k]!, kids.length === 1 ? 0 : wT, kids.length);
			// Facing: rotate the topics so the linked ones sit toward the linked subjects.
			const lj = kids.map((t, j) => (links.linkedTopics[k]!.has(t) ? j : -1)).filter((j) => j >= 0);
			const fs = [0, 0, 0];
			for (const [x, y] of links.linkSub) if (x === k || y === k) { const o = dirs[x === k ? y : x]!; for (let q = 0; q < 3; q++) fs[q]! += o[q]! - dirs[k]![q]!; }
			if (lj.length && Math.hypot(fs[0]!, fs[1]!, fs[2]!) > 1e-6) {
				const mean = norm([0, 1, 2].map((q) => lj.reduce((acc, j) => acc + tdirs[j]![q]!, 0)));
				const face = norm([0, 1, 2].map((q) => dirs[k]![q]! + norm(fs)[q]! * 0.5));
				for (let j = 0; j < tdirs.length; j++) tdirs[j] = rotateOnto(tdirs[j]!, mean, face);
			}
			kids.forEach((t, j) => {
				setTarget(t, tdirs[j]!, R2);
				const below = children[t]!;
				if (!below.length) return;
				const roomT = kids.length > 1 ? Math.max(0.08, (wT * 1.6) / Math.sqrt(kids.length)) : room[k]! * 0.8;
				// In Study's explicit tree an idea is a leaf; subtopics are topic nodes at depth 3.
				const subs = below.filter((i) => this.isSubtopic(i));
				const ideas = below.filter((i) => !this.isSubtopic(i));
				if (ideas.length) {
					const wI = Math.min(roomT, (0.07 + 0.045 * ideas.length) * sp * (subs.length ? 0.5 : 1));
					const idirs = coneDirections(tdirs[j]!, ideas.length === 1 ? 0 : wI, ideas.length);
					ideas.forEach((idea, m) => setTarget(idea, idirs[m]!, R3));
				}
				if (subs.length) {
					const wS = Math.min(0.08 * sp, roomT * 0.3);
					const sdirs = coneDirections(tdirs[j]!, subs.length === 1 ? 0 : wS, subs.length);
					subs.forEach((s, m) => {
						setTarget(s, sdirs[m]!, R2b);
						const sIdeas = children[s]!;
						if (!sIdeas.length) return;
						const wSI = Math.min(0.06 * sp, wS * 0.8);
						coneDirections(sdirs[m]!, sIdeas.length === 1 ? 0 : wSI, sIdeas.length).forEach((d, q) => setTarget(sIdeas[q]!, d, R3));
					});
				}
			});
		});
		this.radius = Math.max(R3, R2b) + L;
	}


	/** Cross-subject link weights ("a|b" by subject order), linked topics per subject and subject pairs. */
	private subjectLinks(tops: number[]) {
		const topIdx = new Map(tops.map((t, k) => [t, k] as const));
		const anc = (i: number): number[] => { const path = [i]; for (let g = 0; g < 8 && this.parent[path[path.length - 1]!]! >= 0; g++) path.push(this.parent[path[path.length - 1]!]!); return path.reverse(); };
		const weights = new Map<string, number>();
		const linkedTopics = tops.map(() => new Set<number>());
		const linkSub: Array<[number, number]> = [];
		for (const [x, y] of this.linkPairs) {
			const px = anc(x), py = anc(y);
			const kx = topIdx.get(px[1]!), ky = topIdx.get(py[1]!);
			if (kx === undefined || ky === undefined || kx === ky) continue;
			const key = kx < ky ? `${kx}|${ky}` : `${ky}|${kx}`;
			weights.set(key, (weights.get(key) ?? 0) + 1);
			if (px[2] !== undefined) linkedTopics[kx]!.add(px[2]);
			if (py[2] !== undefined) linkedTopics[ky]!.add(py[2]);
			linkSub.push([kx, ky]);
		}
		return { weights, linkedTopics, linkSub };
	}

	/**
	 * Study without the centre: every subject is the middle of its own cluster. Its topics surround it on a small
	 * sphere, each topic's ideas fan out away from the subject, and the clusters sit apart in their field directions.
	 */
	private computeClusterTargets(children: number[][], root: number): void {
		const L = LAYOUT_LINK_DISTANCE * this.tune.edgeLength, sp = this.tune.spacing;
		const rT = L * 1.5 * this.tune.topicDistance, rI = L * 1.1 * this.tune.ideaDistance;
		const set = (i: number, p: readonly number[]) => { this.target[i * 3] = p[0]!; this.target[i * 3 + 1] = p[1]!; this.target[i * 3 + 2] = p[2]!; };
		const norm = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1; return [v[0]! / l, v[1]! / l, v[2]! / l]; };
		const tops = children[root]!;
		const fallback = fibonacciSphere(tops.length);
		const dirs = tops.map((t, k) => norm(this.kind[t] === NODE_HUB ? this.anchors.get(this.group[t]!) ?? fallback[k]! : fallback[k]!));
		const minAngle = dirs.length > 1 ? Math.min(...dirs.flatMap((d, k) => dirs.map((o, j) => (j === k ? Infinity : angleBetween(d, o))))) : Math.PI;
		const clusterR = rT + rI + L * 0.8;
		// Far enough out that neighbouring clusters never touch.
		const D = dirs.length > 1 ? Math.max(L * 3, (clusterR * 1.15) / Math.sin(Math.min(Math.PI / 2, minAngle / 2))) * this.tune.centreDistance : 0;
		// Subject-level link attraction: linked subjects' centres sit side by side (never overlapping).
		const { weights, linkedTopics, linkSub } = this.subjectLinks(tops);
		const facingSum = tops.map(() => [0, 0, 0]);
		const centres = placeLinkedSubjects(dirs.map((d) => [d[0] * D, d[1] * D, d[2] * D] as [number, number, number]), weights, clusterR * 2.15);
		for (const [kx, ky] of linkSub) for (let q = 0; q < 3; q++) { facingSum[kx]![q]! += centres[ky]![q]! - centres[kx]![q]!; facingSum[ky]![q]! += centres[kx]![q]! - centres[ky]![q]!; }
		let reach = D;
		tops.forEach((top, k) => {
			const c = centres[k]!;
			reach = Math.max(reach, Math.hypot(c[0], c[1], c[2]));
			set(top, c);
			const kids = children[top]!;
			const tdirs = fibonacciSphere(kids.length).map((v, j) => norm([v[0] + dirs[k]![0] * 0.3, v[1] + dirs[k]![1] * 0.3, v[2] + dirs[k]![2] * 0.3 + (j === 0 && kids.length === 1 ? 0 : 0)]));
			// Facing: rotate the whole arrangement so the linked topics sit on the side toward the linked subjects.
			const linkedJ = kids.map((t, j) => (linkedTopics[k]!.has(t) ? j : -1)).filter((j) => j >= 0);
			if (linkedJ.length && Math.hypot(...(facingSum[k] as [number, number, number])) > 1e-6) {
				const mean = norm([0, 1, 2].map((q) => linkedJ.reduce((acc, j) => acc + tdirs[j]![q]!, 0)));
				const face = norm(facingSum[k]!);
				for (let j = 0; j < tdirs.length; j++) tdirs[j] = rotateOnto(tdirs[j]!, mean, face);
			}
			kids.forEach((t, j) => {
				const tp = [c[0] + tdirs[j]![0] * rT, c[1] + tdirs[j]![1] * rT, c[2] + tdirs[j]![2] * rT];
				set(t, tp);
				const below = children[t]!;
				// 02-T161: subtopics sit inside the topic's own neighbourhood, their ideas a little closer in.
				const subs = below.filter((i) => this.isSubtopic(i));
				const ideas = below.filter((i) => !this.isSubtopic(i));
				if (ideas.length) {
					const w = Math.min(0.9, (0.12 + 0.07 * ideas.length) * sp * (subs.length ? 0.5 : 1));
					coneDirections(tdirs[j]!, ideas.length === 1 ? 0 : w, ideas.length).forEach((d, m) => set(ideas[m]!, [tp[0]! + d[0] * rI, tp[1]! + d[1] * rI, tp[2]! + d[2] * rI]));
				}
				if (!subs.length) return;
				const rT2 = rT * 0.6, rI2 = rI * 0.85;
				const wS = Math.min(0.22 * sp, 0.12 + 0.02 * subs.length);
				coneDirections(tdirs[j]!, subs.length === 1 ? 0 : wS, subs.length).forEach((d, m) => {
					const sp2 = [tp[0]! + d[0] * rT2, tp[1]! + d[1] * rT2, tp[2]! + d[2] * rT2];
					set(subs[m]!, sp2);
					const sIdeas = children[subs[m]!]!;
					if (!sIdeas.length) return;
					const wSI = Math.min(0.16 * sp, wS * 0.7);
					coneDirections(d, sIdeas.length === 1 ? 0 : wSI, sIdeas.length).forEach((sd, q) => set(sIdeas[q]!, [sp2[0]! + sd[0] * rI2, sp2[1]! + sd[1] * rI2, sp2[2]! + sd[2] * rI2]));
				});
			});
		});
		// The extra shell is only present when a subtopic's idea actually reaches depth 4;
		// adding it unconditionally changed the framing of every 3-level graph.
		const hasFourthShell = this.depth.some((d) => d >= 4);
		this.radius = reach + clusterR + L + (hasFourthShell ? rT * 0.6 : 0);
	}

	/** True when this idea's tree parent is another idea (it is a twig). */
	private isTwigCandidate(i: number): boolean {
		const p = this.parent[i]!;
		return p >= 0 && this.kind[i] === NODE_IDEA && this.kind[p] === NODE_IDEA;
	}

	/** Junctions are invisible geometry: they sit at the centroid of the ideas they join. */
	private placeJunctions(): void {
		for (const [j, members] of this.junctions) {
			let x = 0, y = 0, z = 0;
			for (const m of members) { x += this.pos[m * 3]!; y += this.pos[m * 3 + 1]!; z += this.pos[m * 3 + 2]!; }
			const k = Math.max(members.length, 1);
			this.pos[j * 3] = x / k; this.pos[j * 3 + 1] = y / k; this.pos[j * 3 + 2] = z / k;
		}
	}

	/** Advance the simulation. Returns true while nodes are still moving. */
	tick(steps = 1): boolean {
		for (let s = 0; s < steps && !this.settled; s++) this.step();
		return !this.settled;
	}

	private step(): void {
		const n = this.count, pos = this.pos, vel = this.vel, alpha = this.alpha, L = LAYOUT_LINK_DISTANCE;
		const fx = new Float32Array(n * 3);
		const moves = (i: number) => this.kind[i] === NODE_IDEA || this.kind[i] === NODE_HUB;
		// Short-range repulsion: keeps neighbours from overlapping, never stretches a branch.
		const repulse = (i: number, j: number) => {
			if (!moves(i) || !moves(j)) return;
			if (this.parent[i] === j || this.parent[j] === i) return; // a twig sits close to its idea by design
			let dx = pos[i * 3]! - pos[j * 3]!, dy = pos[i * 3 + 1]! - pos[j * 3 + 1]!, dz = pos[i * 3 + 2]! - pos[j * 3 + 2]!;
			let d2 = dx * dx + dy * dy + dz * dz;
			const reach = this.explicit ? L * 0.8 * this.tune.spacing * this.tune.edgeLength : L * 0.8;
			if (d2 > reach ** 2) return;
			if (d2 < 1e-4) { dx = this.random() - 0.5; dy = this.random() - 0.5; dz = this.random() - 0.5; d2 = dx * dx + dy * dy + dz * dz + 1e-3; }
			const f = (L * L * 0.08 * (this.explicit ? this.tune.spacing : 1)) / (d2 + 30) * alpha;
			const inv = 1 / Math.sqrt(d2);
			fx[i * 3]! += dx * inv * f; fx[i * 3 + 1]! += dy * inv * f; fx[i * 3 + 2]! += dz * inv * f;
			fx[j * 3]! -= dx * inv * f; fx[j * 3 + 1]! -= dy * inv * f; fx[j * 3 + 2]! -= dz * inv * f;
		};
		if (n <= FULL_PAIRS_LIMIT) { for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) repulse(i, j); }
		else for (let i = 0; i < n; i++) for (let k = 0; k < SAMPLE_PER_NODE; k++) { const j = Math.floor(this.random() * n); if (j !== i) repulse(i, j); }
		// Interconnections: weak springs, so linked ideas drift toward each other (toward the shared border).
		for (const [a, b] of this.cross) {
			if (!moves(a) || !moves(b)) continue;
			const dx = pos[b * 3]! - pos[a * 3]!, dy = pos[b * 3 + 1]! - pos[a * 3 + 1]!, dz = pos[b * 3 + 2]! - pos[a * 3 + 2]!;
			const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6;
			if (d <= L) continue;
			const f = ((d - L) / d) * LINK_PULL * alpha;
			fx[a * 3]! += dx * f; fx[a * 3 + 1]! += dy * f; fx[a * 3 + 2]! += dz * f;
			fx[b * 3]! -= dx * f; fx[b * 3 + 1]! -= dy * f; fx[b * 3 + 2]! -= dz * f;
		}
		for (let i = 0; i < n; i++) {
			if (!moves(i)) continue;
			// The tree: pulled to the branch target.
			// Twigs are held firmly next to their idea (wherever it is); spokes to their branch target.
			if (this.isTwig[i]) {
				const p = this.parent[i]!;
				for (let k = 0; k < 3; k++) fx[i * 3 + k]! += (pos[p * 3 + k]! + this.twigOffset[i * 3 + k]! - pos[i * 3 + k]!) * TARGET_PULL * 3 * alpha;
			} else for (let k = 0; k < 3; k++) fx[i * 3 + k]! += (this.target[i * 3 + k]! - pos[i * 3 + k]!) * TARGET_PULL * (this.explicit ? this.tune.gravity : 1) * alpha;
			// The guardrail: back inside the topic's ball when links drag an idea out of it.
			const limit = this.ballLimit[i]!;
			if (Number.isNaN(limit)) continue;
			const bx = pos[i * 3]! - this.ballCentre[i * 3]!, by = pos[i * 3 + 1]! - this.ballCentre[i * 3 + 1]!, bz = pos[i * 3 + 2]! - this.ballCentre[i * 3 + 2]!;
			const d = Math.hypot(bx, by, bz);
			if (d <= limit) continue;
			const pull = (BALL_GUARD * (d - limit) / d) * alpha;
			fx[i * 3]! -= bx * pull; fx[i * 3 + 1]! -= by * pull; fx[i * 3 + 2]! -= bz * pull;
		}
		for (let i = 0; i < n; i++) {
			if (!moves(i)) continue;
			const decay = this.explicit ? Math.min(0.95, Math.max(0.05, 1 - this.tune.friction)) : VELOCITY_DECAY;
			for (let k = 0; k < 3; k++) { const c = i * 3 + k; vel[c] = (vel[c]! + fx[c]!) * decay; pos[c]! += vel[c]!; }
		}
		this.placeJunctions();
		this.alpha *= ALPHA_DECAY;
	}

	/** Run to rest synchronously (reduced motion, tests). Bounded. */
	settle(maxSteps = 700): void { for (let i = 0; i < maxSteps && !this.settled; i++) this.step(); }

	/** Centre and radius of the bounding sphere of the given node indices (all when omitted). */
	bounds(indices?: Iterable<number>): { cx: number; cy: number; cz: number; radius: number } {
		const list = indices ? [...indices] : this.ids.map((_, i) => i);
		if (!list.length) return { cx: 0, cy: 0, cz: 0, radius: LAYOUT_LINK_DISTANCE };
		let cx = 0, cy = 0, cz = 0;
		for (const i of list) { cx += this.pos[i * 3]!; cy += this.pos[i * 3 + 1]!; cz += this.pos[i * 3 + 2]!; }
		cx /= list.length; cy /= list.length; cz /= list.length;
		let r = 0;
		for (const i of list) r = Math.max(r, Math.hypot(this.pos[i * 3]! - cx, this.pos[i * 3 + 1]! - cy, this.pos[i * 3 + 2]! - cz));
		return { cx, cy, cz, radius: Math.max(r, LAYOUT_LINK_DISTANCE * 0.5) };
	}
}

// ─── Pure helpers used by the renderer (kept here so they are testable without WebGL) ───

/** The node nearest the pointer within each node's own pick radius, preferring the nearer-to-camera node on ties. */
export function pickNearest3D(
	screen: ReadonlyArray<{ x: number; y: number; r: number; depth: number; visible: boolean }>,
	px: number, py: number, pad = 6,
): number {
	let best = -1, bestScore = Infinity;
	for (let i = 0; i < screen.length; i++) {
		const s = screen[i]!; if (!s.visible) continue;
		const d = Math.hypot(s.x - px, s.y - py), reach = Math.max(10, s.r + pad);
		if (d > reach) continue;
		const score = d + s.depth * 0.001; // nearer-to-camera wins a tie
		if (score < bestScore) { bestScore = score; best = i; }
	}
	return best;
}

/** Camera distance that frames a sphere of this radius with a margin. */
export function fitDistance(radius: number, fovDegrees: number, aspect: number, margin = 1.18): number {
	const v = (fovDegrees * Math.PI) / 360;
	const h = Math.atan(Math.tan(v) * Math.max(aspect, 0.3));
	return (radius * margin) / Math.sin(Math.min(v, h));
}

// ── Pure framing maths for click-to-focus (tested in tests/graph-3d-frame.test.ts) ──────

/** How much of the viewport HEIGHT the framed cluster's diameter should occupy, by node kind. */
export const FRAME_FILL = { subject: 0.7, topic: 0.6, idea: 0.5 } as const;

/** One sphere to include in a cluster's bounding sphere (`radius` defaults to a point). */
export interface FramingNode { x: number; y: number; z: number; radius?: number }
export interface ClusterBounds { cx: number; cy: number; cz: number; radius: number }

/**
 * Bounding sphere of a set of node spheres: centre is their mean position, radius reaches the
 * furthest node's surface. Pure and independent of three.js / the DOM.
 */
export function clusterBounds(nodes: Iterable<FramingNode>): ClusterBounds {
	const list = [...nodes];
	if (!list.length) return { cx: 0, cy: 0, cz: 0, radius: 0 };
	let cx = 0, cy = 0, cz = 0;
	for (const n of list) { cx += n.x; cy += n.y; cz += n.z; }
	cx /= list.length; cy /= list.length; cz /= list.length;
	let radius = 0;
	for (const n of list) radius = Math.max(radius, Math.hypot(n.x - cx, n.y - cy, n.z - cz) + Math.max(0, n.radius ?? 0));
	return { cx, cy, cz, radius };
}

/** The Study fit margin (T113): ~8% breathing room, tightly framing the visible subjects.
 *  The non-Study margin lives here too; these numbers belong here only. */
export const STUDY_FIT_MARGIN = 1.08;
/** Home's graph keeps its existing margin (the renderer no longer holds a copy). */
export const DEFAULT_FIT_MARGIN = 0.92;
/** Radius floor for a fit: an empty / tiny library must never put the camera at the origin with zero distance. */
export const FIT_RADIUS_FLOOR = 40;

/** Study's screen-space fit margin (T121): ~10% breathing room around the projected subject points. */
export const STUDY_FIT_MARGIN_PROJECTED = 1.1;

/**
 * Frame points by what the camera actually sees, not by a 3D bounding sphere (T121). A ring spread
 * through depth wastes most of the screen when fitted as a sphere; this fits the ring's projection
 * on the camera's image plane instead. Pure: no three.js, no DOM.
 *
 * The basis is the camera's: `z = normalize(viewDir)` (target → camera), `x = normalize(cross(up, z))`
 * (right), `y = cross(z, x)` (up). The orbit target is the projected midpoint in x/y and the mean
 * depth in z; the distance is the farthest projected extent (with `margin`) in front of that target,
 * never closer than the empty/tiny-library floor (`fitDistance(FIT_RADIUS_FLOOR, ...)`).
 * Degenerate / parallel directions and non-finite input fall back to a finite target at the floor.
 */
export function projectedFit(
	nodes: Iterable<{ x: number; y: number; z: number }>,
	viewDir: readonly [number, number, number],
	up: readonly [number, number, number],
	fovDegrees: number,
	aspect: number,
	margin: number,
): { target: [number, number, number]; dist: number } {
	const fov = Number.isFinite(fovDegrees) && fovDegrees > 0 && fovDegrees < 179 ? fovDegrees : 50;
	const ar = Number.isFinite(aspect) ? aspect : 1.6;
	const m = Number.isFinite(margin) && margin > 0 && margin < 1e6 ? margin : STUDY_FIT_MARGIN_PROJECTED;
	let minDistance = fitDistance(FIT_RADIUS_FLOOR, fov, ar, m);
	if (!Number.isFinite(minDistance) || minDistance <= 0) minDistance = fitDistance(FIT_RADIUS_FLOOR, 50, 1.6, STUDY_FIT_MARGIN_PROJECTED);
	const floor = (): { target: [number, number, number]; dist: number } => ({ target: [0, 0, 0], dist: minDistance });
	const finiteVec = (v: readonly number[]): boolean => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
	const list = [...nodes];
	if (!list.length || !finiteVec(viewDir) || !finiteVec(up)) return floor();

	let [zx, zy, zz] = viewDir;
	const zl = Math.hypot(zx!, zy!, zz!);
	if (zl < 1e-9) { zx = 0; zy = 0; zz = 1; }
	else { zx /= zl; zy /= zl; zz /= zl; }
	let xx = up[1]! * zz! - up[2]! * zy!, xy = up[2]! * zx! - up[0]! * zz!, xz = up[0]! * zy! - up[1]! * zx!;
	let xl = Math.hypot(xx, xy, xz);
	if (xl < 1e-9) {
		// Degenerate / parallel viewDir or up: the documented fallback basis.
		zx = 0; zy = 0; zz = 1; xx = 1; xy = 0; xz = 0; xl = 1;
	}
	xx /= xl; xy /= xl; xz /= xl;
	let yx = zy! * xz - zz! * xy, yy = zz! * xx - zx! * xz, yz = zx! * xy - zy! * xx;
	const yl = Math.hypot(yx, yy, yz);
	if (yl < 1e-9) { yx = 0; yy = 1; yz = 0; }
	else { yx /= yl; yy /= yl; yz /= yl; }

	let minR = Infinity, maxR = -Infinity, minU = Infinity, maxU = -Infinity, sumW = 0;
	for (const n of list) {
		if (!Number.isFinite(n.x) || !Number.isFinite(n.y) || !Number.isFinite(n.z)) return floor();
		const r = n.x * xx + n.y * xy + n.z * xz;
		const u = n.x * yx + n.y * yy + n.z * yz;
		const w = n.x * zx! + n.y * zy! + n.z * zz!;
		minR = Math.min(minR, r); maxR = Math.max(maxR, r);
		minU = Math.min(minU, u); maxU = Math.max(maxU, u);
		sumW += w;
	}
	const rMid = (maxR + minR) / 2, uMid = (maxU + minU) / 2, meanW = sumW / list.length;
	const target: [number, number, number] = [
		rMid * xx + uMid * yx + meanW * zx!,
		rMid * xy + uMid * yy + meanW * zy!,
		rMid * xz + uMid * yz + meanW * zz!,
	];
	if (!Number.isFinite(target[0]) || !Number.isFinite(target[1]) || !Number.isFinite(target[2])) return floor();

	const vHalf = (fov * Math.PI) / 360, hHalf = Math.atan(Math.tan(vHalf) * Math.max(ar, 0.3));
	const tanV = Math.tan(vHalf), tanH = Math.tan(hHalf);
	let dist = minDistance;
	for (const n of list) {
		const dx = n.x - target[0], dy = n.y - target[1], dz = n.z - target[2];
		const r = dx * xx + dy * xy + dz * xz;
		const u = dx * yx + dy * yy + dz * yz;
		const w = dx * zx! + dy * zy! + dz * zz!;
		dist = Math.max(dist, w + (Math.abs(u) * m) / tanV, w + (Math.abs(r) * m) / tanH);
	}
	return { target, dist: Number.isFinite(dist) ? dist : minDistance };
}

/** The part of a saved 3D camera the stale check needs (structurally satisfied by `Camera3DState`). */
export interface FramingCamera { target: [number, number, number]; position?: [number, number, number] }

/** Bounding sphere of the visible subject hubs only — never ideas/topics, so a subject label
 *  can't fall off-screen. Empty input gives the origin with radius 0 (see `clusterBounds`). */
export function subjectBounds(nodes: Iterable<FramingNode>): ClusterBounds {
	return clusterBounds(nodes);
}

/** Orbit target for a fresh view: the centre of the visible subjects' bounding sphere
 *  (not the origin), so an off-centre library is still framed. */
export function firstViewTarget(b: ClusterBounds): [number, number, number] {
	return [b.cx, b.cy, b.cz];
}

/**
 * True when a saved camera must be discarded and the view re-fit: no camera (first visit),
 * a non-finite target, or a target farther than `tolerance` (default `b.radius + 40`) from
 * the current subject-cluster centre (the layout changed). A valid camera stays byte-for-byte.
 */
export function isStaleCamera(camera: FramingCamera | null | undefined, b: ClusterBounds, tolerance = b.radius + 40): boolean {
	if (!camera || !finiteTarget(camera.target)) return true;
	const [cx, cy, cz] = firstViewTarget(b);
	const [tx, ty, tz] = camera.target;
	return Math.hypot(tx - cx, ty - cy, tz - cz) > tolerance;
}

const finiteTarget = (v: unknown): v is [number, number, number] =>
	Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/**
 * Pure counterpart of the renderer's `fitTarget()` decision: the orbit target, enclosing radius
 * and camera distance for one fit. The frame tests call this same helper the renderer uses, so
 * they exercise the real margin, radius floor and first-view target rather than a copied formula.
 *
 *   - Study first view (including the refit when the layout settles): orbit the visible subject
 *     hubs' centre and frame just those hubs, so a label drawn up to 220px wide stays on screen
 *     with ~8% breathing room.
 *   - Every other fit (Home, later Study fits, the Fit button): orbit the centre of everything on
 *     screen and frame the whole graph, preserving the pre-T113 behaviour.
 *   - An empty / tiny frame still gets the radius floor: the camera never sits at the origin with
 *     zero distance.
 */
export function fitTargetFrame(o: {
	study: boolean;
	firstView: boolean;
	nodes: Iterable<FramingNode>;
	subjects: ClusterBounds;
	fovDegrees: number;
	aspect: number;
}): { target: [number, number, number]; radius: number; dist: number } {
	const useSubjects = o.study && o.firstView;
	const list = [...o.nodes];
	const b = useSubjects ? o.subjects : clusterBounds(list);
	const target: [number, number, number] = useSubjects ? firstViewTarget(b) : [b.cx, b.cy, b.cz];
	// Later fits measure the furthest node centre from the barycentre (node radii are drawn
	// separately); the subject fit already includes hub radii in its bounding sphere.
	const radius = useSubjects
		? Math.max(FIT_RADIUS_FLOOR, b.radius)
		: Math.max(FIT_RADIUS_FLOOR, ...list.map((n) => Math.hypot(n.x - target[0], n.y - target[1], n.z - target[2])));
	const margin = o.study ? STUDY_FIT_MARGIN : DEFAULT_FIT_MARGIN;
	return { target, radius, dist: fitDistance(radius, o.fovDegrees, o.aspect, margin) };
}

/**
 * Camera distance at which a sphere of `radius` fills `fill` of the viewport height (diameter /
 * height). Solved from the sphere's silhouette, not the small-angle approximation:
 * `d = R * hypot(1, 1 / (fill * tan(fovY / 2)))`.
 */
export function frameDistance(radius: number, fovY: number, fill: number): number {
	if (!(radius > 0) || !(fovY > 0) || !(fill > 0)) return 0;
	const k = fill * Math.tan((fovY * Math.PI) / 360);
	return radius * Math.hypot(1, 1 / k);
}

/** The node kinds used to pick a focus fill/floor. `"root"` shares the subject floor. */
export type FocusKind = "subject" | "topic" | "idea" | "root";

/**
 * Per-kind floor for the focus dolly distance, as a fraction of the whole-graph fit distance.
 * Keeps a tiny subject/topic from filling the screen; `"root"` uses the subject floor.
 */
export const FOCUS_MIN_FIT: Record<FocusKind, number> = {
	subject: 0.45,
	topic: 0.3,
	idea: 0.2,
	root: 0.45,
};

/** The renderer holds its vertical FOV constant at 50°, so the helper bakes it in. */
const FOV_Y = 50;

/**
 * Camera distance that frames a focus group but never dollies closer than a kind-specific
 * fraction of the whole-graph fit distance. Pure and independent of three.js / the DOM.
 *
 * `FOV_Y` is baked in (the renderer's vertical FOV is constant at 50°), keeping the required
 * `(kind, clusterRadius, fitDist)` call shape. Degenerate input never throws or returns Infinity:
 * a non-finite / non-positive `fitDist` gives 0; a non-finite / negative `clusterRadius` is treated
 * as 0 (so the floor applies); an unknown `kind` falls back to `"idea"`. The result is always
 * finite and non-negative. `controls.minDistance` is NOT applied here — the renderer clamps it.
 */
export function focusDistance(kind: FocusKind, clusterRadius: number, fitDist: number): number {
	if (!Number.isFinite(fitDist) || fitDist <= 0) return 0;
	const r = Number.isFinite(clusterRadius) && clusterRadius > 0 ? clusterRadius : 0;
	const k: FocusKind = kind === "subject" || kind === "topic" || kind === "idea" || kind === "root" ? kind : "idea";
	const fill = FRAME_FILL[k === "root" ? "subject" : k];
	const floor = fitDist * FOCUS_MIN_FIT[k];
	return Math.max(frameDistance(r, FOV_Y, fill), floor);
}

/** How many world units `pixels` span at `distance` under a vertical field of view of `fovY`. */
export function screenPixelsToWorld(pixels: number, distance: number, fovY: number, viewportHeight: number): number {
	if (!(viewportHeight > 0) || !(distance > 0) || !(fovY > 0)) return 0;
	return (pixels * 2 * distance * Math.tan((fovY * Math.PI) / 360)) / viewportHeight;
}

/**
 * Pure: the set of layout indices that light up when a node is hovered or selected.
 * In Study the whole path back to the centre is included (idea → topic → subject → centre);
 * elsewhere only the immediate parent, children and interconnections light up.
 */
export function focusSet(
	tree: Pick<KnowledgeTree, "parent" | "kind">,
	children: ReadonlyArray<readonly number[]>,
	adjacency: ReadonlyArray<Iterable<number>>,
	focus: number,
	study = false,
): Set<number> {
	const set = new Set<number>();
	if (focus < 0) return set;
	set.add(focus);
	const parent = tree.parent[focus] ?? -1;
	if (parent >= 0) set.add(parent);
	if (study) for (let p = parent; p >= 0; p = tree.parent[p] ?? -1) set.add(p);
	for (const c of children[focus] ?? []) set.add(c);
	for (const j of adjacency[focus] ?? []) {
		if (tree.kind[j] === NODE_JUNCTION) { set.add(j); for (const k of adjacency[j] ?? []) set.add(k); }
		else set.add(j);
	}
	return set;
}

/** Pure: the neighbourhood to frame when a node is clicked (Round 5, adaptive by kind).
 *  Subject hub → its whole cluster; topic → the topic and its ideas; idea → itself and its
 *  immediate neighbours. Outside Study, the node with its parent and children is framed. */
export function focusGroup(o: {
	layout: Pick<Layout3D, "ids" | "kind" | "parent">;
	children: ReadonlyArray<readonly number[]>;
	adjacency: ReadonlyArray<Iterable<number>>;
	topicIds: ReadonlySet<string>;
	focus: number;
	study: boolean;
}): number[] {
	const { ids, kind, parent } = o.layout;
	if (o.focus < 0) return [];
	const out = new Set<number>([o.focus]);
	const descendants = (i: number, deep: boolean) => {
		for (const c of o.children[i] ?? []) {
			if (kind[c] === NODE_JUNCTION) continue;
			out.add(c);
			if (deep) descendants(c, true);
		}
	};
	if (o.study) {
		if (kind[o.focus] === NODE_HUB) descendants(o.focus, true);
		// 02-T161: framing a topic includes its subtopics and their ideas (the whole branch).
		else if (o.topicIds.has(ids[o.focus]!)) descendants(o.focus, true);
		else for (const j of o.adjacency[o.focus] ?? []) if (kind[j] !== NODE_JUNCTION) out.add(j);
	} else {
		const p = parent[o.focus] ?? -1;
		if (p >= 0) out.add(p);
		descendants(o.focus, false);
	}
	return [...out];
}

export interface LabelCandidate { id: string; x: number; y: number; w: number; h: number; priority: number }
/** Greedy label placement: highest priority first, skipping any label that would overlap one already placed. */
export function placeLabels(candidates: LabelCandidate[], limit: number): LabelCandidate[] {
	const placed: LabelCandidate[] = [];
	for (const c of [...candidates].sort((a, b) => b.priority - a.priority)) {
		if (placed.length >= limit) break;
		const clash = placed.some((p) => Math.abs(p.x - c.x) < (p.w + c.w) / 2 + 3 && Math.abs(p.y - c.y) < (p.h + c.h) / 2 + 1);
		if (!clash) placed.push(c);
	}
	return placed;
}

/** T185: brightness factor for a topic by provenance (matches the 2D subject map). */
export function provenanceDim(coverage: "reference-only" | "mixed" | undefined, label = false): number {
	return coverage === "reference-only" ? (label ? 0.6 : 0.5) : coverage === "mixed" ? (label ? 1 : 0.85) : 1;
}
