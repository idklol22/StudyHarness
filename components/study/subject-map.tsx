"use client";

/**
 * The 2D subject map (owner 2026-11-20): an Obsidian-style force graph on canvas. Subjects are hubs,
 * topics branch off them, ideas hang off their topic; subjects that share ideas are joined by a faint
 * dashed link. Wheel zooms toward the pointer (never the page), dragging the background pans,
 * nodes can be dragged and released back into the simulation, hover focuses a node's neighbourhood.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import type ForceGraph from "force-graph";
import type { ForceLink } from "d3-force";
import { tokenHex } from "@/components/graph-view";
import { ZOOM_MAX } from "@/components/pan-zoom";
import { useServerEvent } from "@/components/server-events";
import { useAppearance } from "@/components/settings/appearance";
import { findMapIdea, findMapTopic, graphLinkEdges, ideaAction, layoutStudyMap, subjectColor, type Library, type LinkRelation, type MapIdea, type MapLayout, type MapSubject, type MapTopic, type StudyLink, type StudyMap } from "@/src/core";
import { readLocalSnapshot, writeLocalSnapshot, STUDY_MAP_SNAPSHOT_KEY } from "@/lib/local-snapshot.ts";
import { IdeaCard, TopicCard } from "./idea-card";
import { libraryFromStudyMap, useStudyLinks } from "./use-study-links";
import {
	collideRadius,
	edgeOpacity,
	ideaLabelOpacity,
	nodeColor,
	nodeRadius,
	selectVisibleLabels,
	shortLabel,
	type LabelCandidate,
} from "./subject-map-graph";
import { fitView } from "./subject-map-fit";
import {
	focusAction,
	focusCameraForNode,
	mapFocusEffect,
	FOCUS_FADE_MS,
	type FocusEffect,
} from "./subject-map-focus.ts";
import { MOTION_MS, easeInOutCubic } from "../../src/core/graph-3d-motion.ts";
import { visibleGraph, type MoreChip, type VisibleGraph } from "./subject-map-visibility";
import {
	MAP_ZOOM_MIN,
	ZOOM_STEP,
	cameraForResize,
	wheelFactor,
	zoomAtPoint,
	zoomByPinch,
	type MapCamera,
	type MapPoint,
	type MapSize,
} from "./subject-map-zoom";

type D3Force = typeof import("d3-force");
type GraphInstance = ForceGraph<GraphNode, GraphLink>;

interface GraphNode {
	/** T185 provenance: dim a reference-only topic, soften a mixed one. */
	coverage?: "reference-only" | "mixed";
	id: string;
	kind: "subject" | "topic" | "idea";
	label: string;
	x?: number;
	y?: number;
	r: number;
	color: string;
	subjectId: string;
	href: string;
	parentId?: string;
}

interface GraphLink {
	id: string;
	source: string | GraphNode;
	target: string | GraphNode;
	kind: "hub" | "leaf" | "cross" | "link";
	weight: number;
	ideas: string[];
	/** Explicit study link: `same` draws solid, `related` dashed. */
	relation?: LinkRelation;
}

interface Focus {
	id: string | null;
	ids: Set<string>;
}

const NO_FOCUS: Focus = { id: null, ids: new Set() };
const EMPTY_FOCUS_EFFECT: FocusEffect = { branch: new Set(), dimmed: new Set(), brightLinks: new Set(), glowId: null };
const LEAF_R = nodeRadius("idea");

/** The canvas "+N more" chips also need to be exposed to assistive tech on the host. */
function hiddenLabel(count: number): string {
	return count > 0
		? `Your subjects, topics and ideas; ${count} ideas hidden; click to show all`
		: "Your subjects, topics and ideas";
}

function endpointId(end: string | GraphNode): string {
	return typeof end === "string" ? end : end.id;
}

function endpointNode(end: string | GraphNode): GraphNode | null {
	return typeof end === "string" ? null : end;
}

function buildGraphData(layout: MapLayout, map: StudyMap, studyLinks: StudyLink[] = []): { nodes: GraphNode[]; links: GraphLink[] } {
	const hues = new Map(map.subjects.map((s) => [s.id, subjectColor(map.subjects, s.id)]));
	const coverage = new Map(map.subjects.flatMap((s) => s.topics.flatMap((t) => (t.coverage ? [[t.id, t.coverage] as const] : []))));
	const nodes: GraphNode[] = layout.nodes.map((n) => ({
		...(coverage.has(n.id) ? { coverage: coverage.get(n.id) } : {}),
		id: n.id,
		kind: n.kind,
		label: n.label,
		x: n.x,
		y: n.y,
		r: nodeRadius(n.kind),
		color: nodeColor(hues.get(n.subjectId) ?? 205, n.kind),
		subjectId: n.subjectId,
		href: n.href,
		...(n.parentId ? { parentId: n.parentId } : {}),
	}));
	const present = new Set(nodes.map((n) => n.id));
	// Keep every link endpoint inside the node set; force-graph's d3-force throws "node not found" otherwise.
	const links: GraphLink[] = layout.edges
		.filter((e) => present.has(e.from) && present.has(e.to))
		.map((e) => ({
			id: `${e.from}>${e.to}`,
			source: e.from,
			target: e.to,
			kind: e.from === e.subjectId ? "hub" : "leaf",
			weight: 1,
			ideas: [],
		}));
	// Explicit links win over an auto idea-shared cross link on the same pair: one edge, drawn once.
	const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
	const explicit = graphLinkEdges(studyLinks, libraryFromStudyMap(map));
	const explicitPairs = new Set(explicit.map((e) => pair(e.from, e.to)));
	for (const l of layout.links) {
		if (!present.has(l.a) || !present.has(l.b) || explicitPairs.has(pair(l.a, l.b))) continue;
		links.push({ id: `${l.a}<>${l.b}`, source: l.a, target: l.b, kind: "cross", weight: l.weight, ideas: l.ideas });
	}
	for (const e of explicit) {
		if (!present.has(e.from) || !present.has(e.to)) continue;
		links.push({ id: `${e.from}->${e.to}`, source: e.from, target: e.to, kind: "link", weight: 1, ideas: [], relation: e.relation });
	}
	return { nodes, links };
}

function buildAdjacency(links: readonly GraphLink[]): Map<string, Set<string>> {
	const adjacency = new Map<string, Set<string>>();
	for (const l of links) {
		const a = endpointId(l.source), b = endpointId(l.target);
		if (!adjacency.has(a)) adjacency.set(a, new Set());
		if (!adjacency.has(b)) adjacency.set(b, new Set());
		adjacency.get(a)!.add(b);
		adjacency.get(b)!.add(a);
	}
	return adjacency;
}

function focusFor(id: string | null, adjacency: ReadonlyMap<string, Set<string>>): Focus {
	if (!id) return NO_FOCUS;
	const ids = new Set(adjacency.get(id) ?? []);
	ids.add(id);
	return { id, ids };
}

