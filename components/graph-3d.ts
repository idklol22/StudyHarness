/**
 * The 3D knowledge TREE renderer (WebGL via three.js) — the home knowledge graph since the Study
 * redesign (owner, 2026-11-18: "everything connected to a central node, expanding trees by topic,
 * with interconnections between nodes").
 *
 * It implements the same surface the view uses on the 2D GraphCanvasRenderer (setData, setSettings,
 * setVisible, fit, destroy and the same callbacks), so search, the groups legend, the settings panel,
 * the detail card and the node context menu work unchanged. The 2D renderer remains the fallback
 * when WebGL is unavailable. Look (Obsidian 3D graph):
 *   - a central node (with a halo), one hub per topic around it, and each topic's ideas branching
 *     outward as a tree; topics fill the sphere around the centre, interconnected topics side by
 *     side (graph-3d-layout.ts); branches are always drawn, in the topic's color;
 *   - nodes are lit spheres in their group's color (the legend's color); ideas are sized by link
 *     count, hubs by their topic's size, the centre largest;
 *   - interconnections (links that are not tree branches) are hidden at rest; hovering or selecting
 *     an idea draws them, thin and plain (no arrowheads);
 *   - the centre and topic hubs are always labelled; idea names fade in as you move closer;
 *   - drag rotates, wheel/pinch zooms, shift-drag pans, right-click is the node menu (as in 2D);
 *   - labels are DOM text over the canvas (crisp, theme-aware, greedy no-overlap placement);
 *   - the loop only runs while something moves: layout settling, camera inertia, tweens, and a
 *     gentle idle rotation that pauses only while dragging (and never with reduced motion, on
 *     battery or when locked). Idle is zero cost.
 * Node dragging and the persisted 2D positions are 2D-only: the 3D layout is derived from them.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { MOTION_MS, glideDone, glideProgress, startGlide, type GlideState, type Vec3 } from "@/src/core/graph-3d-motion.ts";
import { AUTO_ROTATE_SPEED, initialRotationState, rotationOutput, rotationReducer, type RotationState } from "@/src/core/graph-3d-rotation.ts";
import { effectiveGraphPixelRatio, type PowerState } from "@/src/core";
import { subjectActivation } from "../src/core/graph-3d-focus.ts";
import type { CanvasData, GraphRenderSettings, RendererCallbacks } from "./graph-canvas.ts";
import { clusterHue } from "./cluster-geometry.ts";
import { subscribePowerState } from "./power-mode.ts";
import { DEFAULT_TUNING, FRAME_FILL, Layout3D, NODE_HUB, NODE_JUNCTION, NODE_ROOT, STUDY_FIT_MARGIN_PROJECTED, clusterBounds, fitTargetFrame, focusDistance, focusGroup, focusSet, hash01, hubId, isStaleCamera, pickNearest3D, provenanceDim, placeLabels, projectedFit, screenPixelsToWorld, subjectBounds, type ClusterBounds, type GraphTuning, type LabelCandidate } from "./graph-3d-layout.ts";
import { clampPixelRatio } from "./graph-resolution.ts";

export { FOCUS_MIN_FIT, FRAME_FILL, clusterBounds, focusDistance, frameDistance, screenPixelsToWorld, type FocusKind } from "./graph-3d-layout.ts";

/** The centre node's name. */
const ROOT_LABEL = "Knowledge";

export interface Camera3DState { position: [number, number, number]; target: [number, number, number] }
export interface Graph3DCallbacks extends RendererCallbacks {
	/** Debounced-friendly: fired once a camera gesture ends, with the state to persist. */
	onCamera3D?: (state: Camera3DState) => void;
	/** Study: a group's hub (a subject) was clicked. */
	onHub?: (groupId: string) => void;
	/** Study: the click-to-focus target changed. A subject id when a subject is framed,
	 *  null when a topic/idea takes over or focus is cleared. Keeps the caller's
	 *  "still-focused subject" state in lockstep with the renderer's. */
	onFocusChange?: (subjectId: string | null) => void;
	/** A node was double-clicked: `group` is set when it was a group's hub (a subject). */
	onOpen?: (nodeId: string, group: string | null) => void;
	/** The GPU context was lost and cannot be used: the caller should fall back to 2D. */
	onUnavailable?: (reason: string) => void;
}

const isImp = (id: string): boolean => id.startsWith("arg_");
const FOV = 50;
const MAX_NODE_LABELS = 70;
const RADIUS_PER_SIZE = 2.1; // world units of sphere radius per unit of the nodeSize setting
const HOVER_FADE_MS = 160;
/** The left info card in the Study view (Tailwind `w-[380px]`). */
const INFO_CARD_WIDTH_PX = 380;

const finite3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** Local, three.js-friendly glide shape; all timing/easing comes from the pure module. */
type CameraGlide = { start: number; durationMs: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTarget: THREE.Vector3; toTarget: THREE.Vector3 };
const vec3Tuple = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];
const glideTuples = (g: CameraGlide): GlideState => ({
	start: g.start, durationMs: g.durationMs,
	fromPos: vec3Tuple(g.fromPos), toPos: vec3Tuple(g.toPos),
	fromTarget: vec3Tuple(g.fromTarget), toTarget: vec3Tuple(g.toTarget),
});

/** Link edges are hidden by default; shown only when an endpoint (or its subject/topic ancestor) is hovered or selected. */
export function linkEdgeVisible(parent: ArrayLike<number>, a: number, b: number, active: ReadonlyArray<number>): boolean {
	const on = active.filter((x) => x >= 0);
	if (!on.length) return false;
	for (const start of [a, b]) { let i = start; for (let g = 0; g < 4 && i >= 0; g++) { if (on.includes(i)) return true; i = parent[i] ?? -1; } }
	return false;
}

export class Graph3DRenderer {
	private renderer: THREE.WebGLRenderer;
	private isTauri = false;
	private scene = new THREE.Scene();
	private camera: THREE.PerspectiveCamera;
	private controls: OrbitControls;
	private layout = new Layout3D();
	private overlay: HTMLDivElement;
	private labelPool: HTMLDivElement[] = [];
	/** Transparent hit areas over subject hub labels: the text overlay itself never takes the pointer. */
	private labelHits: HTMLButtonElement[] = [];
	private resizeObserver: ResizeObserver;

	private data: CanvasData | null = null;
	/** T166: palette/visibility refreshes must not re-heat the force layout. */
	private graphSignature = "";
	private settings: GraphRenderSettings | null = null;
	private visible: ReadonlySet<string> | null = null;
	private clusterLabelOverride = new Map<string, string | null>();
	private selectedId: string | null = null;
	/** Click-to-focus: the canonical id (subject id or topic node id) currently framed by a
	 *  first click. A second click of the same id opens; clearing it resets the sequence. */
	private focusedId: string | null = null;
	/** Timestamp of the last open, so the pointerup + dblclick pair cannot open twice. */
	private lastOpenAt = 0;

	// Per-data derived state (layout index space).
	private labels: string[] = [];
	private real: number[] = [];           // layout indices of drawable (non-imp) nodes
	private instanceOf: Int32Array = new Int32Array(0);
	private adjacency: number[][] = [];
	private degree: number[] = [];
	private baseColor: THREE.Color[] = [];
	private clusterOf: (string | null)[] = [];
	/** Study: topic node ids (the renderer otherwise only knows idea/hub/root). */
	private topicIds: ReadonlySet<string> = new Set();
	private coverage: ReadonlyMap<string, "reference-only" | "mixed"> = new Map();
	private edgeIdx: Array<[number, number]> = [];
	/** Per edge: true = a tree branch (always drawn), false = an interconnection (hover only). */
	private edgeTree: boolean[] = [];
	/** 02-T163: explicit links (sorted `from|to`), faint at rest and bright on hover. */
	private linkObjs: Array<THREE.LineSegments | THREE.Points> = [];
	private linkEdgeKeys: Set<string> = new Set();
	private linkEdgeRelations: Map<string, "same" | "related"> = new Map();
	private children: number[][] = [];
	private nodeMesh: THREE.InstancedMesh | null = null;
	private edgeLines: THREE.LineSegments | null = null;
	private ring: THREE.Mesh;
	private screen: Array<{ x: number; y: number; r: number; depth: number; visible: boolean }> = [];
	private nodeVisible: boolean[] = [];

	/** T166: pointer moves arrive far faster than frames; coalesce the raycast
	 *  into the next animation frame instead of picking per event. */
	private pendingHover: { x: number; y: number } | null = null;
	private hoverIdx = -1;
	private hoverT = 0;
	private hoverTarget = 0;
	private hoverFrom = 0;
	private hoverStarted = 0;
	private focusSet: Set<number> | null = null;
	/** Study: node ids currently chosen in the composer (subject hub + topic nodes). */
	private pickedIds: ReadonlySet<string> = new Set();

	private raf: number | null = null;
	private lastFrame = 0;
	private geometryDirty = true;
	private screenDirty = true;
	private colorsDirty = true;
	private labelsDirty = true;
	private destroyed = false;
	private userInteracting = false;
	private interacted = false;
	private rotationLocked = false;
	/** Show the Knowledge centre and its spokes (owner: the hive also reads well without it). */
	private showCentre = true;
	private dust: THREE.Points | null = null;
	private resumeTimer: ReturnType<typeof setTimeout> | null = null;
	/** T144: rotation is driven by the pure state machine — only a real drag pauses it. */
	private rotationState: RotationState = initialRotationState();
	private dragging = false;
	/** A soft halo around the centre node. */
	private halo: THREE.Mesh;
	private tween: CameraGlide | null = null;
	/** The camera at the start of the current selection, restored by Escape. */
	private selectionCamera: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;
	private hasInitialCamera = false;
	/** The saved camera as passed in, kept until the first setData decides whether it is still valid (T113). */
	private savedCamera: Camera3DState | null = null;
	/** The first Study view looks down onto the subject ring; later fits keep the current view direction. */
	private firstView = true;
	private refitOnSettle = false;
	/** Re-frame once the layout settles even after the learner moved the camera (centre toggled). */
	private refitForce = false;
	private reducedMotion: boolean;
	/** T24: full power by default; the renderer subscribes in the constructor. */
	private powerState: PowerState = "power";
	private fitDist = 400;
	private down: { x: number; y: number; t: number; button: number } | null = null;
	private radiusScale = RADIUS_PER_SIZE * 2;
	private cleanup: Array<() => void> = [];
	private fogRadius = 200;
	/** Study view tuning (sliders). */
	private tune: GraphTuning = { ...DEFAULT_TUNING };
	/** Soft glow behind every node (additive sprites). */
	private glowPoints: THREE.Points | null = null;
	private glowTexture: THREE.Texture | null = null;

