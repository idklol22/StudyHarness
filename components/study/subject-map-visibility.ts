/**
 * Pure semantic-visibility decisions for the 2D subject map. Kept DOM/canvas/
 * React-free so the default/expanded/hover/zoom rules and the "+N more" cap can
 * be pinned by tests/subject-map-visibility.test.ts without a graph instance.
 *
 * Subjects and topics are the permanent hubs. Ideas are revealed one of four
 * ways (expansion, "show all", hover focus, or zooming into their topic's
 * neighbourhood) and are then capped per topic, with a single chip standing in
 * for the ideas that the cap held back. Deterministic: input order decides both
 * which ideas survive the cap and the order of the chips.
 */
import { IDEA_LABEL_ZOOM } from "./subject-map-graph.ts";

/** Ideas appear locally once the camera passes this zoom. Same as idea labels. */
export const IDEA_REVEAL_ZOOM = IDEA_LABEL_ZOOM;
/** How many revealed ideas a topic keeps before a "+N more" chip takes over. */
export const IDEA_CAP_PER_TOPIC = 6;

export interface VisibilityNode {
	id: string;
	kind: "subject" | "topic" | "idea";
	parentId?: string;
	x: number;
	y: number;
	r: number;
}

export interface VisibilityLink {
	id: string;
	from: string;
	to: string;
	kind: "hub" | "leaf" | "cross";
}

export interface VisibilityViewport {
	/** Graph coordinates, already expanded by the +100px screen margin. */
	x: [number, number];
	y: [number, number];
}

export interface VisibilityOpts {
	/** Topic ids the learner has expanded (single click). */
	expanded: ReadonlySet<string>;
	/** Topic ids whose cap has been lifted (a "+N more" click). */
	expandedAll: ReadonlySet<string>;
	/** Existing hover focus: the node and its neighbours. Reveals which topics' ideas count as local. */
	focusIds: ReadonlySet<string>;
	/** The single hovered idea, if any. Only this idea is exempt from the per-topic cap;
	 *  the rest of the neighbour set must not lift it (otherwise hovering a topic or an
	 *  idea would show every idea and defeat the declutter). */
	focusIdeaId?: string | null;
	/** When false, focus/hover never reveals an idea; only `expanded`, `expandedAll`
	 *  and zoom/viewport may. Defaults to true so Home/overview T58 hover-reveal is
	 *  unchanged. The subject page passes false so a click can never reveal nodes. */
	focusReveals?: boolean;
	zoom: number;
	viewport?: VisibilityViewport;
}

export interface MoreChip {
	topicId: string;
	label: string;
	count: number;
	x: number;
	y: number;
}

export interface VisibleGraph {
	nodeIds: Set<string>;
	linkIds: Set<string>;
	more: MoreChip[];
}

function inside(node: VisibilityNode, viewport: VisibilityViewport): boolean {
	return node.x >= viewport.x[0] && node.x <= viewport.x[1] && node.y >= viewport.y[0] && node.y <= viewport.y[1];
}

/**
 * Decide which nodes/links are visible and where "+N more" chips go. Pure: the
 * same nodes, links and options always produce the same sets and chip order.
 */
export function visibleGraph(
	nodes: readonly VisibilityNode[],
	links: readonly VisibilityLink[],
	opts: VisibilityOpts,
): VisibleGraph {
	const byId = new Map<string, VisibilityNode>();
	const nodeIds = new Set<string>();
	for (const n of nodes) {
		byId.set(n.id, n);
		if (n.kind !== "idea") {
			// Subjects and topics are the permanent hubs.
			nodeIds.add(n.id);
			continue;
		}
		// A parentless idea (a subject-level idea branch) has no topic to group
		// under: it only appears when focused or when zoomed into in place.
		if (!n.parentId) {
			if ((opts.focusReveals !== false && opts.focusIds.has(n.id)) || (opts.viewport && opts.zoom >= IDEA_REVEAL_ZOOM && inside(n, opts.viewport))) {
				nodeIds.add(n.id);
			}
			continue;
		}
	}

	// Group *revealed* ideas by their topic before applying the cap: ideas that
	// were never revealed must not contribute to a chip.
	const revealed = new Map<string, VisibilityNode[]>();
	for (const n of nodes) {
		if (n.kind !== "idea" || !n.parentId) continue;
		const topic = byId.get(n.parentId);
		if (!topic) continue;
		const focusReveals = opts.focusReveals !== false;
		const shown =
			opts.expanded.has(n.parentId) ||
			opts.expandedAll.has(n.parentId) ||
			(focusReveals && (opts.focusIds.has(n.id) || opts.focusIds.has(n.parentId))) ||
			(opts.zoom >= IDEA_REVEAL_ZOOM && !!opts.viewport && inside(topic, opts.viewport));
		if (!shown) continue;
		let group = revealed.get(n.parentId);
		if (!group) revealed.set(n.parentId, group = []);
		group.push(n);
	}

	const more: MoreChip[] = [];
	for (const [topicId, ideas] of revealed) {
		const topic = byId.get(topicId)!;
		const lifted = opts.expandedAll.has(topicId);
		let hidden = 0;
		ideas.forEach((idea, i) => {
			// First CAP ideas in layout order, plus the *single* hovered idea wherever
			// it sits; "show all" lifts the cap entirely. `focusIds` is the whole
			// neighbourhood and only decides which topics are revealed — it must not
			// exempt every sibling idea from the cap.
			// The hovered idea skips the cap. On the subject page focus never reveals,
			// so this exemption is disabled along with the focus-based `shown` tests.
			if (lifted) nodeIds.add(idea.id);
			else if (opts.focusReveals !== false && idea.id === opts.focusIdeaId) nodeIds.add(idea.id);
			else if (i < IDEA_CAP_PER_TOPIC) nodeIds.add(idea.id);
			else hidden++;
		});
		if (hidden > 0 && !lifted) {
			more.push({
				topicId,
				label: `+${hidden} more`,
				count: hidden,
				x: topic.x,
				y: topic.y + topic.r + 26,
			});
		}
	}

	const linkIds = new Set<string>();
	for (const l of links) {
		if (!nodeIds.has(l.from) || !nodeIds.has(l.to)) continue;
		if (l.kind === "leaf") {
			// The idea endpoint of a leaf link must itself be visible. Cross
			// links need no extra check: both hubs are always visible.
			const from = byId.get(l.from), to = byId.get(l.to);
			const idea = from?.kind === "idea" ? from : to?.kind === "idea" ? to : null;
			if (idea && !nodeIds.has(idea.id)) continue;
		}
		linkIds.add(l.id);
	}

	return { nodeIds, linkIds, more };
}