function applyForces(graph: GraphInstance, d3: D3Force, reduced: boolean): void {
	// Configure the existing link force rather than replacing it. force-graph feeds `graphData` to the
	// simulation on the next tick (its updates are debounced), and `d3Force`'s setter initialises a brand
	// new force against the simulation's *current* nodes — still the previous, often empty, set. A link
	// whose node has not landed yet then throws "node not found". The simulation re-initialises this force
	// with the fresh nodes and links on its next update, so leave the links to it.
	const link = graph.d3Force("link") as unknown as ForceLink<GraphNode, GraphLink> | undefined;
	if (link) {
		link
			.id((n) => n.id)
			.distance((l) => (l.kind === "hub" ? 60 : l.kind === "leaf" ? 40 : 140))
			.strength((l) => (l.kind === "cross" || l.kind === "link" ? 0.02 : 0.5));
	}
	// -120 for an idea, scaled up for the bigger hubs; gentle cooling so it settles instead of snapping.
	graph.d3Force("charge", d3.forceManyBody<GraphNode>().strength((n) => -120 * (n.r / LEAF_R)));
	graph.d3Force("center", d3.forceCenter(0, 0));
	graph.d3Force("collide", d3.forceCollide<GraphNode>().radius((n) => collideRadius(n)).strength(0.9));
	graph.d3AlphaDecay(reduced ? 0.08 : 0.012);
	graph.d3VelocityDecay(0.62);
	graph.cooldownTime(Infinity);
	graph.warmupTicks(reduced ? 80 : 24);
	graph.cooldownTicks(reduced ? 0 : 240);
}

/** `subjectId`: show only that subject (the subject page); otherwise every subject.
 *  `compact`: the subject page's top map — a smaller fit control, same graph.
 *  `onIdeaPick`/`hideIdeaCard`: let a host own the picked idea instead of the card. */