	constructor(private canvas: HTMLCanvasElement, private callbacks: Graph3DCallbacks, initialCamera?: Camera3DState | null) {
		// Throws when WebGL is unavailable: the view catches this and falls back to 2D.
		// Round 5 responsiveness: high-performance/antialiased contexts are slow to create (and slow to
		// render on software GL). The quiet node shapes don't need MSAA; render at the configured pixel ratio.
		// Tauri's WebView2 needs MSAA + full device resolution for the graph to
		// look crisp; Electron deliberately kept MSAA off for software-GL cost.
		this.isTauri = typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
		this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.isTauri, alpha: true, powerPreference: "default", stencil: false });
		this.renderer.setClearColor(0x000000, 0);
		this.applyPixelRatio();
		this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

		this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 50_000);
		this.scene.add(this.camera);
		this.scene.add(new THREE.AmbientLight(0xffffff, 1.5));
		const key = new THREE.DirectionalLight(0xffffff, 2.2);
		key.position.set(0.4, 0.8, 1); // a headlight: attached to the camera so shading follows the view
		this.camera.add(key);

		this.ring = new THREE.Mesh(new THREE.RingGeometry(1.35, 1.75, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false }));
		this.ring.visible = false; this.ring.renderOrder = 10; this.scene.add(this.ring);
		this.halo = new THREE.Mesh(new THREE.RingGeometry(1.45, 1.62, 64), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false }));
		this.halo.visible = false; this.halo.renderOrder = 9; this.scene.add(this.halo);

		this.controls = new OrbitControls(this.camera, canvas);
		this.controls.enableDamping = !this.reducedMotion;
		this.controls.dampingFactor = 0.09;
		this.controls.rotateSpeed = 0.75;
		this.controls.zoomSpeed = 0.9;
		// Knowledge stays the centre (owner, 2026-11-18): orbit and zoom around the current focus, never pan away.
		this.controls.enablePan = false;
		this.controls.minDistance = 12;
		// Right-click opens the node menu (as in 2D), so it must not also pan; shift+left pans.
		this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: -1 as unknown as THREE.MOUSE };
		this.controls.autoRotate = false;
		this.controls.autoRotateSpeed = AUTO_ROTATE_SPEED;
		this.rotationState = rotationReducer(this.rotationState, { type: "reduced-motion", reduced: this.reducedMotion }, performance.now());

		if (initialCamera && finite3(initialCamera.position) && finite3(initialCamera.target)) {
			this.camera.position.set(...initialCamera.position); this.controls.target.set(...initialCamera.target); this.hasInitialCamera = true;
			this.savedCamera = initialCamera; // held until setData checks it against the actual layout
		} else this.camera.position.set(140, 90, 360);
		this.controls.update();

		// Label overlay: DOM text positioned over the canvas, never intercepting the pointer.
		this.overlay = document.createElement("div");
		Object.assign(this.overlay.style, { position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none" });
		this.overlay.setAttribute("aria-hidden", "true");
		canvas.parentElement?.appendChild(this.overlay);

		canvas.tabIndex = 0;
		canvas.setAttribute("role", "application");
		canvas.setAttribute("aria-label", "3D knowledge graph centred on Knowledge. Drag to rotate, scroll to zoom, click an idea to centre on it, arrow keys to rotate, plus and minus to zoom, F to recentre on Knowledge.");

		const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
			el.addEventListener(type, fn as EventListener); this.cleanup.push(() => el.removeEventListener(type, fn as EventListener));
		};
		on(canvas, "pointerdown", (e) => this.onPointerDown(e));
		on(canvas, "pointermove", (e) => this.onPointerMove(e));
		on(canvas, "pointerup", (e) => this.onPointerUp(e));
		on(canvas, "pointercancel", () => this.endDrag());
		// A drag that leaves the canvas still ends on the window (and is idempotent with the canvas one).
		const onWindowEnd = () => this.endDrag();
		window.addEventListener("pointerup", onWindowEnd); window.addEventListener("pointercancel", onWindowEnd);
		this.cleanup.push(() => { window.removeEventListener("pointerup", onWindowEnd); window.removeEventListener("pointercancel", onWindowEnd); });
		on(canvas, "pointerleave", () => { this.pendingHover = null; this.setHover(-1); });
		on(canvas, "contextmenu", (e) => this.onContextMenu(e));
		on(canvas, "keydown", (e) => this.onKey(e));
		on(canvas, "dblclick" as keyof HTMLElementEventMap, ((e: MouseEvent) => {
			const { x, y } = this.local(e);
			this.openNode(this.pick(x, y));
		}) as never);
		on(canvas, "webglcontextlost" as keyof HTMLElementEventMap, ((e: Event) => { e.preventDefault(); this.callbacks.onUnavailable?.("The graphics context was lost."); }) as never);
		const controlsStart = () => { this.userInteracting = true; this.interacted = true; this.tween = null; this.callbacks.onCameraMove({ k: 1, x: 0, y: 0 }); this.kick(); };
		const controlsEnd = () => { this.userInteracting = false; this.emitCamera(); this.kick(); };
		const controlsChange = () => { this.screenDirty = true; this.labelsDirty = true; this.kick(); };
		this.controls.addEventListener("start", controlsStart);
		this.controls.addEventListener("end", controlsEnd);
		this.controls.addEventListener("change", controlsChange);
		this.cleanup.push(() => { this.controls.removeEventListener("start", controlsStart); this.controls.removeEventListener("end", controlsEnd); this.controls.removeEventListener("change", controlsChange); });
		// Re-arm on every change: a pending rAF never fires once the page is hidden, and a pending timer is too slow once visible.
		const onVisibility = () => { if (!document.hidden || this.powerState !== "battery") { this.cancelFrame(); this.kick(); } };
		document.addEventListener("visibilitychange", onVisibility); this.cleanup.push(() => document.removeEventListener("visibilitychange", onVisibility));
		// Both call sites (graph view + study/knowledge-3d) get power awareness
		// from here; destroy() runs the unsubscribe with the rest of cleanup.
		this.cleanup.push(subscribePowerState((state) => this.setPowerState(state)));

		this.resizeObserver = new ResizeObserver(() => this.resize());
		this.resizeObserver.observe(canvas);
		this.resize();
	}

	// ── Public surface (mirrors GraphCanvasRenderer) ─────────────────────────────

	setData(data: CanvasData): void {
		this.data = data;
		this.topicIds = data.topicIds ?? new Set();
		this.coverage = data.coverage ?? new Map();
		const nodeIds = data.nodes.map((n) => n.id);
		const nodeIndex = new Map(nodeIds.map((id, i) => [id, i]));
		// A node belongs to the FIRST group that lists it — the same rule as the 2D view and the legend.
		const firstGroup: (string | null)[] = nodeIds.map(() => null);
		for (const c of data.clusters) for (const m of c.members) { const i = nodeIndex.get(m); if (i !== undefined && firstGroup[i] === null) firstGroup[i] = c.id; }
		// 02-T161 review: pass topic ids so the layout can tell a subtopic from an idea twig.
		// T166: only re-run setGraph when the graph actually changed. A palette,
		// label or visibility refresh feeds the same nodes/edges; rebuilding the
		// tree reheats alpha and makes the whole globe drift for no reason.
		const anchors = new Map(Object.entries(data.anchors ?? {}));
		const signature = JSON.stringify([
			nodeIds,
			data.edges.map((e) => [e.from, e.to, (e as { kind?: string }).kind ?? ""]),
			[...anchors].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
			data.parents,
			[...this.topicIds].sort(),
		]);
		const graphChanged = signature !== this.graphSignature;
		if (graphChanged) {
			this.graphSignature = signature;
			this.layout.setGraph(data.nodes.map((n, i) => ({ id: n.id, x: n.x, y: n.y, cluster: firstGroup[i] ?? null, ...(data.parents?.[n.id] ? { parent: data.parents[n.id] } : {}) })), data.edges, anchors, this.topicIds);
		}
		// T183: linked topics attract each other; the strength scales with the number of links (capped in the layout).
		this.layout.setLinkEdges(data.edges.filter((e) => (e as { kind?: string }).kind === "link"));
		// Layout index space: the input nodes first (same order), then the topic hubs, then the centre.
		const L = this.layout, n = L.count, ids = L.ids, index = new Map(ids.map((id, i) => [id, i]));
		this.clusterOf = L.group.slice();
		const clusterLabel = new Map(data.clusters.map((c) => [c.id, c.label]));
		this.labels = ids.map((_, i) => {
			if (i < data.nodes.length) return data.nodes[i]!.label;
			if (L.kind[i] === NODE_ROOT) return ROOT_LABEL;
			const g = L.group[i]!;
			return (this.clusterLabelOverride.has(g) ? this.clusterLabelOverride.get(g) : clusterLabel.get(g)) ?? "Untitled";
		});
		this.real = ids.map((_, i) => (L.kind[i] === NODE_JUNCTION ? -1 : i)).filter((i) => i >= 0);
		this.instanceOf = new Int32Array(n).fill(-1);
		this.real.forEach((li, k) => { this.instanceOf[li] = k; });
		this.adjacency = ids.map(() => []);
		this.children = ids.map(() => []);
		this.degree = ids.map(() => 0);
		this.edgeIdx = []; this.edgeTree = [];
		this.linkEdgeKeys = new Set(); this.linkEdgeRelations = new Map();
		const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
		for (const raw of data.edges) {
			const e = raw as { from: string; to: string; kind?: string; relation?: "same" | "related" };
			if (e.kind !== "link") continue;
			const key = edgeKey(e.from, e.to);
			this.linkEdgeKeys.add(key);
			if (e.relation) this.linkEdgeRelations.set(key, e.relation);
		}
		for (let i = 0; i < n; i++) {
			const p = L.parent[i]!;
			if (p < 0) continue;
			this.children[p]!.push(i);
			this.edgeIdx.push([i, p]); this.edgeTree.push(true);
		}
		for (const e of data.edges) {
			const a = index.get(e.from), b = index.get(e.to);
			if (a === undefined || b === undefined || a === b) continue;
			this.adjacency[a]!.push(b); this.adjacency[b]!.push(a);
			if (L.kind[a] !== NODE_JUNCTION) this.degree[a]!++;
			if (L.kind[b] !== NODE_JUNCTION) this.degree[b]!++;
			// A link that is already a tree branch is drawn once, as the branch.
			if (L.parent[a] === b || L.parent[b] === a) continue;
			this.edgeIdx.push([a, b]); this.edgeTree.push(false);
		}
				this.paletteFor(data);
		this.scene.fog = new THREE.Fog(this.backgroundColor(), 1, 2); // near/far follow the camera each frame
		if (graphChanged) this.rebuildMeshes();
		this.nodeVisible = ids.map(() => true);
		this.applyVisible();
		this.selectedId = this.selectedId && index.has(this.selectedId) ? this.selectedId : null;
		this.hoverIdx = -1; this.focusSet = null;
		this.geometryDirty = this.screenDirty = this.colorsDirty = this.labelsDirty = true;
		if (this.reducedMotion) this.layout.settle();
		// Camera decision, once on the first data load: a saved camera is restored byte-for-byte unless its
		// target is stale (the layout changed) — then fit now, and let the caller's debounced onCamera3D
		// persist the fresh standpoint. Later data refreshes never re-frame a valid camera.
		if (!this.interacted && this.layout.count) {
			if (!this.hasInitialCamera) {
				this.fitNow(); this.hasInitialCamera = true; this.refitOnSettle = !this.reducedMotion;
			} else if (this.firstView && this.savedCamera) {
				if (isStaleCamera(this.savedCamera, this.subjectViewBounds())) {
					this.fitNow(); this.emitCamera(); // persist via the existing onCamera3D path
					this.savedCamera = null; this.refitOnSettle = !this.reducedMotion;
				} else this.firstView = false; // valid saved camera: restore byte-for-byte, no first-view override later
			}
		}
		this.kick();
	}

	setSettings(settings: GraphRenderSettings): void {
		this.settings = settings; this.radiusScale = RADIUS_PER_SIZE * settings.nodeSize * (this.study ? this.tune.nodeSize : 1);
		this.geometryDirty = this.colorsDirty = this.labelsDirty = true; this.kick();
	}
	// 2D-only knobs, accepted so the view can feed both renderers identically.
	setRegionTuning(_input: unknown): void { /* no hulls in 3D: clusters are colour + label */ }
	setPhysicsTuning(_input: unknown): void { /* the 3D layout has its own fixed tuning */ }

	setClusterLabels(labels: ReadonlyMap<string, string | null>): void {
		for (const [id, label] of labels) {
			this.clusterLabelOverride.set(id, label);
			const hub = this.layout.indexOf(hubId(id));
			if (hub >= 0) this.labels[hub] = label ?? "Untitled";
		}
		this.labelsDirty = true; this.kick();
	}

	setVisible(visible: ReadonlySet<string> | null): void { this.visible = visible; this.applyVisible(); this.geometryDirty = this.screenDirty = this.labelsDirty = true; this.kick(); }

	/** Study: keep these subject/topic nodes bright and let the rest recede, without moving the camera. */
	setPicked(ids: Iterable<string>): void {
		this.pickedIds = new Set(ids);
		this.colorsDirty = this.labelsDirty = true;
		this.kick();
	}

	/** The view's open card, mirrored so the highlight ring follows it. The view only knows ideas: its
	 *  "no card" never clears a hub or centre selection made here. */
	setSelected(id: string | null): void {
		if (id === null && this.selectedId !== null && this.isStructural(this.layout.indexOf(this.selectedId))) return;
		this.applySelected(id);
	}
	private applySelected(id: string | null): void { this.selectedId = id; this.focusFor(); this.colorsDirty = this.geometryDirty = this.labelsDirty = true; this.kick(); }
	private isStructural(i: number): boolean { return i >= 0 && (this.layout.kind[i] === NODE_HUB || this.layout.kind[i] === NODE_ROOT); }

	/**
	 * Focus a subject by id (the left panel's activate action). The canonical node is the subject's
	 * hub; when the subject is absent from the current graph there is nothing to frame. Mirrors the
	 * hub-click focus flow so the scope card and the composer pick appear, and marks the subject as
	 * already focused so the next activation opens it.
	 */
	focusSubject(subjectId: string): void {
		const hub = this.layout.indexOf(hubId(subjectId));
		if (hub < 0) return;
		if (!this.selectedId) this.selectionCamera = { position: this.camera.position.clone(), target: this.controls.target.clone() };
		this.applySelected(this.layout.ids[hub]!);
		this.focusOnNode(hub, true);
		this.focusedId = subjectId;
		this.callbacks.onFocusChange?.(subjectId);
		this.callbacks.onHub?.(subjectId);
	}

	/** Recenter: glide back to Knowledge and frame the whole graph. */
	fit(): void {
		if (!this.layout.count) return;
		// An explicit "fit everything" supersedes a selection restore.
		this.selectionCamera = null;
		this.interacted = true; this.tweenToFit(); this.kick();
	}

	/** T24: lower resolution and stop rotation on battery; AC restores it after a short delay.
	 *  The persisted resolution slider is the user ratio; battery still caps it at 1.
	 *  One frame is kicked so the change is visible even when the graph is idle. */
	setPowerState(state: PowerState): void {
		this.powerState = state;
		this.rotationState = rotationReducer(this.rotationState, { type: "power", battery: state === "battery" }, performance.now());
		this.applyPixelRatio();
		this.screenDirty = true;
		this.kick();
	}

	/** Compose the view's render-resolution slider with T24's power budget. */
	private applyPixelRatio(): void {
		this.renderer.setPixelRatio(effectiveGraphPixelRatio(window.devicePixelRatio || 1, this.powerState, this.tune.pixelRatio, this.isTauri));
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.cancelFrame();
		for (const fn of this.cleanup) fn();
		this.resizeObserver.disconnect(); this.controls.dispose();
		this.disposeMeshes();
		this.ring.geometry.dispose(); (this.ring.material as THREE.Material).dispose();
		this.halo.geometry.dispose(); (this.halo.material as THREE.Material).dispose();
		if (this.resumeTimer) clearTimeout(this.resumeTimer);
		this.overlay.remove();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
	}

	// ── Data → meshes ────────────────────────────────────────────────────────────

	private paletteFor(data: CanvasData): void {
		// Ungrouped ideas are the muted label grey; grouped ones take the legend's hsl(hue, 62%, ring%),
		// lifted slightly because Lambert shading darkens a sphere's flanks.
		// The centre is the page's strong text colour.
		const base = new THREE.Color(data.colors.label), centre = new THREE.Color(data.colors.hoverText);
		this.baseColor = this.layout.ids.map((_, i) => {
			if (this.layout.kind[i] === NODE_ROOT) return centre.clone();
			const c = this.clusterOf[i];
			if (c === null || c === undefined) return base.clone();
			const id = this.layout.ids[i] ?? "";
			const isHub = this.layout.kind[i] === NODE_HUB;
			const hue = (this.hueOf(c) + (isHub ? 0 : (hash01(id + "h") - 0.5) * 14) + 360) % 360;
			const light = data.colors.clusterLightness.ring / 100 + (isHub ? 0.1 : (hash01(id + "l") - 0.5) * 0.16);
			// Study: muted, slate-like colours (each subject still has its own hue).
			return this.study ? new THREE.Color().setHSL(hue / 360, this.tune.saturation, Math.min(0.92, (isHub ? this.tune.brightness + 0.06 : this.tune.brightness - 0.02) + (isHub ? 0 : (hash01(id + "l") - 0.5) * 0.06))) : new THREE.Color().setHSL(hue / 360, 0.6, Math.min(0.82, Math.max(0.3, light)));
		});
	}

	/** The colour behind the canvas (nearest opaque ancestor), so distant parts fade INTO the page, not into a tint. */
	private backgroundColor(): THREE.Color {
		for (let el: HTMLElement | null = this.canvas; el; el = el.parentElement) {
			const m = getComputedStyle(el).backgroundColor.match(/rgba?(([^)]+))/);
			if (m) { const [r, g, b, a] = m[1]!.split(",").map((v) => parseFloat(v)); if ((a ?? 1) > 0.5) return new THREE.Color(`rgb(${r},${g},${b})`); }
		}
		return new THREE.Color(0x0e1117);
	}

	private disposeMeshes(): void {
		if (this.nodeMesh) { this.scene.remove(this.nodeMesh); this.nodeMesh.geometry.dispose(); (this.nodeMesh.material as THREE.Material).dispose(); this.nodeMesh.dispose(); }
		if (this.edgeLines) { this.scene.remove(this.edgeLines); this.edgeLines.geometry.dispose(); (this.edgeLines.material as THREE.Material).dispose(); }
		if (this.dust) { this.scene.remove(this.dust); this.dust.geometry.dispose(); (this.dust.material as THREE.Material).dispose(); }
		if (this.glowPoints) { this.scene.remove(this.glowPoints); this.glowPoints.geometry.dispose(); (this.glowPoints.material as THREE.Material).dispose(); }
		for (const o of this.linkObjs) { this.scene.remove(o); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
		this.linkObjs = [];
		this.nodeMesh = null; this.edgeLines = null; this.dust = null; this.glowPoints = null;
	}

	private rebuildMeshes(): void {
		this.disposeMeshes();
		const nodes = this.real.length;
		this.nodeMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }), Math.max(nodes, 1));
		this.nodeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		this.nodeMesh.count = nodes; this.nodeMesh.frustumCulled = false;
		this.scene.add(this.nodeMesh);
		const geo = new THREE.BufferGeometry();
		geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.edgeIdx.length * 6), 3).setUsage(THREE.DynamicDrawUsage));
		geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(this.edgeIdx.length * 8), 4).setUsage(THREE.DynamicDrawUsage));
		this.edgeLines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
		this.edgeLines.frustumCulled = false; this.edgeLines.renderOrder = -1;
		this.scene.add(this.edgeLines);
		// Glow: a soft additive halo behind each node (strength = the glow slider; Study graph only).
		if (this.study) {
			if (!this.glowTexture) {
				const c = document.createElement("canvas"); c.width = c.height = 64;
				const g = c.getContext("2d")!, grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
				grad.addColorStop(0, "rgba(255,255,255,0.9)"); grad.addColorStop(0.35, "rgba(255,255,255,0.35)"); grad.addColorStop(1, "rgba(255,255,255,0)");
				g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
				this.glowTexture = new THREE.CanvasTexture(c);
				this.cleanup.push(() => this.glowTexture?.dispose());
			}
			const gg = new THREE.BufferGeometry();
			gg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(nodes * 3), 3).setUsage(THREE.DynamicDrawUsage));
			gg.setAttribute("color", new THREE.BufferAttribute(new Float32Array(nodes * 3), 3).setUsage(THREE.DynamicDrawUsage));
			this.glowPoints = new THREE.Points(gg, new THREE.PointsMaterial({ map: this.glowTexture, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, size: 10 }));
			this.glowPoints.frustumCulled = false; this.glowPoints.renderOrder = -2;
			this.scene.add(this.glowPoints);
		}
		if (this.data) {
			const R = this.layout.radius * 1.7, count = 900, pts = new Float32Array(count * 3);
			for (let i = 0; i < count; i++) {
				// Deterministic specks spread through a sphere (denser toward the middle).
				const u = hash01("du" + i) * 2 - 1, t = hash01("dt" + i) * Math.PI * 2, r = R * Math.pow(hash01("dr" + i), 0.6), q = Math.sqrt(1 - u * u);
				pts[i * 3] = Math.cos(t) * q * r; pts[i * 3 + 1] = u * r; pts[i * 3 + 2] = Math.sin(t) * q * r;
			}
			const g = new THREE.BufferGeometry();
			g.setAttribute("position", new THREE.BufferAttribute(pts, 3));
			this.dust = new THREE.Points(g, new THREE.PointsMaterial({ color: new THREE.Color(this.data.colors.label), size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.22, depthWrite: false }));
			this.dust.frustumCulled = false; this.dust.renderOrder = -3;
			this.scene.add(this.dust);
		}
	}

	/** Lock (or unlock) the idle rotation. Unlocking resumes it after the usual idle pause. */
	/** Show or hide the Knowledge centre and its spokes; the topic balls stay where they are. */
	setCentreVisible(on: boolean): void {
		this.showCentre = on;
		// Study: without the centre, every subject becomes the centre of its own cluster (re-placed, then re-framed).
		if (this.study && this.layout.setCentred(on)) { this.refitForce = true; this.kick(); }
		if (!on && this.selectedId !== null && this.layout.kind[this.layout.indexOf(this.selectedId)] === NODE_ROOT) this.applySelected(null);
		this.applyVisible(); this.geometryDirty = this.screenDirty = this.labelsDirty = this.colorsDirty = true; this.kick();
	}

	/** Apply the view sliders: layout fields re-place the nodes, look fields redraw. */
	setTuning(t: GraphTuning): void {
		const pixelRatio = clampPixelRatio(t.pixelRatio);
		const ratioChanged = pixelRatio !== this.tune.pixelRatio;
		this.tune = { ...t, pixelRatio };
		this.layout.setTuning(t);
		if (this.settings) this.radiusScale = RADIUS_PER_SIZE * this.settings.nodeSize * (this.study ? t.nodeSize : 1);
		if (this.data) this.paletteFor(this.data);
		this.setRotationLocked(!t.rotate);
		// Render resolution is live: only touch the drawing buffer when the value actually changed, so
		// dragging "Glow" (or any other slider) never resizes the canvas.
		if (ratioChanged) this.resize();
		this.geometryDirty = this.colorsDirty = this.labelsDirty = this.screenDirty = true;
		this.kick();
	}

	setRotationLocked(locked: boolean): void {
		this.rotationLocked = locked;
		this.rotationState = rotationReducer(this.rotationState, { type: "lock", locked }, performance.now());
		this.kick();
	}

	private applyVisible(): void {
		const n = this.layout.count, ids = this.layout.ids;
		this.nodeVisible = new Array(n).fill(true);
		const centre = this.layout.kind.indexOf(NODE_ROOT);
		if (centre >= 0) this.nodeVisible[centre] = this.showCentre;
		if (!this.visible) return;
		const kind = this.layout.kind;
		const isIdea = (i: number) => kind[i] !== NODE_JUNCTION && kind[i] !== NODE_HUB && kind[i] !== NODE_ROOT;
		for (let i = 0; i < n; i++) if (isIdea(i)) this.nodeVisible[i] = this.visible.has(ids[i]!);
		// A junction is visible when any idea it joins is; a hub when any idea of its topic is.
		// A subject with no topics/ideas at all still gets its hub (and its label) drawn: buildKnowledgeTree
		// creates it via extraGroups, and T113 requires its label to stay on screen in the first view.
		for (let i = 0; i < n; i++) if (kind[i] === NODE_JUNCTION) this.nodeVisible[i] = this.adjacency[i]!.some((j) => kind[j] !== NODE_JUNCTION && this.nodeVisible[j]);
		const shownGroups = new Set<string>();
		for (let i = 0; i < n; i++) if (isIdea(i) && this.nodeVisible[i] && this.clusterOf[i]) shownGroups.add(this.clusterOf[i]!);
		for (let i = 0; i < n; i++) if (kind[i] === NODE_HUB) this.nodeVisible[i] = shownGroups.has(this.clusterOf[i]!) || !this.children[i]?.length;
		if (this.hoverIdx >= 0 && !this.nodeVisible[this.hoverIdx]) this.setHover(-1);
	}

	// ── Per-frame sync ───────────────────────────────────────────────────────────

	/** Study data: subjects → topics → ideas, sized and labelled by level. */
	private get study(): boolean { return !!this.data?.parents; }
	private hueOf(group: string): number { return this.data?.hues?.[group] ?? clusterHue(group); }

	private radiusOf(layoutIdx: number): number {
		const kind = this.layout.kind[layoutIdx];
		if (this.study) {
			if (kind === NODE_ROOT) return this.radiusScale * 1.9;
			if (kind === NODE_HUB) return this.radiusScale * 1.3;
			return this.radiusScale * ((this.layout.depth[layoutIdx] ?? 3) <= 2 ? 0.72 : 0.42);
		}
		if (kind === NODE_ROOT) return this.radiusScale * 3.2;
		if (kind === NODE_HUB) return this.radiusScale * Math.min(2.8, 1.5 + 0.12 * Math.sqrt(this.children[layoutIdx]?.length ?? 0));
		// Ideas are sized by connections: a lone idea is small, well-linked ones grow with sqrt(links), capped at 3×.
		return this.radiusScale * Math.min(3, 0.7 + 0.32 * Math.sqrt(this.degree[layoutIdx] ?? 0));
	}

	private focusFor(): void {
		const focus = this.hoverIdx >= 0 ? this.hoverIdx : this.selectedId ? this.layout.indexOf(this.selectedId) : -1;
		if (focus < 0) { this.focusSet = null; return; }
		this.focusSet = focusSet(this.layout, this.children, this.adjacency, focus, this.study);
	}

	private syncGeometry(): void {
		if (!this.nodeMesh || !this.edgeLines || !this.data) return;
		const L = this.layout, pos = L.pos, m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
		const fade = this.hoverT, focus = this.focusSet;
		this.real.forEach((li, k) => {
			const vis = this.nodeVisible[li]!;
			const dim = focus && !focus.has(li) ? 1 : 0;
			const r = vis ? this.radiusOf(li) * (1 + (focus?.has(li) && (li === this.hoverIdx) ? 0.35 * fade : 0)) * (dim ? 1 - 0.28 * Math.max(fade, this.selectedId ? 1 : 0) : 1) : 0;
			m.compose(p.set(pos[li * 3]!, pos[li * 3 + 1]!, pos[li * 3 + 2]!), q.identity(), s.set(r, r, r));
			this.nodeMesh!.setMatrixAt(k, m);
		});
		this.nodeMesh.instanceMatrix.needsUpdate = true;
		if (this.glowPoints) {
			const gp = this.glowPoints.geometry.getAttribute("position") as THREE.BufferAttribute;
			this.real.forEach((li, k) => { const on = this.nodeVisible[li]; gp.setXYZ(k, on ? pos[li * 3]! : 1e9, on ? pos[li * 3 + 1]! : 1e9, on ? pos[li * 3 + 2]! : 1e9); });
			gp.needsUpdate = true;
			const mat = this.glowPoints.material as THREE.PointsMaterial;
			mat.size = this.radiusScale * 7; mat.opacity = Math.min(1, this.tune.glow); mat.visible = this.tune.glow > 0.01;
		}

		// Branches are always drawn in their topic's colour (dimmed while something is focused);
		// interconnections show only for the hovered/selected idea (thin, plain).
		const shown = Math.max(fade, this.selectedId ? 1 : 0);
		const branchAlpha = Math.min(0.95, (0.26 + Math.min(0.3, (this.settings?.edgeWidth ?? 1) * 0.08)) * (this.study ? this.tune.edgeWidth : 1));
		const posAttr = this.edgeLines.geometry.getAttribute("position") as THREE.BufferAttribute, colAttr = this.edgeLines.geometry.getAttribute("color") as THREE.BufferAttribute;
		const edgeColor = new THREE.Color(this.data.colors.edge), a = new THREE.Vector3(), b = new THREE.Vector3();
		this.edgeIdx.forEach(([from, to], e) => {
			const vis = this.nodeVisible[from]! && this.nodeVisible[to]!;
			a.set(pos[from * 3]!, pos[from * 3 + 1]!, pos[from * 3 + 2]!); b.set(pos[to * 3]!, pos[to * 3 + 1]!, pos[to * 3 + 2]!);
			posAttr.setXYZ(e * 2, a.x, a.y, a.z); posAttr.setXYZ(e * 2 + 1, b.x, b.y, b.z);
			const lit = !!focus && focus.has(from) && focus.has(to);
			if (this.edgeTree[e]) {
				// Study: edges are one quiet common colour; the nodes carry the subject colours.
				const c = this.study ? edgeColor : this.baseColor[from] ?? edgeColor;
				// Spokes (centre → topic) and first branches read strongest; deeper twigs fade a little.
				const depthFade = (this.layout.depth[from] ?? 1) >= 3 ? 0.7 : 1;
				const base = branchAlpha * depthFade;
				// With a selection, other subjects' branches hide; the selected node's own subject stays, dimmed.
				const sameSubject = this.study && this.selectedId !== null && this.clusterOf[from] !== null && this.clusterOf[from] === this.clusterOf[this.layout.indexOf(this.selectedId)];
				const branch = !vis ? 0 : lit ? base + (0.9 - base) * shown : this.selectedId ? (sameSubject ? base * 0.45 : 0) : base * (focus ? 1 - 0.75 * shown : 1);
				colAttr.setXYZW(e * 2, c.r, c.g, c.b, branch); colAttr.setXYZW(e * 2 + 1, c.r, c.g, c.b, branch);
				return;
			}
			// Explicit links keep the common edge colour, but stay faint at rest and light
			// up when either endpoint is hovered. Tree/auto edges keep their existing paint.
			const ids = this.layout.ids;
			const idA = ids[from] ?? "", idB = ids[to] ?? "";
			const isLink = this.linkEdgeKeys.has(idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`);
			const alpha = !vis ? 0
				: isLink ? 0
				: lit ? 0.85 * shown : 0;
			colAttr.setXYZW(e * 2, edgeColor.r, edgeColor.g, edgeColor.b, alpha); colAttr.setXYZW(e * 2 + 1, edgeColor.r, edgeColor.g, edgeColor.b, alpha);
		});
		posAttr.needsUpdate = true; colAttr.needsUpdate = true;
		this.drawLinks(edgeColor);
		this.updateRing();
	}

	/** Cross-subject links: short, faint, gently curved; only for the hovered or selected node's subject/topic. "same" solid, "related" dashed. Linked topics keep a tiny dot hint. */
	private drawLinks(color: THREE.Color): void {
		const pos = this.layout.pos, ids = this.layout.ids, active = [this.hoverIdx, this.selectedId ? this.layout.indexOf(this.selectedId) : -1];
		for (const o of this.linkObjs) { this.scene.remove(o); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
		this.linkObjs = [];
		if (!this.linkEdgeKeys.size) return;
		const segs = { same: [] as number[], related: [] as number[] }, dots: number[] = [];
		const seen = new Set<number>();
		const P = (i: number) => new THREE.Vector3(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!);
		this.edgeIdx.forEach(([from, to]) => {
			const idA = ids[from] ?? "", idB = ids[to] ?? "", key = idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
			if (!this.linkEdgeKeys.has(key) || !this.nodeVisible[from] || !this.nodeVisible[to]) return;
			for (const i of [from, to]) if (!seen.has(i)) { seen.add(i); dots.push(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!); }
			if (!linkEdgeVisible(this.layout.parent, from, to, active)) return;
			const a = P(from), b = P(to), mid = a.clone().lerp(b, 0.5), len = a.distanceTo(b);
			mid.y += len * 0.18;
			const out = this.linkEdgeRelations.get(key) === "related" ? segs.related : segs.same;
			let prev = a;
			for (let t = 1; t <= 10; t++) {
				const u = t / 10, w = (1 - u) * (1 - u), v = 2 * (1 - u) * u, z = u * u;
				const cur = new THREE.Vector3(a.x * w + mid.x * v + b.x * z, a.y * w + mid.y * v + b.y * z, a.z * w + mid.z * v + b.z * z);
				out.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z); prev = cur;
			}
		});
		const add = (arr: number[], dashed: boolean) => {
			if (!arr.length) return;
			const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
			const m = dashed ? new THREE.LineDashedMaterial({ color, transparent: true, opacity: 0.4, depthWrite: false, dashSize: 3, gapSize: 2 }) : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.4, depthWrite: false });
			const l = new THREE.LineSegments(g, m); if (dashed) l.computeLineDistances();
			l.frustumCulled = false; l.renderOrder = -1; this.scene.add(l); this.linkObjs.push(l);
		};
		add(segs.same, false); add(segs.related, true);
		if (dots.length) {
			const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(dots, 3));
			const d = new THREE.Points(g, new THREE.PointsMaterial({ color, size: 4, sizeAttenuation: false, transparent: true, opacity: 0.45, depthWrite: false }));
			d.frustumCulled = false; this.scene.add(d); this.linkObjs.push(d);
		}
	}

	private syncColors(): void {
		if (!this.nodeMesh || !this.data) return;
		const focus = this.focusSet, c = new THREE.Color(), hsl = { h: 0, s: 0, l: 0 };
		const strength = Math.max(this.hoverT, this.selectedId ? 1 : 0);
		const hasPicked = this.pickedIds.size > 0;
		this.real.forEach((li, k) => {
			c.copy(this.baseColor[li]!);
			if (focus && !focus.has(li)) {
				// A selection fades everything else far more than a passing hover.
				const fadeL = this.selectedId ? 0.6 : 0.18;
				c.getHSL(hsl); c.setHSL(hsl.h, hsl.s * (1 - 0.85 * strength), hsl.l * (1 - fadeL * strength));
			}
			if (hasPicked) {
				const chosen = this.pickedIds.has(this.layout.ids[li] ?? "");
				c.getHSL(hsl);
				c.setHSL(hsl.h, chosen ? Math.min(1, hsl.s + 0.12) : hsl.s * 0.55, chosen ? Math.min(1, hsl.l + 0.12) : hsl.l * 0.45);
			}
			c.multiplyScalar(provenanceDim(this.coverage.get(this.layout.ids[li] ?? "")));
			this.nodeMesh!.setColorAt(k, c);
		});
		if (this.nodeMesh.instanceColor) this.nodeMesh.instanceColor.needsUpdate = true;
		if (this.glowPoints) {
			const gc = this.glowPoints.geometry.getAttribute("color") as THREE.BufferAttribute;
			this.real.forEach((li, k) => { const b = this.baseColor[li]!; gc.setXYZ(k, b.r, b.g, b.b); });
			gc.needsUpdate = true;
		}
		this.ring.material instanceof THREE.MeshBasicMaterial && this.ring.material.color.set(this.data.colors.hoverText);
		this.halo.material instanceof THREE.MeshBasicMaterial && this.halo.material.color.set(this.data.colors.hoverText);
	}

	private updateRing(): void {
		// The centre's halo always faces the camera.
		const root = this.layout.kind.indexOf(NODE_ROOT);
		this.halo.visible = root >= 0 && this.showCentre;
		if (root >= 0) {
			this.halo.position.set(this.layout.pos[root * 3]!, this.layout.pos[root * 3 + 1]!, this.layout.pos[root * 3 + 2]!);
			this.halo.scale.setScalar(this.radiusOf(root)); this.halo.quaternion.copy(this.camera.quaternion);
		}
		const i = this.selectedId ? this.layout.indexOf(this.selectedId) : -1;
		if (i < 0 || !this.nodeVisible[i]) { this.ring.visible = false; return; }
		this.ring.visible = true;
		const r = this.radiusOf(i);
		this.ring.position.set(this.layout.pos[i * 3]!, this.layout.pos[i * 3 + 1]!, this.layout.pos[i * 3 + 2]!);
		this.ring.scale.setScalar(r); this.ring.quaternion.copy(this.camera.quaternion);
	}

	private syncScreen(): void {
		const rect = this.canvas.getBoundingClientRect(), w = rect.width, h = rect.height;
		const v = new THREE.Vector3(), pxPerWorld = (h / 2) / Math.tan((FOV * Math.PI) / 360);
		this.camera.updateMatrixWorld();
		this.screen = this.real.map((li) => {
			v.set(this.layout.pos[li * 3]!, this.layout.pos[li * 3 + 1]!, this.layout.pos[li * 3 + 2]!);
			const dist = v.distanceTo(this.camera.position);
			v.project(this.camera);
			const inView = v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.05 && Math.abs(v.y) <= 1.05;
			return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, r: (this.radiusOf(li) * pxPerWorld) / Math.max(dist, 1), depth: dist, visible: inView && this.nodeVisible[li]! };
		});
	}

	private syncLabels(): void {
		const rect = this.canvas.getBoundingClientRect();
		const font = this.data?.fontFamily ?? "system-ui, sans-serif", color = this.data?.colors.label ?? "#888", strong = this.data?.colors.hoverText ?? "#fff";
		const target = this.controls.target, camDist = this.camera.position.distanceTo(target);
		// 1 at fit, larger when zoomed in. The shared "labels once zoomed" setting (default 0.5) shifts how early they appear.
		const zoomIn = (this.fitDist / Math.max(camDist, 1)) * (0.5 / Math.max(this.settings?.labelZoom ?? 0.5, 0.05)) * (this.study ? this.tune.labels : 1);
		const labelPx = Math.max(10, Math.min(15, 11 + (this.settings?.labelSize ?? 3) * 0.4));
		const cands: LabelCandidate[] = [], must = new Set<number>();
		if (this.hoverIdx >= 0) must.add(this.hoverIdx);
		const sel = this.selectedId ? this.layout.indexOf(this.selectedId) : -1; if (sel >= 0) must.add(sel);
		if (this.focusSet) for (const i of this.focusSet) if (!isImp(this.layout.ids[i]!)) must.add(i);
		// The centre and every topic hub are always named: they are the tree's structure.
		const structural = new Set<number>();
		for (const li of this.real) if (this.layout.kind[li] === NODE_HUB || this.layout.kind[li] === NODE_ROOT) { if (!this.study) must.add(li); structural.add(li); }
		const order = this.real.map((li, k) => ({ li, k })).filter(({ k }) => this.screen[k]?.visible).sort((a, b) => this.screen[a.k]!.depth - this.screen[b.k]!.depth);
		// A handful of the nearest names at fit; the rest fade in as you move closer (Obsidian-style).
		const baseCount = Math.round(8 + (MAX_NODE_LABELS - 8) * Math.min(1, Math.max(0, (zoomIn - 1) / 1.3)));
		let near = 0;
		const shortText = new Map<number, string>();
		for (const { li, k } of order) {
			const forced = must.has(li); const s = this.screen[k]!;
			// Study: subjects always; topics once you zoom in (or hover their subject); ideas only up close (or in focus).
			// Study: names stay out of the way: only what you point at, then subjects as you zoom in a little, topics
			// closer, ideas only up close. The centre is named only when pointed at.
			// Names appear by how close each node is to you, so zooming into a subject names its topics, then its ideas.
			if (this.study && !forced) {
				const kind = this.layout.kind[li], depth = this.layout.depth[li] ?? 3;
				if (kind === NODE_ROOT) continue;
				const reach = this.fitDist * this.tune.labels;
				if (kind === NODE_HUB ? !this.tune.subjectNames && s.depth > reach * 0.95 : depth <= 2 ? s.depth > reach * 0.72 : s.depth > reach * 0.5) continue;
			}
			if (!forced && near >= baseCount) continue;
			const rawText = this.labels[li] ?? "";
			// Round 5: shorter names in Study so a zoomed-in subject's topics and ideas fit without collisions.
			const limit = this.study ? (structural.has(li) ? 24 : 18) : 48;
			const text = rawText.length > limit ? `${rawText.slice(0, limit - 1)}…` : rawText;
			if (!text) continue;
			shortText.set(li, text);
			if (!forced) near++;
			const wpx = Math.min(180, text.length * labelPx * 0.56 + 8);
			cands.push({ id: String(li), x: s.x, y: s.y + s.r + 4 + labelPx / 2, w: wpx, h: labelPx + 3, priority: forced ? 1e6 - s.depth : 1000 - s.depth * 0.5 });
		}
		const placed = placeLabels(cands, MAX_NODE_LABELS + must.size);
		this.fillPool(this.labelPool, placed.length);
		const hubLabels: Array<{ p: LabelCandidate; li: number }> = [];
		placed.forEach((p, i) => {
			const el = this.labelPool[i]!, li = Number(p.id), forced = must.has(li), hub = structural.has(li);
			const g = this.clusterOf[li];
			el.textContent = shortText.get(li) ?? this.labels[li] ?? "";
			Object.assign(el.style, { display: "block", left: `${p.x}px`, top: `${p.y - (labelPx + 3) / 2}px`, maxWidth: hub ? "220px" : "180px", fontFamily: font, fontSize: `${this.study ? (hub ? labelPx : labelPx - 1) : hub ? labelPx + 2 : labelPx}px`, fontWeight: forced && !this.study ? "600" : "500",
				color: hub && g && this.data ? `hsl(${this.hueOf(g)} ${this.study ? 18 : 62}% ${this.data.colors.clusterLightness.label}%)` : forced ? strong : color,
				opacity: String(provenanceDim(this.coverage.get(this.layout.ids[li] ?? ""), true) * (forced ? 1 : Math.min(0.92, 0.5 + 0.5 * Math.min(1, 1.4 / Math.max(this.screen[this.instanceOf[li]!]?.depth ?? 1, 1) * this.fitDist * 0.5)))) });
			// Study hubs are subjects: give their labels the same click path as the node.
			if (this.study && this.layout.kind[li] === NODE_HUB) hubLabels.push({ p, li });
		});
		this.fillLabelHits(hubLabels.length);
		hubLabels.forEach(({ p, li }, k) => {
			const el = this.labelHits[k]!;
			el.dataset.hub = String(li);
			Object.assign(el.style, {
				display: "block", left: `${p.x - p.w / 2}px`, top: `${p.y - p.h / 2}px`,
				width: `${p.w}px`, height: `${p.h}px`,
			});
		});
		void rect;
	}

	private fillPool(pool: HTMLDivElement[], used: number): void {
		while (pool.length < used) {
			const el = document.createElement("div");
			Object.assign(el.style, { position: "absolute", transform: "translateX(-50%)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "center", pointerEvents: "none", userSelect: "none", lineHeight: "1.25", textShadow: "0 0 3px var(--background, #000), 0 0 3px var(--background, #000), 0 0 6px var(--background, #000)" });
			this.overlay.appendChild(el); pool.push(el);
		}
		pool.forEach((el, i) => { if (i >= used) el.style.display = "none"; });
	}

	/**
	 * Transparent buttons over subject hub label rects. The label overlay itself is
	 * pointer-events:none, so without these a label click lands on empty canvas and clears
	 * the focus. Each button carries its hub index and runs the SAME activateNode/openNode
	 * path as a hub click: it can never clear focus or select an idea.
	 */
	private fillLabelHits(used: number): void {
		while (this.labelHits.length < used) {
			const el = document.createElement("button");
			el.type = "button";
			el.tabIndex = -1;
			el.setAttribute("data-testid", "graph-label-hit");
			Object.assign(el.style, {
				position: "absolute", transform: "translateX(-50%)", pointerEvents: "auto",
				background: "transparent", border: "none", padding: "0", margin: "0",
				cursor: "pointer", userSelect: "none", whiteSpace: "nowrap", overflow: "hidden",
			});
			el.addEventListener("pointerenter", () => {
				const hub = el.dataset.hub;
				if (hub !== undefined) this.setHover(Number(hub));
			});
			el.addEventListener("pointerleave", () => this.setHover(-1));
			el.addEventListener("pointerup", (e) => {
				if (e.button !== 0) return;
				const hub = el.dataset.hub;
				if (hub === undefined) return;
				this.down = null; // a label click is not a canvas drag
				this.activateNode(Number(hub));
			});
			el.addEventListener("dblclick", (e) => {
				const hub = el.dataset.hub;
				if (hub === undefined) return;
				e.preventDefault();
				this.openNode(Number(hub));
			});
			this.overlay.appendChild(el); this.labelHits.push(el);
		}
		this.labelHits.forEach((el, i) => { if (i >= used) el.style.display = "none"; });
	}

	// ── Camera ───────────────────────────────────────────────────────────────────

	/** Bounds of the currently visible subject hubs (never ideas/topics). A subject whose group has no
	 *  topics/ideas yet still has a hub and a label, so it is included too. Empty → origin, radius 0. */
	private subjectViewBounds(): ClusterBounds {
		const hubs = this.real.filter((li) => this.layout.kind[li] === NODE_HUB && (this.nodeVisible[li] || !this.children[li]?.length));
		return subjectBounds(hubs.map((li) => ({
			x: this.layout.pos[li * 3]!, y: this.layout.pos[li * 3 + 1]!, z: this.layout.pos[li * 3 + 2]!, radius: this.radiusOf(li),
		})));
	}

	private fitTarget(): { pos: THREE.Vector3; target: THREE.Vector3; dist: number } {
		// Frame everything that is visible (the centre included when shown).
		const shown = this.real.filter((li) => this.nodeVisible[li] && (this.showCentre || this.layout.kind[li] !== NODE_ROOT));
		const nodes = shown.map((li) => ({ x: this.layout.pos[li * 3]!, y: this.layout.pos[li * 3 + 1]!, z: this.layout.pos[li * 3 + 2]! }));
		const rect = this.canvas.getBoundingClientRect();
		const aspect = rect.width / Math.max(rect.height, 1);
		// The viewing direction must be known before fitting: Study frames the projection on the
		// camera's image plane, while Home still fits the same 3D bounding sphere as before.
		const dir = this.camera.position.clone().sub(this.controls.target);
		if (dir.lengthSq() < 1e-6) dir.set(0.35, 0.25, 1);
		// Study: the subjects ring the centre, so a fresh view looks down onto that ring. A saved
		// camera (including one kept through a stale re-fit) keeps the learner's viewing direction.
		if (this.study && !this.savedCamera) dir.set(0.22, 1, 0.42);
		dir.normalize();

		let target: THREE.Vector3, dist: number;
		if (this.study) {
			const f = projectedFit(nodes, [dir.x, dir.y, dir.z], [this.camera.up.x, this.camera.up.y, this.camera.up.z], FOV, aspect, STUDY_FIT_MARGIN_PROJECTED);
			target = new THREE.Vector3(...f.target);
			dist = f.dist;
			// Conservative fog radius from the fit distance: the projected frame may sit closer
			// than the old bounding sphere, so never fog out a node near the viewport edge.
			this.fogRadius = dist * Math.tan((FOV * Math.PI) / 360);
		} else {
			const f = fitTargetFrame({
				study: false,
				// A later fit (Fit button, focus, centre toggle) frames the whole graph again.
				firstView: this.firstView && !this.interacted,
				nodes,
				subjects: this.subjectViewBounds(),
				fovDegrees: FOV,
				aspect,
			});
			target = new THREE.Vector3(...f.target);
			dist = f.dist;
			this.fogRadius = f.radius;
		}
		return { pos: target.clone().add(dir.clone().multiplyScalar(dist)), target, dist };
	}
	private fitNow(): void {
		const f = this.fitTarget(); this.fitDist = f.dist;
		this.camera.position.copy(f.pos); this.controls.target.copy(f.target); this.controls.maxDistance = f.dist * 5; this.controls.update();
	}
	/** One glide builder for fit / focus / restore. Reads the LIVE camera at call time so an
	 *  interruption starts from where the camera actually is; the frame loop emits the camera when it ends. */
	private startTween(pos: THREE.Vector3, target: THREE.Vector3, dur = MOTION_MS): void {
		if (this.reducedMotion) {
			this.camera.position.copy(pos); this.controls.target.copy(target);
			this.controls.update(); this.emitCamera(); return;
		}
		const g = startGlide(
			vec3Tuple(this.camera.position), vec3Tuple(this.controls.target),
			vec3Tuple(pos), vec3Tuple(target),
			performance.now(), dur,
		);
		this.tween = {
			start: g.start, durationMs: g.durationMs,
			fromPos: new THREE.Vector3(...g.fromPos), toPos: new THREE.Vector3(...g.toPos),
			fromTarget: new THREE.Vector3(...g.fromTarget), toTarget: new THREE.Vector3(...g.toTarget),
		};
		this.kick();
	}
	private tweenToFit(): void {
		const f = this.fitTarget(); this.fitDist = f.dist; this.controls.maxDistance = f.dist * 5;
		this.startTween(f.pos, f.target);
	}
	/** Glide the orbit centre onto one node (keeping the viewing direction), a little closer in. */
	private centreOn(i: number): void {
		const target = new THREE.Vector3(this.layout.pos[i * 3]!, this.layout.pos[i * 3 + 1]!, this.layout.pos[i * 3 + 2]!);
		const offset = this.camera.position.clone().sub(this.controls.target);
		const dist = Math.min(offset.length(), this.fitDist * 0.62);
		if (offset.lengthSq() < 1e-6) offset.set(0.35, 0.25, 1);
		const pos = target.clone().add(offset.normalize().multiplyScalar(dist));
		this.interacted = true;
		this.startTween(pos, target);
	}
	/** Half the Study info card's width, capped for narrow viewports. */
	private infoCardShiftPx(viewportWidth: number): number {
		return Math.min(INFO_CARD_WIDTH_PX, Math.max(0, viewportWidth - 24)) / 2;
	}
	/**
	 * Click-to-focus: frame the selected neighbourhood's bounding sphere at a fill fraction chosen
	 * by kind — subject 70%, topic 60%, idea 50% of the viewport height. On top of that, a
	 * kind-specific fit-fraction floor keeps a tiny subject/topic from filling the screen:
	 * subject/root 0.45, topic 0.30, idea 0.20 of the whole-graph fit distance. Only the dolly
	 * distance and the orbit target change, never the viewing direction.
	 */
	private focusOnNode(i: number, card: boolean): void {
		const L = this.layout;
		const group = focusGroup({ layout: L, children: this.children, adjacency: this.adjacency, topicIds: this.topicIds, focus: i, study: this.study });
		const shown = (group.length ? group : [i]).filter((k) => this.nodeVisible[k] !== false);
		const pts = shown.length ? shown : [i];
		const b = clusterBounds(pts.map((k) => ({
			x: L.pos[k * 3]!, y: L.pos[k * 3 + 1]!, z: L.pos[k * 3 + 2]!, radius: this.radiusOf(k),
		})));
		const kind = (L.kind[i] === NODE_HUB || L.kind[i] === NODE_ROOT) ? "subject" : this.topicIds.has(L.ids[i]!) ? "topic" : "idea";
		const framed = focusDistance(kind, b.radius, this.fitDist);
		const maxRadius = Math.max(0, ...pts.map((k) => this.radiusOf(k)));
		// Stay outside the cluster (and its largest node) even for a tiny, isolated focus group.
		const minDist = Math.max(this.controls.minDistance, b.radius + 2, maxRadius * 2 + 2);
		const dist = Math.max(framed, minDist);
		if (dist > this.controls.maxDistance) this.controls.maxDistance = dist * 1.1;
		const target = new THREE.Vector3(b.cx, b.cy, b.cz);
		const offset = this.camera.position.clone().sub(this.controls.target);
		if (offset.lengthSq() < 1e-6) offset.set(0.35, 0.25, 1);
		offset.normalize();
		if (card) {
			const rect = this.canvas.getBoundingClientRect();
			// The card sits on the LEFT: move the orbit target left in world units so the cluster
			// appears shifted right by half the card width on screen, clear of the card.
			const world = screenPixelsToWorld(this.infoCardShiftPx(rect.width), dist, FOV, rect.height);
			const right = new THREE.Vector3().crossVectors(this.camera.up, offset).normalize();
			target.addScaledVector(right, -world);
		}
		const pos = target.clone().addScaledVector(offset, dist);
		this.interacted = true;
		this.startTween(pos, target);
	}
	/** Escape: glide back to the camera captured when this selection began. */
	private restoreSelectionCamera(): void {
		const prev = this.selectionCamera;
		if (!prev) return;
		this.selectionCamera = null;
		this.interacted = true;
		this.startTween(prev.position, prev.target);
	}
	private emitCamera(): void {
		const p = this.camera.position, t = this.controls.target;
		this.callbacks.onCamera3D?.({ position: [p.x, p.y, p.z], target: [t.x, t.y, t.z] });
	}

	private resize(): void {
		const rect = this.canvas.getBoundingClientRect(); if (!rect.width || !rect.height) return;
		this.applyPixelRatio();
		this.renderer.setSize(rect.width, rect.height, false);
		this.camera.aspect = rect.width / rect.height; this.camera.updateProjectionMatrix();
		this.screenDirty = this.labelsDirty = true; this.kick();
	}

	// ── Pointer / keyboard ───────────────────────────────────────────────────────

	private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
		const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top };
	}
	private pick(x: number, y: number): number {
		if (this.screenDirty) { this.syncScreen(); this.screenDirty = false; }
		const k = pickNearest3D(this.screen, x, y);
		return k < 0 ? -1 : this.real[k]!;
	}
	private setHover(layoutIdx: number): void {
		if (layoutIdx === this.hoverIdx) return;
		this.hoverFrom = this.hoverT; this.hoverIdx = layoutIdx; this.hoverTarget = layoutIdx >= 0 ? 1 : 0; this.hoverStarted = performance.now();
		this.focusFor(); this.canvas.style.cursor = layoutIdx >= 0 ? "pointer" : "grab";
		this.colorsDirty = this.geometryDirty = this.labelsDirty = true; this.kick();
	}
	private onPointerDown(e: PointerEvent): void {
		this.down = { ...this.local(e), t: performance.now(), button: e.button }; this.interacted = true; this.canvas.focus({ preventScroll: true });
	}
	/** Only a real drag (left button held, >5px) pauses rotation; hover/move never does. */
	private onPointerMove(e: PointerEvent): void {
		const d = this.down;
		if (d && (e.buttons & 1)) {
			const { x, y } = this.local(e);
			if (!this.dragging && Math.hypot(x - d.x, y - d.y) > 5) {
				this.dragging = true;
				this.rotationState = rotationReducer(this.rotationState, { type: "drag-start" }, performance.now());
				if (this.resumeTimer !== null) { clearTimeout(this.resumeTimer); this.resumeTimer = null; }
			}
			return;
		}
		if (!d && !e.buttons) {
			const { x, y } = this.local(e);
			this.pendingHover = { x, y };
			this.interacted = true;
			this.kick(); // one pick per frame, never one per pointer event
		}
	}
	/** Ends an armed drag wherever it ends (canvas, window, or cancel): resume timer starts now. */
	private endDrag(): void {
		this.down = null;
		if (!this.dragging) return;
		this.dragging = false;
		this.rotationState = rotationReducer(this.rotationState, { type: "drag-end" }, performance.now());
	}
	private onPointerUp(e: PointerEvent): void {
		const d = this.down; this.endDrag(); if (!d || d.button !== 0) return;
		const { x, y } = this.local(e);
		if (Math.hypot(x - d.x, y - d.y) > 5 || performance.now() - d.t > 600) return; // a drag, not a click
		const i = this.pick(x, y);
		// Clicking empty space clears the selection and focus; the camera glides back to where this
		// episode began (Escape does the same). Resetting focusedId means the next click focuses again.
		if (i < 0) {
			this.callbacks.onStageClick();
			this.applySelected(null);
			this.restoreSelectionCamera();
			this.focusedId = null;
			return;
		}
		this.activateNode(i);
	}

	/** Double-click on a node or a subject label opens straight away. The 350ms guard stops a
	 *  second pointerup (or the canvas dblclick after it) from opening the same node twice. */
	private openNode(i: number): void {
		if (!this.callbacks.onOpen) return;
		if (performance.now() - this.lastOpenAt < 350) return;
		if (i < 0 || this.layout.kind[i] === NODE_ROOT) return;
		this.lastOpenAt = performance.now();
		this.callbacks.onOpen?.(this.layout.ids[i]!, this.layout.kind[i] === NODE_HUB ? this.layout.group[i]! : null);
	}

	/** The ONE activation path for a resolved node index: canvas clicks and subject hub-label
	 *  hits both come here, so a label click frames/opens its hub exactly like a node click and
	 *  can never fall through to empty space (which would clear focus) or select an idea. */
	private activateNode(i: number): void {
		const kind = this.layout.kind[i];
		const isHub = kind === NODE_HUB;
		const isTopic = this.topicIds.has(this.layout.ids[i]!);
		// Subjects and topics: the first click frames the cluster, a second click of the same,
		// still-focused node opens it (double-click always opens, via openNode). Ideas keep the
		// ordinary select/focus behaviour; the centre never opens.
		if (kind !== NODE_ROOT && (isHub || isTopic)) {
			const canonicalId = isHub ? this.layout.group[i]! : this.layout.ids[i]!;
			if (subjectActivation(this.focusedId, canonicalId, false) === "open") {
				this.focusedId = null;
				this.lastOpenAt = performance.now();
				this.callbacks.onOpen?.(this.layout.ids[i]!, isHub ? this.layout.group[i]! : null);
				return;
			}
			// Still focused: the next click of this same node opens it. Escape / empty-space clears this.
			this.focusedId = canonicalId;
			// Keep the overview's subject focus in lockstep: only a hub focus leaves a subject framed.
			// onHub below reports the subject id; any topic focus clears it.
			if (!isHub) this.callbacks.onFocusChange?.(null);
		}
		// Remember where the camera was when this selection episode began (one step back for Escape).
		if (!this.selectedId) this.selectionCamera = { position: this.camera.position.clone(), target: this.controls.target.clone() };
		this.applySelected(this.layout.ids[i]!);
		const card = kind !== NODE_ROOT; // subject/topic/idea always gets an info card
		this.focusOnNode(i, card);
		// The centre and topic hubs are structure, not ideas: they focus their branch but open no card.
		if (isHub && this.callbacks.onHub) { this.callbacks.onHub(this.layout.group[i]!); return; }
		if (kind === NODE_HUB || kind === NODE_ROOT) { this.callbacks.onStageClick(); return; }
		// The card anchors where the idea is gliding to: right of centre, clear of the card itself.
		const k = this.instanceOf[i]!, s = this.screen[k], rect = this.canvas.getBoundingClientRect();
		this.callbacks.onSelect(this.selectedId!, { x: rect.width / 2 + (card ? this.infoCardShiftPx(rect.width) : 0), y: rect.height / 2 + (s?.r ?? 8) });
	}
	private onContextMenu(e: MouseEvent): void {
		e.preventDefault();
		const { x, y } = this.local(e), i = this.pick(x, y);
		const idea = i >= 0 && this.layout.kind[i] !== NODE_HUB && this.layout.kind[i] !== NODE_ROOT;
		this.callbacks.onContext(idea ? this.layout.ids[i]! : null, { x, y });
	}
	private onKey(e: KeyboardEvent): void {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const step = 0.12, off = this.camera.position.clone().sub(this.controls.target), sph = new THREE.Spherical().setFromVector3(off);
		let handled = true;
		switch (e.key) {
			case "ArrowLeft": sph.theta -= step; break;
			case "ArrowRight": sph.theta += step; break;
			case "ArrowUp": sph.phi = Math.max(0.1, sph.phi - step); break;
			case "ArrowDown": sph.phi = Math.min(Math.PI - 0.1, sph.phi + step); break;
			case "+": case "=": sph.radius = Math.max(this.controls.minDistance, sph.radius * 0.85); break;
			case "-": case "_": sph.radius = Math.min(this.controls.maxDistance, sph.radius * 1.18); break;
			case "f": case "F": case "Home": this.fit(); e.preventDefault(); return;
			case "Escape": {
				if (!this.selectedId && !this.selectionCamera) return;
				e.preventDefault();
				this.callbacks.onStageClick();
				this.applySelected(null);
				this.restoreSelectionCamera();
				this.focusedId = null;
				return;
			}
			default: handled = false;
		}
		if (!handled) return;
		e.preventDefault(); this.interacted = true; this.tween = null;
		this.callbacks.onCameraMove({ k: 1, x: 0, y: 0 });
		this.camera.position.copy(this.controls.target).add(new THREE.Vector3().setFromSpherical(sph)); this.controls.update(); this.emitCamera(); this.kick();
	}

	// ── Loop ─────────────────────────────────────────────────────────────────────

	// On mains power the graph keeps animating while the window is hidden/unfocused (owner ask): browsers stop rAF
	// in hidden pages, so a ~30 fps timer drives frames then. On battery it pauses and resumes on visibilitychange.
	private rafIsTimer = false;
	private kick(): void {
		if (this.raf !== null || this.destroyed) return;
		this.rafIsTimer = document.hidden;
		this.raf = this.rafIsTimer ? window.setTimeout(() => this.frame(performance.now()), 33) : requestAnimationFrame((t) => this.frame(t));
	}
	private cancelFrame(): void {
		if (this.raf === null) return;
		if (this.rafIsTimer) clearTimeout(this.raf); else cancelAnimationFrame(this.raf);
		this.raf = null;
	}

	private frame(now: number): void {
		this.raf = null; if (this.destroyed) return;
		if (document.hidden && this.powerState === "battery") return; // resumes on visibilitychange
		let again = false;
		// Hover picking is the only pointer-driven raycast; coalesce a burst of
		// pointermoves into this one frame so the cost scales with frames, not events.
		if (this.pendingHover) {
			const { x, y } = this.pendingHover;
			this.pendingHover = null;
			this.setHover(this.pick(x, y));
		}

		// Centre toggle (T112): re-place the layout and re-frame the camera in the SAME frame. Waiting for
		// layout.settled made the camera jump after the nodes had already moved; now both glide together.
		// Fit before tick() so the target uses the alpha ≥ 0.7 set by setCentred(), then tick the layout
		// and evaluate this same glide below — node motion and camera motion render together.
		if (this.refitForce && this.layout.count) { this.refitForce = false; this.tweenToFit(); again = true; }
		const layoutMoving = this.layout.tick(this.layout.count > 400 ? 2 : 3);
		if (layoutMoving) { this.geometryDirty = this.screenDirty = this.labelsDirty = true; again = true; }
		if (!layoutMoving && this.refitOnSettle) {
			this.refitOnSettle = false;
			if (!this.interacted && this.layout.count) {
				this.tweenToFit(); // first-view flag is still set, so this keeps the same Study screen-space framing
				this.firstView = false; // the settle re-fit is the last first-view framing
				again = true;
			}
		}

		if (this.tween) {
			const glide = glideTuples(this.tween);
			const p = glideProgress(glide, now);
			this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, p);
			this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, p);
			this.controls.update(); this.screenDirty = this.labelsDirty = true; again = true;
			if (glideDone(glide, now)) { this.tween = null; this.emitCamera(); }
		}

		if (this.hoverT !== this.hoverTarget) {
			const t = Math.min(1, (now - this.hoverStarted) / HOVER_FADE_MS);
			this.hoverT = this.reducedMotion ? this.hoverTarget : this.hoverFrom + (this.hoverTarget - this.hoverFrom) * t;
			this.colorsDirty = this.geometryDirty = true; if (t < 1) again = true; else this.hoverT = this.hoverTarget;
		}

		// T144: idle rotation is paused ONLY by a real drag (or lock/battery/reduced motion).
		// Hover, wheel and click-to-focus leave the rotation state untouched; the glide itself is
		// held off locally by `!this.tween` so it cannot fight the camera tween. OrbitControls
		// already orbits around the current controls.target, so focus keeps the new centre.
		const out = rotationOutput(this.rotationState, now);
		this.controls.autoRotate = out.autoRotate && !this.tween && !this.destroyed;
		this.controls.autoRotateSpeed = out.speed;
		if (out.resumeAt !== null && out.resumeAt > now && !this.rotationState.dragging && !this.rotationState.locked && !this.rotationState.battery && !this.rotationState.reducedMotion && this.resumeTimer === null) {
			this.resumeTimer = setTimeout(() => { this.resumeTimer = null; this.kick(); }, Math.max(50, out.resumeAt - now + 20));
		}
		if (out.autoRotate && now - this.lastFrame < 30) { this.kick(); return; } // ~30 fps while only rotating
		this.lastFrame = now;
		if (this.controls.update()) again = true; // damping inertia / autorotate
		if (out.autoRotate || this.dragging) again = true;

		if (this.colorsDirty) { this.syncColors(); this.colorsDirty = false; }
		if (this.geometryDirty) { this.syncGeometry(); this.geometryDirty = false; }
		if (this.screenDirty) { this.syncScreen(); this.screenDirty = false; this.labelsDirty = true; }
		this.updateRing();
		if (this.scene.fog instanceof THREE.Fog) {
			const d = this.camera.position.distanceTo(this.controls.target), R = this.fogRadius;
			this.scene.fog.near = Math.max(1, d - R * 0.5); this.scene.fog.far = d + R * 1.9;
		}
		this.renderer.render(this.scene, this.camera);
		if (this.labelsDirty) { this.syncLabels(); this.labelsDirty = false; }
		if (again) this.kick();
	}
}
