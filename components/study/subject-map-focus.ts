/**
 * Pure click-focus decisions for the subject page's 2D map (T123). Kept
 * DOM/canvas/React-free so the branch dimming, camera glide targets and fade
 * ramp can be pinned by tests/subject-map-focus.test.ts without a graph.
 *
 * A first click on a node glides the camera onto it and paints a branch-focus
 * effect without changing which nodes/links exist: visibility stays owned by
 * subject-map-visibility.ts (with `focusReveals: false` on the subject page).
 * The clicked node's ancestors + descendants form the bright branch; every
 * other node dims. A second click of the same, still-focused node opens it —
 * that single "same node?" decision is shared with the 3D graph via
 * `focusAction` from src/core/graph-3d-focus.ts.
 */
import { FOCUS_MIN_FIT } from "../../components/graph-3d-layout.ts";
import { easeInOutCubic } from "../../src/core/graph-3d-motion.ts";
import { clamp, type MapCamera, type MapSize } from "./subject-map-zoom.ts";

export { focusAction } from "../../src/core/graph-3d-focus.ts";

export type FocusNodeKind = "subject" | "topic" | "idea";

export interface FocusNode {
	id: string;
	kind: FocusNodeKind;
	parentId?: string;
}

export interface FocusLink {
	id: string;
	from: string;
	to: string;
	kind: "hub" | "leaf" | "cross";
}

export interface FocusEffect {
	branch: Set<string>;
	dimmed: Set<string>;
	brightLinks: Set<string>;
	glowId: string | null;
}

const EMPTY_EFFECT: FocusEffect = {
	branch: new Set(),
	dimmed: new Set(),
	brightLinks: new Set(),
	glowId: null,
};

/**
 * The branch around `focusId`: the node, its `parentId` ancestors, and all
 * descendants (following `parentId`). Everything else is dimmed. A link is
 * bright only when it is a hub/leaf link with BOTH endpoints in the branch;
 * cross links never brighten. `null` clears every set.
 */
export function mapFocusEffect(
	nodes: readonly FocusNode[],
	links: readonly FocusLink[],
	focusId: string | null,
): FocusEffect {
	if (!focusId) return EMPTY_EFFECT;

	const byId = new Map<string, FocusNode>();
	for (const n of nodes) byId.set(n.id, n);
	if (!byId.has(focusId)) return EMPTY_EFFECT;

	// Ancestors: walk parentId up from the clicked node.
	const branch = new Set<string>();
	let at: string | undefined = focusId;
	const seenUp = new Set<string>();
	while (at !== undefined && !seenUp.has(at)) {
		seenUp.add(at);
		branch.add(at);
		at = byId.get(at)?.parentId;
	}

	// Descendants: walk parentId down from the clicked node.
	const children = new Map<string, string[]>();
	for (const n of nodes) {
		if (!n.parentId) continue;
		const list = children.get(n.parentId) ?? [];
		list.push(n.id);
		children.set(n.parentId, list);
	}
	const queue: string[] = [...(children.get(focusId) ?? [])];
	while (queue.length) {
		const id = queue.shift()!;
		if (branch.has(id)) continue;
		branch.add(id);
		queue.push(...(children.get(id) ?? []));
	}

	const dimmed = new Set<string>();
	for (const n of nodes) if (!branch.has(n.id)) dimmed.add(n.id);

	const brightLinks = new Set<string>();
	for (const l of links) {
		if (l.kind === "cross") continue;
		if (branch.has(l.from) && branch.has(l.to)) brightLinks.add(l.id);
	}

	return { branch, dimmed, brightLinks, glowId: focusId };
}

/** How long a focus fade (in or out) lasts. */
export const FOCUS_FADE_MS = 300;

/**
 * Eased opacity ramp for the focus effect: 0 → 1 over FOCUS_FADE_MS.
 * `entering=false` returns `1 - eased` so clearing fades out. Reduced-motion
 * callers pass `elapsedMs >= 300` to jump straight to the end.
 */
export function focusAlpha(elapsedMs: number, entering: boolean): number {
	const eased = easeInOutCubic(clamp(elapsedMs, 0, FOCUS_FADE_MS) / FOCUS_FADE_MS);
	return entering ? eased : 1 - eased;
}

/** A click zooms in to at least twice the fit zoom (same factor as the 3D map). */
export const MAP_FOCUS_ZOOM = 2;

/**
 * Camera that centres `node` and zooms in by MAP_FOCUS_ZOOM, never below the
 * current fit zoom and never closer than the kind's cap (`fitZoom / floor` —
 * the 3D map's per-kind distance floor inverted into a zoom ceiling). Invalid
 * input (non-finite node coords, zero size, non-positive/zero zoom) returns
 * `current` unchanged.
 */
export function focusCameraForNode(
	current: MapCamera,
	node: { x: number; y: number },
	size: MapSize,
	fitZoom: number,
	kind: FocusNodeKind,
): MapCamera {
	if (
		!Number.isFinite(current.zoom) || current.zoom <= 0 ||
		!Number.isFinite(current.centerX) || !Number.isFinite(current.centerY) ||
		!Number.isFinite(node.x) || !Number.isFinite(node.y) ||
		!Number.isFinite(size.w) || size.w <= 0 ||
		!Number.isFinite(size.h) || size.h <= 0 ||
		!Number.isFinite(fitZoom) || fitZoom <= 0
	) return current;

	const floor = FOCUS_MIN_FIT[kind];
	const cap = fitZoom / floor;
	const zoom = clamp(Math.max(current.zoom, fitZoom * MAP_FOCUS_ZOOM), fitZoom, cap);
	return { zoom, centerX: node.x, centerY: node.y };
}