export function SubjectMap({ subjectId, compact = false, onIdeaPick, hideIdeaCard = false, library }: {
	subjectId?: string;
	compact?: boolean;
	onIdeaPick?: (picked: { idea: MapIdea; subject: MapSubject; topic?: MapTopic } | null) => void;
	hideIdeaCard?: boolean;
	/** 02-T161: lets the idea card resolve a promoted idea id to its new topic page. */
	library?: Library;
} = {}) {
	const router = useRouter();
	const routerRef = useRef(router);
	routerRef.current = router;
	const { resolvedMode } = useAppearance();
	// Owner rule: paint the last map on this device while the API revalidates.
	const [map, setMap] = useState<StudyMap | null>(() => readLocalSnapshot<StudyMap>(STUDY_MAP_SNAPSHOT_KEY));
	const { links } = useStudyLinks();
	const [failed, setFailed] = useState(false);
	const [hoverId, setHoverId] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [ready, setReady] = useState(false);
	// Topic expansion: single click reveals a topic's ideas, "+N more" lifts its cap.
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const [expandedAll, setExpandedAll] = useState<Set<string>>(() => new Set());

	const box = useRef<HTMLDivElement>(null);
	const host = useRef<HTMLDivElement>(null);
	const graph = useRef<GraphInstance | null>(null);
	const d3 = useRef<D3Force | null>(null);
	const size = useRef<MapSize>({ w: 0, h: 0 });
	const adjacency = useRef(new Map<string, Set<string>>());
	const focus = useRef<Focus>(NO_FOCUS);
	const labels = useRef(new Map<string, number>());
	const theme = useRef({ label: "#888888", bright: "#dddddd", edge: "#666666", bg: "#000000", ring: "#888888", font: "system-ui" });
	const selectedRef = useRef<string | null>(null);
	// T123 click focus (subject page only): `focusIdRef` is the single still-focused
	// node id (mirrors selectedRef), `focusCameraRef` remembers the camera the focus
	// episode started from so Escape/empty-click can glide home. The effect, its
	// fade ramp and the camera glide are refs because the canvas paint callbacks
	// are installed once on mount and must never close over stale state.
	const focusIdRef = useRef<string | null>(null);
	const focusCameraRef = useRef<MapCamera | null>(null);
	const focusEffectRef = useRef<FocusEffect | null>(null);
	const focusAlphaRef = useRef(0);
	const focusRaf = useRef<number | null>(null);
	const glideRaf = useRef<number | null>(null);
	// Handlers are registered once on mount; read the latest map/callback through
	// refs so an idea click never resolves against the mount-time (empty) map.
	const mapRef = useRef<StudyMap>({ subjects: [], links: [] });
	mapRef.current = map ?? mapRef.current;
	const onIdeaPickRef = useRef(onIdeaPick);
	onIdeaPickRef.current = onIdeaPick;
	// Single source of truth for the force-graph camera. `onZoom` mirrors d3's
	// pan/zoom back into it; every programmatic change goes through applyCamera.
	const cameraRef = useRef<MapCamera>({ zoom: 1, centerX: 0, centerY: 0 });
	const floorRef = useRef(MAP_ZOOM_MIN);
	const userAdjusted = useRef(false);
	// Programmatic camera writes also fire d3's onZoom; suppress those so only
	// a genuine user gesture marks the view as adjusted.
	const programmaticUntil = useRef(0);
	// `redraw()` repaints via a no-op `g.zoom(g.zoom())`, which dispatches the same
	// zoom event as a user pan. Guard it separately: a repaint is not a gesture.
	const repainting = useRef(false);
	const pinch = useRef<{ distance: number; mid: MapPoint } | null>(null);
	const resizeFrom = useRef<MapSize>({ w: 0, h: 0 });
	const reducedRef = useRef(false);
	const fitted = useRef(false);
	const lastFittedSize = useRef({ w: 0, h: 0 });
	const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fitKey = useRef("");
	// The scope key `map` was actually fetched for. A subject/compact switch re-renders
	// with the new props *before* its refetch replaces `map`/`graphData`; this keeps the
	// fit guard from being consumed against the previous subject's stale graph.
	const loadedKey = useRef("");
	const draggedAt = useRef(0);
	const lastBackgroundClick = useRef({ t: 0, x: 0, y: 0 });
	const wheelAnimation = useRef<number | null>(null);
	const fitRef = useRef<(animated?: boolean) => boolean>(() => false);
	// Semantic visibility (T58): the memo's latest result plus per-frame refresh.
	const expandedRef = useRef<ReadonlySet<string>>(new Set());
	const expandedAllRef = useRef<ReadonlySet<string>>(new Set());
	const visibleRef = useRef<VisibleGraph>({ nodeIds: new Set(), linkIds: new Set(), more: [] });
	const chipsRef = useRef<readonly MoreChip[]>([]);
	const hiddenCountRef = useRef(0);
	// The graph's frame callbacks are registered once on mount, while graphData is
	// still null. They must always call the newest computeVisible through this ref,
	// never the mount-time closure (whose fallback is the empty set).
	const computeVisibleRef = useRef<() => VisibleGraph>(() => ({ nodeIds: new Set(), linkIds: new Set(), more: [] }));
	// Pending single-click expansions, keyed by topic: clicking a different topic
	// must not cancel this one's timer; only a second click on the same topic does.
	const topicClicks = useRef(new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>());
	const clearTopicClicks = useCallback(() => {
		for (const pending of topicClicks.current.values()) clearTimeout(pending.timer);
		topicClicks.current.clear();
	}, []);
	// Zoom/pan are refs, not React state, so the host aria-label is written from
	// the frame callback. Deriving every render's label from this same ref keeps
	// React from overwriting it with a zoom-stale memo value.
	const syncAriaLabel = useCallback((count: number) => {
		if (hiddenCountRef.current === count) return;
		hiddenCountRef.current = count;
		host.current?.setAttribute("aria-label", hiddenLabel(count));
	}, []);

	const loadGeneration = useRef(0);
	const load = useCallback(async () => {
		const generation = ++loadGeneration.current;
		try {
			const res = await fetch("/api/study/map", { cache: "no-store" });
			if (!res.ok) throw new Error("bad");
			const full = ((await res.json()) as { map: StudyMap }).map;
			// A response from a previous scope/refresh must not publish data or the
			// loadedKey guard: a late answer would freeze the new scope's fit and
			// replace its graph with the old one's nodes.
			if (generation !== loadGeneration.current) return;
			// Record which scope this `map` belongs to before publishing it, so the fit
			// effect can tell fresh data from a stale intermediate render on a switch.
			loadedKey.current = `${subjectId ?? ""}\u0000${compact}`;
			const next = subjectId ? { subjects: full.subjects.filter((s) => s.id === subjectId), links: [] } : full;
			setMap(next);
			writeLocalSnapshot(STUDY_MAP_SNAPSHOT_KEY, full);
			setFailed(false);
		} catch { if (generation === loadGeneration.current) setFailed(true); }
	}, [subjectId, compact]);
	useEffect(() => { void load(); }, [load]);
	useServerEvent("sources-changed", () => { void load(); });
	useServerEvent("chats-changed", () => { void load(); });
	useServerEvent("activity-changed", () => { void load(); });

	// A subject/compact switch is a new scope: expansions are per-topic state and
	// never carry over to a different subject's graph.
	useEffect(() => {
		// A timer armed for the previous scope must not fire after the switch.
		clearTopicClicks();
		hiddenCountRef.current = 0;
		expandedRef.current = new Set();
		expandedAllRef.current = new Set();
		setExpanded(new Set());
		setExpandedAll(new Set());
	}, [subjectId, compact, clearTopicClicks]);

	const layout = useMemo(() => (map ? layoutStudyMap(map) : null), [map]);
	const graphData = useMemo(() => (map && layout ? buildGraphData(layout, map, links) : null), [map, layout, links]);

	/**
	 * Semantic visibility. The memo is keyed by `loadedKey` so a stale `graphData`
	 * observed mid subject-switch cannot be combined with the new scope's zoom /
	 * expansions (and vice versa). Before the graph exists everything is visible,
	 * so `fit()` and the floor see all hubs exactly as before.
	 *
	 * `zoom` / viewport are read from refs (not React state) so every zoom frame
	 * and hover repaint recomputes this without re-rendering the component; the
	 * result is mirrored into `visibleRef` for the force-graph accessors.
	 */
	const computeVisible = useCallback((): VisibleGraph => {
		const all = (): VisibleGraph => ({
			nodeIds: new Set((graphData?.nodes ?? []).map((n) => n.id)),
			linkIds: new Set((graphData?.links ?? []).map((l) => l.id)),
			more: [],
		});
		const key = `${subjectId ?? ""}\u0000${compact}`;
		const g = graph.current;
		if (!graphData || !g || g.graphData() !== graphData || loadedKey.current !== key) return all();
		const t0 = g.screen2GraphCoords(0, 0);
		const t1 = g.screen2GraphCoords(size.current.w, size.current.h);
		// The spec asks for +100 *screen* px of slack; convert to graph units at the
		// live zoom rather than adding a fixed 100 graph units (which scales with zoom).
		const margin = 100 / (cameraRef.current.zoom || 1);
		return visibleGraph(
			graphData.nodes.map((n) => ({
				id: n.id, kind: n.kind, ...(n.parentId ? { parentId: n.parentId } : {}),
				x: n.x ?? 0, y: n.y ?? 0, r: n.r,
			})),
			graphData.links.map((l) => ({ id: l.id, from: endpointId(l.source), to: endpointId(l.target), kind: l.kind === "link" ? "cross" : l.kind })),
			{
				expanded: expandedRef.current,
				expandedAll: expandedAllRef.current,
				focusIds: focus.current.ids,
				// The whole neighbourhood reveals a topic's ideas, but only the one
				// hovered idea (if any) may skip the cap.
				focusIdeaId: focus.current.id,
				// On the subject page a click focus must never change which nodes or
				// links exist; only expansion, zoom/viewport and the chip may reveal.
				focusReveals: !subjectId,
				zoom: cameraRef.current.zoom,
				viewport: {
					x: [Math.min(t0.x, t1.x) - margin, Math.max(t0.x, t1.x) + margin],
					y: [Math.min(t0.y, t1.y) - margin, Math.max(t0.y, t1.y) + margin],
				},
			},
		);
	}, [graphData, subjectId, compact]);

	// Keep the frame-registered callback pointed at the latest closure.
	computeVisibleRef.current = computeVisible;

	const visible = useMemo(() => computeVisible(), [computeVisible, hoverId, expanded, expandedAll]);
	visibleRef.current = visible;
	chipsRef.current = visible.more;

	const redraw = useCallback(() => {
		const g = graph.current;
		if (!g) return;
		// force-graph redraws on a (no-op) zoom setter; hover/selection live in refs.
		// That setter still fires onZoom, so mark the window as a repaint to keep it
		// from being mistaken for a user pan (which would disable resize re-fitting).
		repainting.current = true;
		try { g.zoom(g.zoom()); } finally { repainting.current = false; }
	}, []);

	const cancelWheelAnimation = useCallback(() => {
		if (wheelAnimation.current !== null) {
			cancelAnimationFrame(wheelAnimation.current);
			wheelAnimation.current = null;
		}
	}, []);

	/** The only programmatic camera write. Zoom first, then centre, so d3's
	 *  zoom-at-centre cannot undo the anchoring; mirror the result into the ref. */
	const applyCamera = useCallback((next: MapCamera, ms = 0) => {
		const g = graph.current;
		if (!g) return;
		programmaticUntil.current = performance.now() + ms + 100;
		g.zoom(next.zoom, ms);
		g.centerAt(next.centerX, next.centerY, ms);
		cameraRef.current = next;
	}, []);

	// ── Subject-page click focus (T123) ──────────────────────────────────────
	// On `/subjects/<id>` a click never changes visibility: it glides the camera
	// onto the node and paints a branch-focus effect. A second click of the same,
	// still-focused node opens. All of the pure decisions live in
	// subject-map-focus.ts; the refs above drive the two rAF animations.

	const cancelFocusAnimations = useCallback(() => {
		if (focusRaf.current !== null) { cancelAnimationFrame(focusRaf.current); focusRaf.current = null; }
		if (glideRaf.current !== null) { cancelAnimationFrame(glideRaf.current); glideRaf.current = null; }
	}, []);

	/** Any explicit camera command (fit, zoom step, refresh) takes ownership of
	 *  the camera: a glide or wheel animation still running would overwrite it. */
	const cancelCameraAnimations = useCallback(() => {
		cancelWheelAnimation();
		cancelFocusAnimations();
	}, [cancelFocusAnimations, cancelWheelAnimation]);

	/** Fade the focus paint in (entering) or out (clearing) over 300 ms. An
	 *  interrupted fade continues from its CURRENT alpha instead of jumping to
	 *  the start of a new ramp (a double click used to flash full dim). */
	const fadeFocus = useCallback((entering: boolean) => {
		if (focusRaf.current !== null) { cancelAnimationFrame(focusRaf.current); focusRaf.current = null; }
		const paint = (alpha: number) => { focusAlphaRef.current = alpha; redraw(); };
		const to = entering ? 1 : 0;
		if (reducedRef.current) { paint(to); return; }
		const from = focusAlphaRef.current;
		if (from === to) return;
		const duration = Math.max(1, FOCUS_FADE_MS * Math.abs(to - from));
		const start = performance.now();
		const step = (now: number) => {
			const p = Math.min(1, (now - start) / duration);
			paint(from + (to - from) * easeInOutCubic(p));
			if (p < 1) focusRaf.current = requestAnimationFrame(step);
			else focusRaf.current = null;
		};
		focusRaf.current = requestAnimationFrame(step);
	}, [redraw]);

	/** Glide the camera from its LIVE position to `to` (an interruption starts
	 *  where the camera actually is). Reduced motion jumps straight to `to`. */
	const glideCamera = useCallback((to: MapCamera) => {
		cancelWheelAnimation();
		if (glideRaf.current !== null) { cancelAnimationFrame(glideRaf.current); glideRaf.current = null; }
		if (reducedRef.current) { applyCamera(to); return; }
		const from = { ...cameraRef.current };
		const start = performance.now();
		const step = (now: number) => {
			const p = easeInOutCubic(Math.min(1, (now - start) / MOTION_MS));
			// Interruption-safe: read the live camera each frame so a new glide
			// continues from where the camera actually is, never a stale start.
			const live = cameraRef.current;
			applyCamera({
				zoom: from.zoom + (to.zoom - from.zoom) * p,
				centerX: live.centerX + (from.centerX + (to.centerX - from.centerX) * p - live.centerX) * 1,
				centerY: live.centerY + (from.centerY + (to.centerY - from.centerY) * p - live.centerY) * 1,
			});
			if (p < 1) glideRaf.current = requestAnimationFrame(step);
			else glideRaf.current = null;
		};
		glideRaf.current = requestAnimationFrame(step);
	}, [applyCamera, cancelWheelAnimation]);

	/** Clear focus: fade the paint out and glide back to the pre-click camera. */
	const clearFocus = useCallback(() => {
		if (!focusIdRef.current) return;
		focusIdRef.current = null;
		focusEffectRef.current = EMPTY_FOCUS_EFFECT;
		fadeFocus(false);
		const back = focusCameraRef.current;
		focusCameraRef.current = null;
		if (back) glideCamera(back);
		redraw();
	}, [fadeFocus, glideCamera, redraw]);

	// Hidden ideas must not blow up the fit: frame only the semantic hubs/visible ideas.
	const computeFloor = useCallback((): number => {
		const g = graph.current;
		if (!g) return MAP_ZOOM_MIN;
		const { w, h } = size.current;
		const visibleIds = visibleRef.current.nodeIds;
		return fitView(g.getGraphBbox((n) => visibleIds.has(n.id)), w, h, compact ? 18 : 28)?.zoom ?? MAP_ZOOM_MIN;
	}, [compact]);

	/** Data refresh / resize: recompute the floor and clamp the camera to it,
	 *  but never re-fit or otherwise reset the learner's own pan/zoom. */
	const refreshFloor = useCallback(() => {
		const g = graph.current;
		if (!g) return;
		cancelCameraAnimations();
		pinch.current = null;
		const floor = computeFloor();
		floorRef.current = floor;
		g.minZoom(floor).maxZoom(ZOOM_MAX);
		applyCamera(cameraForResize(cameraRef.current, size.current, size.current, floor));
	}, [applyCamera, cancelCameraAnimations, computeFloor]);

	/** Button/key zoom about the viewport centre. */
	const zoomStep = useCallback((dir: 1 | -1) => {
		cancelCameraAnimations();
		pinch.current = null;
		const s = size.current;
		const center: MapPoint = { x: s.w / 2, y: s.h / 2 };
		applyCamera(zoomAtPoint(cameraRef.current, dir > 0 ? ZOOM_STEP : 1 / ZOOM_STEP, center, s, floorRef.current));
		userAdjusted.current = true;
	}, [applyCamera, cancelCameraAnimations]);

	const fit = useCallback((animated = true): boolean => {
		const g = graph.current;
		if (!g) return false;
		const { w, h } = size.current;
		// getGraphBbox() is the POST-warmup box: layoutStudyMap normalises nodes into
		// the positive quadrant, but applyForces re-centres them on (0,0). Frame only
		// the visible hubs so hidden ideas never blow up the fit.
		const view = fitView(g.getGraphBbox((n) => visibleRef.current.nodeIds.has(n.id)), w, h, compact ? 18 : 28);
		if (!view) return false; // bbox/size not ready — the caller keeps its one-shot guard
		cancelCameraAnimations();
		pinch.current = null;
		floorRef.current = view.zoom;
		g.minZoom(view.zoom).maxZoom(ZOOM_MAX);
		const ms = animated && !reducedRef.current ? 320 : 0;
		programmaticUntil.current = performance.now() + ms + 100;
		g.centerAt(view.centerX, view.centerY, ms);
		g.zoom(view.zoom, ms);
		cameraRef.current = { zoom: view.zoom, centerX: view.centerX, centerY: view.centerY };
		userAdjusted.current = false;
		// Consume the guards only AFTER a fit that actually happened (graph-canvas.ts:668).
		fitted.current = true;
		lastFittedSize.current = { w, h };
		return true;
	}, [compact, cancelCameraAnimations]);
	fitRef.current = fit;

	// Expanding/collapsing a topic changes the hub-only bbox, hence the fit floor.
	// Recompute and clamp to it, but never re-fit: an already-adjusted camera keeps
	// its centre and only its zoom is raised if the new floor demands it.
	const firstExpansion = useRef(true);
	useEffect(() => {
		if (firstExpansion.current) { firstExpansion.current = false; return; }
		refreshFloor();
	}, [expanded, expandedAll, refreshFloor]);

	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const measure = (fromObserver = false) => {
			const prev = size.current;
			const w = el.clientWidth, h = el.clientHeight;
			if (w !== prev.w || h !== prev.h) resizeFrom.current = prev;
			size.current = { w, h };
			graph.current?.width(Math.max(1, w)).height(Math.max(1, h));
			// The observer's first callback just reports the size measured above — size-only,
			// not a genuine resize. Debounce 80ms after the last real size change.
			if (!fromObserver || (w === prev.w && h === prev.h)) return;
			if (w <= 0 || h <= 0) return;
			if (w === lastFittedSize.current.w && h === lastFittedSize.current.h) return;
			if (resizeTimer.current !== null) clearTimeout(resizeTimer.current);
			resizeTimer.current = setTimeout(() => {
				resizeTimer.current = null;
				const now = size.current;
				if (now.w <= 0 || now.h <= 0) return;
				if (now.w === lastFittedSize.current.w && now.h === lastFittedSize.current.h) return;
				if (userAdjusted.current) {
					const g = graph.current;
					if (!g) return;
					cancelWheelAnimation();
					pinch.current = null;
					const floor = computeFloor();
					floorRef.current = floor;
					g.minZoom(floor).maxZoom(ZOOM_MAX);
					applyCamera(cameraForResize(cameraRef.current, resizeFrom.current, now, floor));
					lastFittedSize.current = now;
				} else fitRef.current(false); // instant — the graph is already settling
			}, 80);
		};
		measure();
		const ro = new ResizeObserver(() => measure(true));
		ro.observe(el);
		return () => {
			ro.disconnect();
			if (resizeTimer.current !== null) {
				clearTimeout(resizeTimer.current);
				resizeTimer.current = null;
			}
		};
	}, [applyCamera, cancelWheelAnimation, computeFloor]);

	useEffect(() => {
		const media = window.matchMedia("(prefers-reduced-motion: reduce)");
		const update = () => {
			reducedRef.current = media.matches;
			if (graph.current && d3.current) applyForces(graph.current, d3.current, media.matches);
		};
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);

	useEffect(() => {
		theme.current = {
			label: tokenHex("--muted-foreground"),
			bright: tokenHex("--foreground"),
			edge: tokenHex("--border"),
			bg: tokenHex("--background"),
			ring: tokenHex("--ring"),
			font: getComputedStyle(document.body).fontFamily || "system-ui",
		};
		redraw();
	}, [resolvedMode, redraw]);

	// The graph is created only in the browser, on demand: force-graph touches canvas/document on import.
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		let cancelled = false;
		let instance: GraphInstance | null = null;
		void (async () => {
			const [{ default: ForceGraph }, force] = await Promise.all([import("force-graph"), import("d3-force")]);
			if (cancelled) return;
			d3.current = force;
			const g = new ForceGraph<GraphNode, GraphLink>(el);
			instance = g;
			graph.current = g;
			g
				.width(Math.max(1, size.current.w))
				.height(Math.max(1, size.current.h))
				.backgroundColor("rgba(0,0,0,0)")
				.nodeId("id")
				.nodeVal((n) => (nodeRadius(n.kind) ** 2) / 16)
				// Semantic visibility drives both painting and pointer hits: hidden
				// ideas cannot be hovered/clicked (force-graph paints the shadow canvas
				// through the same filter), and hidden leaf links are not drawn.
				.nodeVisibility((n) => visibleRef.current.nodeIds.has(n.id))
				.linkVisibility((l) => visibleRef.current.linkIds.has(l.id))
				.nodeCanvasObjectMode(() => "replace")
				.nodeCanvasObject((n, ctx, scale) => {
					const x = n.x ?? 0, y = n.y ?? 0;
					const focused = focus.current;
					const effect = focusEffectRef.current ?? EMPTY_FOCUS_EFFECT;
					const alpha = focusAlphaRef.current;
					// Subject-page click focus ramps the dim in/out; hover focus on the
					// other maps keeps its original binary neighbourhood fade.
					const nodeOpacity = effect.glowId
						? (effect.dimmed.has(n.id) ? 1 - 0.75 * alpha : 1)
						: (focused.id && !focused.ids.has(n.id) ? 0.15 : 1);
					const chosen = selectedRef.current === n.id;
					const bright = effect.glowId
						? effect.branch.has(n.id)
						: !!(focused.id && focused.ids.has(n.id));
					ctx.save();
					ctx.globalAlpha = nodeOpacity * (n.coverage === "reference-only" ? 0.5 : n.coverage === "mixed" ? 0.85 : 1);
					if (n.kind === "subject") {
						ctx.globalAlpha = nodeOpacity * 0.14;
						ctx.fillStyle = n.color;
						ctx.beginPath();
						ctx.arc(x, y, n.r + 7 / scale, 0, 2 * Math.PI);
						ctx.fill();
						ctx.globalAlpha = nodeOpacity;
					}
					ctx.fillStyle = n.color;
					ctx.beginPath();
					ctx.arc(x, y, chosen ? n.r + 3 / scale : n.r, 0, 2 * Math.PI);
					ctx.fill();
					// The clicked node wears a soft --ring glow while the branch effect
					// is painted. Screen-space radius/width keep it constant as we zoom.
					if (effect.glowId === n.id && alpha > 0) {
						ctx.save();
						ctx.globalAlpha = 0.35 * alpha;
						ctx.strokeStyle = theme.current.ring;
						ctx.lineWidth = 2 / scale;
						ctx.beginPath();
						ctx.arc(x, y, n.r + 4 / scale, 0, 2 * Math.PI);
						ctx.stroke();
						ctx.restore();
					}
					if (n.kind !== "idea" || chosen) {
						ctx.strokeStyle = bright ? theme.current.bright : n.color;
						ctx.lineWidth = (chosen ? 2 : 1.5) / scale;
						ctx.stroke();
					}
					// An expanded topic wears a two-pixel --ring ring so the toggle
					// reads in both light and dark themes. Screen-space width keeps
					// it constant as the graph zooms.
					if (n.kind === "topic" && (expandedRef.current.has(n.id) || expandedAllRef.current.has(n.id))) {
						ctx.globalAlpha = nodeOpacity;
						ctx.strokeStyle = theme.current.ring;
						ctx.lineWidth = 2 / scale;
						ctx.beginPath();
						ctx.arc(x, y, n.r + 3 / scale, 0, 2 * Math.PI);
						ctx.stroke();
					}
					const labelOpacity = labels.current.get(n.id);
					if (labelOpacity) {
						const fontPx = n.kind === "subject" ? 15 : n.kind === "topic" ? 11 : 10;
						ctx.font = `${n.kind === "subject" ? 600 : 400} ${fontPx / scale}px ${theme.current.font}`;
						ctx.textAlign = "center";
						ctx.textBaseline = "top";
						ctx.lineWidth = 3 / scale;
						ctx.strokeStyle = theme.current.bg;
						ctx.globalAlpha = nodeOpacity * labelOpacity * (n.coverage === "reference-only" ? 0.6 : 1);
						ctx.strokeText(shortLabel(n.label), x, y + (n.r + 5) / scale);
						ctx.fillStyle = bright ? theme.current.bright : theme.current.label;
						ctx.fillText(shortLabel(n.label), x, y + (n.r + 5) / scale);
					}
					ctx.restore();
				})
				.nodePointerAreaPaint((n, paint, ctx) => {
					ctx.fillStyle = paint;
					ctx.beginPath();
					ctx.arc(n.x ?? 0, n.y ?? 0, n.r + 2, 0, 2 * Math.PI);
					ctx.fill();
				})
				.linkCanvasObjectMode(() => "replace")
				.linkCanvasObject((l, ctx, scale) => {
					const a = endpointNode(l.source), b = endpointNode(l.target);
					if (!a || !b) return;
					const focused = focus.current;
					const effect = focusEffectRef.current ?? EMPTY_FOCUS_EFFECT;
					const alpha = focusAlphaRef.current;
					const lit = focused.id !== null && (a.id === focused.id || b.id === focused.id);
					const explicit = l.kind === "link";
					const hoveredExplicit = explicit && lit;
					// Subject-page click focus: only branch hub/leaf links brighten; cross
					// links never do. Everything else fades with the same ramp as nodes.
					const bright = effect.glowId !== null && effect.brightLinks.has(l.id);
					const opacity = effect.glowId
						? (bright ? 1 : 0.25 * alpha)
						: hoveredExplicit ? 0.9
						: (focused.id ? (lit ? 1 : 0.15) : l.kind === "link" ? (l.relation === "same" ? 0.35 : 0.22) : edgeOpacity(l.kind, scale));
					const tone = effect.glowId
						? (bright ? theme.current.bright : theme.current.edge)
						: (lit ? theme.current.bright : l.kind === "cross" || explicit ? theme.current.edge : theme.current.label);
					ctx.save();
					ctx.globalAlpha = opacity;
					ctx.strokeStyle = tone;
					ctx.lineWidth = explicit
						? (hoveredExplicit ? 2.5 / scale : l.relation === "same" ? 1.5 / scale : 1 / scale)
						: (bright || lit ? 2 : 1) / scale;
					if (l.kind === "cross" || (explicit && l.relation === "related")) ctx.setLineDash([6 / scale, 5 / scale]);
					ctx.beginPath();
					ctx.moveTo(a.x ?? 0, a.y ?? 0);
					ctx.lineTo(b.x ?? 0, b.y ?? 0);
					ctx.stroke();
					if (l.kind === "cross" && lit) {
						// Fade with the same ramp as idea labels instead of a hard on/off
						// at the reveal threshold. Below the ramp's start it is invisible.
						const labelAlpha = ideaLabelOpacity(scale);
						if (labelAlpha > 0) {
							ctx.globalAlpha = opacity * labelAlpha;
							ctx.setLineDash([]);
							ctx.font = `${11 / scale}px ${theme.current.font}`;
							ctx.textAlign = "center";
							ctx.textBaseline = "bottom";
							ctx.lineWidth = 3 / scale;
							ctx.strokeStyle = theme.current.bg;
							const x = ((a.x ?? 0) + (b.x ?? 0)) / 2, y = ((a.y ?? 0) + (b.y ?? 0)) / 2;
							const text = `${l.weight} shared`;
							ctx.strokeText(text, x, y - 4 / scale);
							ctx.fillStyle = theme.current.bright;
							ctx.fillText(text, x, y - 4 / scale);
						}
					}
					ctx.restore();
				})
				// Recompute visibility from the LIVE camera each frame: zoom / pan move the
				// viewport, so which topics' ideas are local changes without a React render.
				// This callback is installed once on mount (before graphData exists), so it
				// must go through the ref — the mount-time `computeVisible` would otherwise
				// reset everything to the empty fallback on every frame.
				.onRenderFramePre((_ctx, scale) => {
					const vis = computeVisibleRef.current();
					visibleRef.current = vis;
					chipsRef.current = vis.more;
					syncAriaLabel(vis.more.reduce((sum, chip) => sum + chip.count, 0));
					const candidates: LabelCandidate[] = g.graphData().nodes
						.filter((n) => vis.nodeIds.has(n.id))
						.map((n) => ({
							id: n.id,
							kind: n.kind,
							label: n.label,
							x: n.x ?? 0,
							y: n.y ?? 0,
							r: n.r,
							...(n.parentId ? { parentId: n.parentId } : {}),
						}));
					labels.current = new Map(
						selectVisibleLabels(candidates, scale, focus.current.ids).map((l) => [l.id, l.opacity]),
					);
				})
				.onRenderFramePost((ctx, scale) => {
					// "+N more" chips are canvas text at the topic's graph position — no DOM overlay.
					ctx.save();
					ctx.font = `${10 / scale}px ${theme.current.font}`;
					ctx.textAlign = "center";
					ctx.textBaseline = "middle";
					ctx.lineWidth = 3 / scale;
					ctx.strokeStyle = theme.current.bg;
					ctx.fillStyle = theme.current.label;
					for (const chip of chipsRef.current) {
						ctx.strokeText(chip.label, chip.x, chip.y);
						ctx.fillText(chip.label, chip.x, chip.y);
					}
					ctx.restore();
				})
				.enableZoomInteraction(false) // wheel is handled below, with preventDefault on a non-passive listener
				.enablePanInteraction(true)
				.enableNodeDrag(true)
				.onZoom(() => {
					const g = graph.current;
					if (!g) return;
					const center = g.centerAt();
					cameraRef.current = { zoom: g.zoom(), centerX: center.x, centerY: center.y };
					// Semantic zoom (idea reveal / cross-link fade) depends on the camera.
					// Programmatic writes and their no-op repaint already schedule a frame;
					// only a genuine user gesture needs an extra repaint here. The no-op
					// zoom inside redraw() re-enters with `repainting` set: skip it too.
					if (!repainting.current && performance.now() > programmaticUntil.current) redraw();
					// d3 pan reaches us here too; only a user gesture marks the view adjusted.
					// Not a repaint (no-op zoom setter), nor a programmatic camera write.
					if (!repainting.current && performance.now() > programmaticUntil.current) userAdjusted.current = true;
				})
				.onNodeHover((n) => {
					focus.current = focusFor(n?.id ?? null, adjacency.current);
					setHoverId(n?.id ?? null);
					redraw();
				})
				.onNodeClick((n) => {
					if (Date.now() - draggedAt.current < 200) return;
					if (subjectId) {
						// Subject page: a click never changes visibility. It focuses the
						// branch, glides the camera onto the node and paints a soft dim;
						// a second click of the still-focused node opens it.
						const action = focusAction(focusIdRef.current, n.id, false);
						if (action === "open") {
							clearFocus(); // fades/clears the paint and glides home
							focusIdRef.current = null;
							if (n.kind === "idea") {
								selectedRef.current = n.id;
								setSelected(n.id);
								const picked = findMapIdea(mapRef.current, n.id) ?? null;
								onIdeaPickRef.current?.(picked);
								if (picked) {
									const a = ideaAction(picked);
									if (a.materialId) {
										routerRef.current.push(`/subjects/${subjectId}/read/${a.materialId}?page=${a.firstPage ?? 1}`);
									}
								}
							} else {
								routerRef.current.push(n.href);
							}
							redraw();
							return;
						}
						focusIdRef.current = n.id;
						if (!focusCameraRef.current) focusCameraRef.current = { ...cameraRef.current };
						focusEffectRef.current = mapFocusEffect(
							(graphData?.nodes ?? []).map((x) => ({ id: x.id, kind: x.kind, ...(x.parentId ? { parentId: x.parentId } : {}) })),
							(graphData?.links ?? []).map((x) => ({ id: x.id, from: endpointId(x.source), to: endpointId(x.target), kind: x.kind === "link" ? "cross" : x.kind })),
							n.id,
						);
						const target = focusCameraForNode(
							cameraRef.current,
							{ x: n.x ?? 0, y: n.y ?? 0 },
							size.current,
							floorRef.current,
							n.kind,
						);
						fadeFocus(true);
						glideCamera(target);
						// The card is a selection, not a visibility change.
						selectedRef.current = n.id;
						setSelected(n.id);
						if (n.kind === "idea") onIdeaPickRef.current?.(findMapIdea(mapRef.current, n.id) ?? null);
						redraw();
						return;
					}
					// Home/overview maps keep the original expansion/navigation path.
					// Ideas select a card; subject hubs navigate. A topic keeps both
					// lanes' intent: select main's topic card and arm lane X's delayed
					// expand (a second click within 300 ms cancels it and navigates).
					if (n.kind === "idea") {
						selectedRef.current = n.id;
						setSelected(n.id);
						const map = mapRef.current;
						const onIdeaPick = onIdeaPickRef.current;
						onIdeaPick?.(findMapIdea(map, n.id) ?? null);
						redraw();
						return;
					}
					if (n.kind === "subject") {
						routerRef.current.push(n.href);
						return;
					}
					// Topic: select the card, then schedule the expand / navigate timer.
					// Timers are keyed by topic so a different topic's click never
					// cancels this one.
					selectedRef.current = n.id;
					setSelected(n.id);
					redraw();
					const now = Date.now();
					const pending = topicClicks.current.get(n.id);
					if (pending && now - pending.at <= 300) {
						clearTimeout(pending.timer);
						topicClicks.current.delete(n.id);
						routerRef.current.push(n.href);
						return;
					}
					if (pending) clearTimeout(pending.timer);
					const timer = setTimeout(() => {
						topicClicks.current.delete(n.id);
						// Toggle from the current set, not from a snapshot taken at
						// click time, so two topics pending at once both take effect.
						const next = new Set(expandedRef.current);
						if (next.has(n.id)) next.delete(n.id);
						else next.add(n.id);
						expandedRef.current = next;
						setExpanded(next);
						redraw();
					}, 300);
					topicClicks.current.set(n.id, { at: now, timer });
				})
				.onNodeDragEnd(() => {
					draggedAt.current = Date.now();
					graph.current?.d3ReheatSimulation();
				})
				.onBackgroundClick((e) => {
					const onIdeaPick = onIdeaPickRef.current;
					// A "+N more" chip is canvas text, so its hit area lives here. The
					// chip rect is 64×16 screen px centred on its graph position.
					const g = graph.current;
					if (g) {
						const rect = box.current?.getBoundingClientRect();
						const px = e.clientX - (rect?.left ?? 0), py = e.clientY - (rect?.top ?? 0);
						for (const chip of chipsRef.current) {
							const s = g.graph2ScreenCoords(chip.x, chip.y);
							if (Math.abs(px - s.x) <= 32 && Math.abs(py - s.y) <= 8) {
								const next = new Set(expandedAllRef.current);
								next.add(chip.topicId);
								expandedAllRef.current = next;
								setExpandedAll(next);
								redraw();
								return;
							}
						}
					}
					// Empty-space click clears a subject-page click focus without fitting
					// on the first click; the double-click → fit behaviour below stays.
					if (subjectId && focusIdRef.current) clearFocus();
					const now = Date.now();
					const prev = lastBackgroundClick.current;
					if (now - prev.t < 350 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 24) {
						fitRef.current();
						lastBackgroundClick.current = { t: 0, x: 0, y: 0 };
					} else lastBackgroundClick.current = { t: now, x: e.clientX, y: e.clientY };
					selectedRef.current = null;
					setSelected(null);
					onIdeaPick?.(null);
				});
			applyForces(g, force, reducedRef.current);
			setReady(true);
		})();
		return () => {
			cancelled = true;
			clearTopicClicks();
			cancelFocusAnimations();
			focusIdRef.current = null;
			focusCameraRef.current = null;
			focusEffectRef.current = null;
			focusAlphaRef.current = 0;
			instance?._destructor();
			graph.current = null;
			fitted.current = false; // a remount (incl. React dev double-mount) must re-fit
			setReady(false);
		};
	}, [redraw, clearTopicClicks, cancelFocusAnimations]);

	// Data changes keep the learner's own pan/zoom; only the first settle after
	// the initial load or a subject/compact switch (and genuine resizes) re-fit.
	useEffect(() => {
		if (!ready || !graphData) return;
		const g = graph.current;
		if (!g) return;
		adjacency.current = buildAdjacency(graphData.links);
		g.graphData(graphData);
		if (d3.current) applyForces(g, d3.current, reducedRef.current);
		redraw();

		// Only fit data that actually belongs to the current subject/compact scope. On a
		// switch this render still carries the previous `map`/`graphData`; fitting it
		// would consume the one-shot guard against a stale graph (and, if the refetch is
		// slow, leave the new subject unfitted forever).
		const key = `${subjectId ?? ""}\u0000${compact}`;
		if (loadedKey.current !== key) return;
		// An ordinary refresh keeps the camera; only its fit floor can change. The
		// first settle (below) fits and sets the floor itself, so skip it there.
		if (fitted.current) refreshFloor();
		// A new subject/map size is a new fit scope; ordinary (same-key) reloads are not.
		if (fitKey.current !== key) {
			fitKey.current = key;
			fitted.current = false;
			lastFittedSize.current = { w: 0, h: 0 };
		}
		if (fitted.current || !graphData.nodes.length) return;

		// force-graph's own auto-zoom runs on `onFinishUpdate`, which can land after a
		// one-RAF fit and override it. Fit once the simulation settles instead, with a
		// fallback for a hidden tab where the tick loop never runs. `applyForces` cools
		// over ~4 s (240 ticks / alphaMin), so a plain 2 s timer would always fire
		// mid-simulation. Re-arm it on every tick instead: it can only fire after 2 s
		// with zero ticks. `fit()` consumes the guard only when bbox/size are ready.
		let fallback: ReturnType<typeof setTimeout> | null = null;
		const clearFallback = () => {
			if (fallback !== null) { clearTimeout(fallback); fallback = null; }
		};
		const unsetHandlers = () => {
			g.onEngineStop(() => {});
			g.onEngineTick(() => {});
		};
		const tryFit = () => {
			if (fitted.current) return;
			// A false result means bbox/size are not ready: keep the guard and the
			// fallback so a later tick/stop can retry instead of losing the fit.
			if (!fitRef.current(false)) return;
			clearFallback();
			unsetHandlers();
		};
		const armFallback = () => {
			clearFallback();
			fallback = setTimeout(() => { fallback = null; tryFit(); }, 2000);
		};
		g.onEngineStop(tryFit);
		g.onEngineTick(armFallback);
		armFallback();
		return () => {
			clearFallback();
			unsetHandlers();
		};
	}, [ready, graphData, redraw, refreshFloor, subjectId, compact]);

	// Wheel: captured with passive:false so the page can never scroll under the graph.
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			// The idea card scrolls itself; the rest of the map never lets the wheel reach the page.
			const hit = e.target as HTMLElement | null;
			if (hit?.closest('[data-testid="map-idea-card"], [data-testid="map-topic-card"]')) return;
			e.preventDefault();
			e.stopPropagation();
			const rect = el.getBoundingClientRect();
			const focus: MapPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top };
			const factor = wheelFactor(e.deltaY, e.deltaMode, rect.height);
			const target = zoomAtPoint(cameraRef.current, factor, focus, size.current, floorRef.current);
			cancelWheelAnimation();
			pinch.current = null;
			if (target === cameraRef.current) return; // clamped / zero delta
			userAdjusted.current = true;
			if (reducedRef.current) { applyCamera(target); return; }

			const fromZoom = cameraRef.current.zoom;
			const start = performance.now();
			const step = (now: number) => {
				const t = Math.min(1, (now - start) / 160);
				const nextZoom = fromZoom + (target.zoom - fromZoom) * (1 - Math.pow(1 - t, 3));
				// Re-anchor from the LIVE camera each frame: a stale zoom value would
				// jump the view whenever a gesture or data refresh landed mid-animation.
				const ratio = nextZoom / cameraRef.current.zoom;
				applyCamera(zoomAtPoint(cameraRef.current, ratio, focus, size.current, floorRef.current));
				wheelAnimation.current = t < 1 ? requestAnimationFrame(step) : null;
			};
			wheelAnimation.current = requestAnimationFrame(step);
		};
		el.addEventListener("wheel", onWheel, { capture: true, passive: false });
		return () => {
			el.removeEventListener("wheel", onWheel, true);
			cancelWheelAnimation();
		};
	}, [applyCamera, cancelWheelAnimation]);

	// Pinch: exactly two fingers zoom about their midpoint and pan by the
	// midpoint's graph-space motion. One finger stays with d3's pan handler.
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const read = (e: TouchEvent): { distance: number; mid: MapPoint } | null => {
			if (e.touches.length !== 2) return null;
			const a = e.touches[0], b = e.touches[1];
			if (!a || !b) return null;
			const rect = el.getBoundingClientRect();
			const p1: MapPoint = { x: a.clientX - rect.left, y: a.clientY - rect.top };
			const p2: MapPoint = { x: b.clientX - rect.left, y: b.clientY - rect.top };
			return {
				distance: Math.hypot(p2.x - p1.x, p2.y - p1.y),
				mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
			};
		};
		// A two-finger gesture reports whichever finger hit `e.target`. With one
		// finger on the card and one on the map that is the map, so inspect every
		// active touch: the card keeps the gesture instead of the map zooming.
		const onCard = (e: TouchEvent) =>
			Array.from(e.touches).some((t) => (t.target as HTMLElement | null)?.closest('[data-testid="map-idea-card"]'));
		const onStart = (e: TouchEvent) => {
			if (onCard(e) || e.touches.length !== 2) return;
			e.stopPropagation();
			e.preventDefault();
			pinch.current = read(e);
		};
		const onMove = (e: TouchEvent) => {
			if (onCard(e) || e.touches.length !== 2) { pinch.current = null; return; }
			e.stopPropagation();
			e.preventDefault();
			const prev = pinch.current;
			const next = read(e);
			if (!prev || !next) { pinch.current = next; return; }
			cancelWheelAnimation();
			const s = size.current;
			const zoomed = zoomByPinch(cameraRef.current, prev.distance, next.distance, next.mid, s, floorRef.current);
			const graphAtPrevMid = {
				x: cameraRef.current.centerX + (prev.mid.x - s.w / 2) / cameraRef.current.zoom,
				y: cameraRef.current.centerY + (prev.mid.y - s.h / 2) / cameraRef.current.zoom,
			};
			const graphAtNextMid = {
				x: zoomed.centerX + (next.mid.x - s.w / 2) / zoomed.zoom,
				y: zoomed.centerY + (next.mid.y - s.h / 2) / zoomed.zoom,
			};
			applyCamera({
				zoom: zoomed.zoom,
				centerX: zoomed.centerX + graphAtPrevMid.x - graphAtNextMid.x,
				centerY: zoomed.centerY + graphAtPrevMid.y - graphAtNextMid.y,
			});
			userAdjusted.current = true;
			pinch.current = next;
		};
		const onEnd = (e: TouchEvent) => {
			if (e.touches.length < 2) pinch.current = null;
		};
		el.addEventListener("touchstart", onStart, { capture: true, passive: false });
		el.addEventListener("touchmove", onMove, { capture: true, passive: false });
		el.addEventListener("touchend", onEnd, { capture: true, passive: false });
		el.addEventListener("touchcancel", onEnd, { capture: true, passive: false });
		return () => {
			el.removeEventListener("touchstart", onStart, true);
			el.removeEventListener("touchmove", onMove, true);
			el.removeEventListener("touchend", onEnd, true);
			el.removeEventListener("touchcancel", onEnd, true);
			pinch.current = null;
		};
	}, [applyCamera, cancelWheelAnimation]);

	// Keyboard: ignore typing targets and modified shortcuts; +/-/=/_ zoom about
	// the viewport centre, 0/f fit. No focus outline is added to the canvas.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			const t = e.target as HTMLElement | null;
			if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
			const key = e.key.toLowerCase();
			if (key === "Escape") {
				if (focusIdRef.current) {
					e.preventDefault();
					clearFocus();
					redraw();
				}
				return;
			}
			if (key !== "+" && key !== "=" && key !== "-" && key !== "_" && key !== "0" && key !== "f") return;
			e.preventDefault();
			if (key === "0" || key === "f") fitRef.current();
			else zoomStep(key === "+" || key === "=" ? 1 : -1);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [zoomStep]);

	const picked = selected && map ? findMapIdea(map, selected) : undefined;
	const pickedTopic = !picked && selected && map ? findMapTopic(map, selected) : undefined;
	const names = useMemo(() => new Map((map?.subjects ?? []).map((s) => [s.id, s.name])), [map]);
	const hoverLinks = useMemo(
		() => (graphData?.links ?? []).filter((l) =>
			l.kind === "cross" && hoverId && (endpointId(l.source) === hoverId || endpointId(l.target) === hoverId)),
		[graphData, hoverId],
	);
	// Derived from the same ref the frame callback writes, so React renders and
	// frame-driven aria updates can never disagree about the hidden count.
	const mapLabel = hiddenLabel(hiddenCountRef.current);
	const closeCard = () => {
		selectedRef.current = null;
		setSelected(null);
		onIdeaPick?.(null);
		redraw();
	};

	const zoomControls = (
		<div className={`lh-no-drag absolute z-20 flex gap-1 ${compact ? "right-2 top-2" : "bottom-3 right-3"}`}>
			<button type="button" aria-label="Zoom in (+)" title="Zoom in (+)" data-testid="subject-map-zoom-in" onClick={() => zoomStep(1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card/90 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><ZoomIn className="h-4 w-4" aria-hidden="true" /></button>
			<button type="button" aria-label="Zoom out (-)" title="Zoom out (-)" data-testid="subject-map-zoom-out" onClick={() => zoomStep(-1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card/90 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><ZoomOut className="h-4 w-4" aria-hidden="true" /></button>
			<button type="button" aria-label="Fit (0)" title="Fit (0)" data-testid="subject-map-fit" onClick={() => fit()} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card/90 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><Maximize2 className="h-4 w-4" aria-hidden="true" /></button>
		</div>
	);

	if (failed && !map) return <div className="flex h-full items-center justify-center text-sm text-muted-foreground" role="status">Could not load your subjects.</div>;
	return (
		<div ref={box} data-testid="subject-map" className="absolute inset-0 touch-none select-none overflow-hidden">
			<div ref={host} className="absolute inset-0" role="img" aria-label={mapLabel} />
			{map && !map.subjects.length && (
				<div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted-foreground" data-testid="subject-map-empty">
					<p className="max-w-lg rounded-lg px-4 py-3 [html:not([data-scene=none])_&]:border [html:not([data-scene=none])_&]:border-border [html:not([data-scene=none])_&]:bg-card/80 [html:not([data-scene=none])_&]:backdrop-blur">Nothing here yet. Start a chat below and pick “New subject”, or add files to a subject: each subject becomes a hub with its topics and their key ideas around it.</p>
				</div>
			)}
			{graphData && graphData.nodes.length > 0 && (
				<>
					{zoomControls}
					{compact ? null : (
						<div className="lh-no-drag absolute bottom-3 left-3 z-10 flex max-w-xs flex-col gap-2 text-xs">
							{hoverLinks.length > 0 && (
								<div className="rounded-xl border bg-card/90 p-2.5 shadow-lg backdrop-blur" data-testid="map-links">
									{hoverLinks.map((l) => (
										<p key={l.id} className="mb-1 last:mb-0"><span className="font-medium">{names.get(endpointId(l.source) === hoverId ? endpointId(l.target) : endpointId(l.source))}</span> <span className="text-muted-foreground">· {l.weight} shared · {l.ideas.slice(0, 5).join(", ")}</span></p>
									))}
								</div>
							)}
							<button type="button" onClick={() => fit()} className="w-fit rounded-md border bg-card/90 px-2.5 py-1 text-muted-foreground shadow transition-colors hover:text-foreground">Fit to screen</button>
						</div>
					)}
					{picked && !hideIdeaCard && (
						<div className="lh-no-drag overscroll-contain absolute bottom-3 left-3 z-10 flex max-h-[min(26rem,calc(100%-5rem))] w-[380px] max-w-[calc(100%-1.5rem)] flex-col">
							<IdeaCard picked={picked} {...(library ? { library } : {})} onClose={closeCard} />
						</div>
					)}
					{pickedTopic && (
						<div className="lh-no-drag overscroll-contain absolute bottom-3 left-3 z-10 flex max-h-[min(26rem,calc(100%-5rem))] w-[380px] max-w-[calc(100%-1.5rem)] flex-col">
							<TopicCard picked={pickedTopic} onClose={closeCard} />
						</div>
					)}
				</>
			)}
		</div>
	);
}
