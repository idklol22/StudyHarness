/**
 * Pure tests for the 2D subject map camera math (components/study/subject-map-zoom.ts).
 * No DOM, no canvas, no React: just the camera values the component applies to
 * force-graph via `zoom`/`centerAt`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ZOOM_MAX } from "../components/pan-zoom.ts";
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
} from "../components/study/subject-map-zoom.ts";

const size: MapSize = { w: 1000, h: 800 };
const camera: MapCamera = { zoom: 1, centerX: 40, centerY: -15 };
const focus: MapPoint = { x: 720, y: 240 }; // deliberately off-centre

/** graph = centre + (screen - size/2) / zoom (the forward transform). */
function graphAt(c: MapCamera, p: MapPoint, s: MapSize): MapPoint {
	return { x: c.centerX + (p.x - s.w / 2) / c.zoom, y: c.centerY + (p.y - s.h / 2) / c.zoom };
}

/** screen = size/2 + (graph - centre) * zoom (the inverse transform). */
function screenAt(c: MapCamera, p: MapPoint, s: MapSize): MapPoint {
	return { x: s.w / 2 + (p.x - c.centerX) * c.zoom, y: s.h / 2 + (p.y - c.centerY) * c.zoom };
}

function close(actual: number, expected: number, epsilon = 1e-9): void {
	assert.ok(Math.abs(actual - expected) < epsilon, `${actual} !== ${expected}`);
}

describe("zoomAtPoint — anchoring", () => {
	it("keeps the graph point under the cursor fixed (forward and inverse agree)", () => {
		for (const factor of [1.25, 0.8, 2, 0.5, 3.7]) {
			const before = graphAt(camera, focus, size);
			const after = zoomAtPoint(camera, factor, focus, size, MAP_ZOOM_MIN);
			const deferred = graphAt(after, focus, size);
			close(deferred.x, before.x);
			close(deferred.y, before.y);
			// And the inverse transform must land back on the same screen point.
			const screen = screenAt(after, before, size);
			close(screen.x, focus.x);
			close(screen.y, focus.y);
			close(after.zoom, camera.zoom * factor);
		}
	});

	it("anchors from an off-origin viewport centre, not from (0,0)", () => {
		const c: MapCamera = { zoom: 2, centerX: 123, centerY: -77 };
		const p: MapPoint = { x: 900, y: 100 };
		const before = graphAt(c, p, size);
		const after = zoomAtPoint(c, 1.5, p, size, MAP_ZOOM_MIN);
		close(graphAt(after, p, size).x, before.x);
		close(graphAt(after, p, size).y, before.y);
		// A naive centre-based zoom would leave the centre untouched; anchoring must move it.
		assert.notEqual(after.centerX, c.centerX);
		assert.notEqual(after.centerY, c.centerY);
	});

	it("moves the centre toward a point left/above centre", () => {
		const p: MapPoint = { x: 100, y: 100 };
		const after = zoomAtPoint(camera, 2, p, size, MAP_ZOOM_MIN);
		assert.ok(after.centerX < camera.centerX, "left-side focus pulls the centre left");
		assert.ok(after.centerY < camera.centerY, "top-side focus pulls the centre up");
	});
});

describe("zoomAtPoint — clamps and invalid input", () => {
	it("returns the same object for factor 1", () => {
		const same = zoomAtPoint(camera, 1, focus, size, MAP_ZOOM_MIN);
		assert.equal(same, camera);
	});

	it("clamps to the floor and to ZOOM_MAX", () => {
		const floored = zoomAtPoint(camera, 0.0001, focus, size, MAP_ZOOM_MIN);
		close(floored.zoom, MAP_ZOOM_MIN);
		const ceiling = 2;
		const capped = zoomAtPoint(camera, 100, focus, size, MAP_ZOOM_MIN, ceiling);
		close(capped.zoom, ceiling);
		close(zoomAtPoint(camera, 100, focus, size, MAP_ZOOM_MIN).zoom, ZOOM_MAX);
	});

	it("returns the same object when the clamp is a no-op", () => {
		const atFloor: MapCamera = { zoom: MAP_ZOOM_MIN, centerX: 0, centerY: 0 };
		assert.equal(zoomAtPoint(atFloor, 0.5, focus, size, MAP_ZOOM_MIN), atFloor);
		const atCeiling: MapCamera = { zoom: ZOOM_MAX, centerX: 0, centerY: 0 };
		assert.equal(zoomAtPoint(atCeiling, 5, focus, size, MAP_ZOOM_MIN), atCeiling);
	});

	it("returns the input camera for NaN/zero-size/non-positive-factor input", () => {
		assert.equal(zoomAtPoint(camera, Number.NaN, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 0, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, -2, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, focus, { w: 0, h: 800 }, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, focus, { w: 1000, h: 0 }, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint(camera, 2, { x: Number.NaN, y: 0 }, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomAtPoint({ zoom: 0, centerX: 0, centerY: 0 }, 2, focus, size, MAP_ZOOM_MIN).zoom, 0);
		assert.equal(zoomAtPoint(camera, 2, focus, size, Number.NaN), camera);
	});
});

describe("zoomByPinch", () => {
	it("doubles zoom when the distance doubles, anchored at the midpoint", () => {
		const mid: MapPoint = { x: 300, y: 600 };
		const before = graphAt(camera, mid, size);
		const after = zoomByPinch(camera, 100, 200, mid, size, MAP_ZOOM_MIN);
		close(after.zoom, camera.zoom * 2);
		close(graphAt(after, mid, size).x, before.x);
		close(graphAt(after, mid, size).y, before.y);
	});

	it("shrinks zoom when the distance shrinks", () => {
		const after = zoomByPinch(camera, 200, 100, focus, size, MAP_ZOOM_MIN);
		close(after.zoom, camera.zoom / 2);
	});

	it("is a no-op for degenerate or invalid distances", () => {
		assert.equal(zoomByPinch(camera, 0, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, 100, 0, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, -1, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, Number.NaN, 100, focus, size, MAP_ZOOM_MIN), camera);
		assert.equal(zoomByPinch(camera, 100, 100, focus, size, MAP_ZOOM_MIN), camera); // same distance -> factor 1
	});

	it("respects the clamp", () => {
		close(zoomByPinch(camera, 10, 10000, focus, size, MAP_ZOOM_MIN).zoom, ZOOM_MAX);
		close(zoomByPinch(camera, 10000, 10, focus, size, MAP_ZOOM_MIN).zoom, MAP_ZOOM_MIN);
	});
});

describe("wheelFactor", () => {
	it("treats deltaMode 0 as pixels", () => {
		close(wheelFactor(100, 0, 800), Math.exp(-100 * 0.002));
		close(wheelFactor(-100, 0, 800), Math.exp(100 * 0.002));
	});

	it("converts line and page deltaModes to pixels", () => {
		close(wheelFactor(3, 1, 800), Math.exp(-48 * 0.002)); // 3 * 16
		close(wheelFactor(0.25, 2, 800), Math.exp(-120 * 0.002)); // 0.25*800=200 -> capped at 120
		close(wheelFactor(0.1, 2, 800), Math.exp(-80 * 0.002)); // 0.1*800=80
	});

	it("caps at ±120 pixels", () => {
		close(wheelFactor(10000, 0, 800), wheelFactor(120, 0, 800));
		close(wheelFactor(-10000, 0, 800), wheelFactor(-120, 0, 800));
	});

	it("has the right sign and is 1 for zero delta", () => {
		assert.ok(wheelFactor(120, 0, 800) < 1, "positive delta zooms out");
		assert.ok(wheelFactor(-120, 0, 800) > 1, "negative delta zooms in");
		close(wheelFactor(0, 0, 800), 1);
	});

	it("returns 1 for non-finite input", () => {
		assert.equal(wheelFactor(Number.NaN, 0, 800), 1);
		assert.equal(wheelFactor(100, 0, Number.NaN), 1);
		assert.equal(wheelFactor(100, Number.NaN, 800), 1);
	});
});

describe("cameraForResize", () => {
	const from: MapSize = { w: 1000, h: 800 };
	const to: MapSize = { w: 600, h: 900 };

	it("preserves the centre and zoom when already above the new floor", () => {
		const c: MapCamera = { zoom: 1, centerX: 40, centerY: -15 };
		const next = cameraForResize(c, from, to, MAP_ZOOM_MIN);
		assert.equal(next, c);
	});

	it("raises the zoom to the new floor without refitting the centre", () => {
		const c: MapCamera = { zoom: 0.1, centerX: 40, centerY: -15 };
		const next = cameraForResize(c, from, to, 0.3);
		close(next.zoom, 0.3);
		assert.equal(next.centerX, 40);
		assert.equal(next.centerY, -15);
	});

	it("never refits: a viewport aspect change alone does not move the centre", () => {
		const c: MapCamera = { zoom: 0.8, centerX: 1000, centerY: -2000 };
		const next = cameraForResize(c, from, to, MAP_ZOOM_MIN);
		assert.equal(next.centerX, c.centerX);
		assert.equal(next.centerY, c.centerY);
		assert.equal(next.zoom, c.zoom);
	});

	it("returns the input for invalid input", () => {
		assert.equal(cameraForResize(camera, from, to, Number.NaN), camera);
		assert.equal(cameraForResize(camera, { w: 0, h: 0 }, to, MAP_ZOOM_MIN), camera);
		assert.equal(cameraForResize(camera, from, { w: 1000, h: 0 }, MAP_ZOOM_MIN), camera);
	});
});

describe("constants", () => {
	it("exposes the documented floor and step", () => {
		assert.equal(MAP_ZOOM_MIN, 0.05);
		assert.equal(ZOOM_STEP, 1.25);
	});
});

// Static wiring checks complement the mounted smoke below: they pin the exact
// handlers/testids/classes the rendered assertions exercise through the UI.
describe("component wiring (source smoke)", () => {
	const source = readFileSync(new URL("../components/study/subject-map.tsx", import.meta.url), "utf8");

	it("renders three theme-token controls with icons, labels, titles and testids", () => {
		for (const token of [
			'data-testid="subject-map-zoom-in"', 'data-testid="subject-map-zoom-out"', 'data-testid="subject-map-fit"',
			'aria-label="Zoom in (+)"', 'aria-label="Zoom out (-)"', 'aria-label="Fit (0)"',
			'title="Zoom in (+)"', 'title="Zoom out (-)"', 'title="Fit (0)"',
			"<ZoomIn", "<ZoomOut", "<Maximize2",
			"h-7 w-7", "gap-1", "z-20", "lh-no-drag",
			"border-border bg-card/90 text-muted-foreground", "hover:text-foreground", "focus-visible:ring-2 focus-visible:ring-ring",
		]) assert.ok(source.includes(token), token);
	});

	it("routes every zoom path through one camera ref and applyCamera", () => {
		for (const token of [
			"const cameraRef = useRef<MapCamera>", "const applyCamera = useCallback",
			"g.zoom(next.zoom, ms)", "g.centerAt(next.centerX, next.centerY, ms)",
			"wheelFactor(e.deltaY, e.deltaMode, rect.height)", "zoomAtPoint(cameraRef.current, factor, focus",
			"zoomByPinch(cameraRef.current, prev.distance, next.distance",
			"cameraForResize(cameraRef.current, resizeFrom.current, now, floor)",
			"g.minZoom(floor).maxZoom(ZOOM_MAX)",
		]) assert.ok(source.includes(token), token);
		assert.equal(source.includes("minZoom.current"), false, "no stale floor ref");
		assert.equal(source.includes("zoom.current"), false, "no stale zoom ref");
	});

	it("captures non-passive wheel/pinch events and never zooms over the idea card", () => {
		for (const token of [
			'addEventListener("wheel", onWheel, { capture: true, passive: false })',
			'addEventListener("touchstart", onStart, { capture: true, passive: false })',
			'addEventListener("touchmove", onMove, { capture: true, passive: false })',
			'addEventListener("touchend", onEnd, { capture: true, passive: false })',
			'addEventListener("touchcancel", onEnd, { capture: true, passive: false })',
			'closest(\'[data-testid="map-idea-card"]\')',
			"stopPropagation()", "preventDefault()",
		]) assert.ok(source.includes(token), token);
	});

	it("handles +/-/=/_/0/f keys but ignores typing targets and modified shortcuts", () => {
		for (const token of [
			'key !== "+" && key !== "=" && key !== "-" && key !== "_" && key !== "0" && key !== "f"',
			"isContentEditable", "/^(INPUT|TEXTAREA|SELECT)$/", "e.metaKey || e.ctrlKey || e.altKey",
			"ZOOM_STEP", "fitRef.current()", "zoomStep(key === \"+\" || key === \"=\" ? 1 : -1)",
		]) assert.ok(source.includes(token), token);
	});

	it("keeps frame callbacks on the latest visibility closure and scopes pending clicks", () => {
		for (const token of [
			"computeVisibleRef.current = computeVisible",
			"const vis = computeVisibleRef.current()",
			"syncAriaLabel(vis.more.reduce(",
			"const topicClicks = useRef(new Map",
			"topicClicks.current.set(n.id, { at: now, timer })",
			"clearTopicClicks()",
			"focusIdeaId: focus.current.id",
			"100 / (cameraRef.current.zoom || 1)",
		]) assert.ok(source.includes(token), token);
		assert.equal(source.includes("topicClick.current"), false, "no single stale topic-click timer");
	});
});

/** Mounted smoke: real React handlers, with force-graph (and therefore canvas)
 *  and next/navigation replaced by tiny stubs. The stub fires the same onZoom
 *  event force-graph emits for both programmatic writes and d3 pans, so the
 *  repaint/userAdjusted regression is observable through a resize, not just a
 *  source-string check. Same linkedom + act pattern as backdrop-dismiss.test.ts. */
interface StubNode {
	id: string;
	kind: "subject" | "topic" | "idea";
	x?: number;
	y?: number;
	r: number;
	parentId?: string;
}

interface GraphStub {
	handlers: Record<string, (...args: unknown[]) => unknown>;
	zoomValue: number;
	center: { x: number; y: number };
	data: { nodes: StubNode[]; links: unknown[] };
	zoom(k: number): unknown;
}

interface StubState {
	instances: GraphStub[];
	zoomCalls: number[];
	centerCalls: Array<[number, number]>;
	bbox: { x: [number, number]; y: [number, number] };
	size: MapSize;
	fetchMap: unknown;
}

const forceGraphStub = `
export default class ForceGraphStub {
	constructor() {
		globalThis.__mapStub.instances.push(this);
		this.handlers = {};
		this.zoomValue = 1;
		this.center = { x: 0, y: 0 };
		this.forces = {};
	}
	width() { return this; } height() { return this; } backgroundColor() { return this; }
	nodeId() { return this; } nodeVal() { return this; } nodeCanvasObjectMode() { return this; }
	nodeVisibility(fn) { if (typeof fn === 'function') this.handlers.nodeVis = fn; return this; }
	linkVisibility(fn) { if (typeof fn === 'function') this.handlers.linkVis = fn; return this; }
	nodeCanvasObject() { return this; } nodePointerAreaPaint() { return this; }
	linkCanvasObjectMode() { return this; } linkCanvasObject() { return this; }
	onRenderFramePre(cb) { this.handlers.pre = cb; return this; }
	onRenderFramePost(cb) { this.handlers.post = cb; return this; }
	enableZoomInteraction() { return this; }
	enablePanInteraction() { return this; } enableNodeDrag() { return this; }
	d3Force(name, force) {
		if (force !== undefined) { this.forces[name] = force; return this; }
		return this.forces[name] ?? { id() { return this; }, distance() { return this; }, strength() { return this; } };
	}
	d3AlphaDecay() { return this; } d3VelocityDecay() { return this; }
	cooldownTime() { return this; } warmupTicks() { return this; } cooldownTicks() { return this; }
	graphData(data) { if (data === undefined) return this.data; this.data = data; return this; }
	getGraphBbox() { return globalThis.__mapStub.bbox; }
	screen2GraphCoords(x, y) { return { x: x - globalThis.__mapStub.size.w / 2, y: y - globalThis.__mapStub.size.h / 2 }; }
	graph2ScreenCoords(x, y) { return { x: x + globalThis.__mapStub.size.w / 2, y: y + globalThis.__mapStub.size.h / 2 }; }
	onZoom(cb) { this.handlers.zoom = cb; return this; }
	onZoomEnd() { return this; } onNodeHover(cb) { this.handlers.hover = cb; return this; }
	onNodeClick(cb) { this.handlers.click = cb; return this; } onNodeDragEnd() { return this; }
	onBackgroundClick(cb) { this.handlers.bg = cb; return this; }
	onEngineTick() { return this; } onEngineStop() { return this; }
	zoom(k) {
		if (k === undefined) return this.zoomValue;
		this.zoomValue = k;
		globalThis.__mapStub.zoomCalls.push(k);
		if (this.handlers.zoom) this.handlers.zoom({ k });
		return this;
	}
	centerAt(x, y) {
		if (typeof x !== 'number') return { ...this.center };
		this.center = { x, y };
		globalThis.__mapStub.centerCalls.push([x, y]);
		if (this.handlers.zoom) this.handlers.zoom({ k: this.zoomValue });
		return this;
	}
	minZoom() { return this; } maxZoom() { return this; }
	_destructor() { return this; }
}
`;

// registerHooks works under plain `tsx --test` (no experimental flags) and is
// installed before the component's dynamic force-graph import is evaluated.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "force-graph") return { url: "stub:force-graph", shortCircuit: true };
		if (specifier === "next/navigation") return { url: "stub:next-navigation", shortCircuit: true };
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "stub:force-graph") return { format: "module", source: forceGraphStub, shortCircuit: true };
		if (url === "stub:next-navigation") return {
			format: "module",
			source: [
				"export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} });",
				"export const usePathname = () => '/study';",
				"export const useSearchParams = () => new URLSearchParams();",
				"export const redirect = () => {};",
				"export const notFound = () => {};",
			].join("\n"),
			shortCircuit: true,
		};
		return nextLoad(url, context);
	},
});

describe("mounted subject-map zoom controls", () => {
	let dom: ReturnType<typeof parseHTML>;
	let root: Root;
	let host: Element;
	let SubjectMap: typeof import("../components/study/subject-map").SubjectMap;
	let ServerEventsProvider: typeof import("../components/server-events").ServerEventsProvider;
	let createRoot: typeof import("react-dom/client").createRoot;
	let state: StubState;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const resizeCallbacks: Array<() => void> = [];
	const makeMap = (subjectId: string, topicId: string) => ({
		subjects: [{
			id: subjectId, name: subjectId, href: `/study/${subjectId}`, ideas: [],
			topics: [{
				id: topicId, name: topicId, href: `/study/${subjectId}/${topicId}`, chats: [],
				ideas: Array.from({ length: 8 }, (_, i) => ({
					id: `${topicId}-i${i}`, name: `Idea ${i}`, summary: "", files: [], chats: [],
				})),
			}],
		}],
		links: [],
	});
	const defaultMap = {
		subjects: [{
			id: "s", name: "Subject", href: "/study/s", ideas: [],
			topics: ["t1", "t2"].map((topicId) => ({
				id: topicId, name: topicId, href: `/study/s/${topicId}`, chats: [],
				ideas: Array.from({ length: 8 }, (_, i) => ({
					id: `${topicId}-i${i}`, name: `Idea ${i}`, summary: "", files: [], chats: [],
				})),
			})),
		}],
		links: [],
	};

	before(async () => {
		dom = parseHTML("<!doctype html><html><body></body></html>");
		const globals = globalThis as Record<string, unknown>;
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			// next/link's useIntersection falls back to requestIdleCallback, which
			// reads `self` (topic cards render a Link once a topic is selected).
			self: globalThis,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		state = {
			instances: [],
			zoomCalls: [],
			centerCalls: [],
			bbox: { x: [-100, 100], y: [-100, 100] },
			size: { w: 1000, h: 800 },
			fetchMap: defaultMap,
		};
		(globalThis as unknown as { __mapStub: StubState }).__mapStub = state;
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => state.size.w });
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { configurable: true, get: () => state.size.h });
		Object.assign(dom.window.HTMLElement.prototype, {
			getBoundingClientRect: () => ({
				left: 0, top: 0, width: state.size.w, height: state.size.h,
				right: state.size.w, bottom: state.size.h,
			}),
		});
		Object.assign(globalThis, {
			// Reduced motion keeps button/keyboard zoom instant (no RAF animation).
			matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
			getComputedStyle: () => ({ fontFamily: "system-ui", getPropertyValue: () => "#888888" }),
			ResizeObserver: class {
				constructor(cb: () => void) { resizeCallbacks.push(cb); }
				observe() {}
				disconnect() {}
			},
			requestAnimationFrame: (cb: FrameRequestCallback) => { cb(performance.now()); return 1; },
			cancelAnimationFrame: () => {},
			fetch: async () => ({
				ok: true,
				json: async () => ({ map: (globalThis as unknown as { __mapStub: StubState }).__mapStub.fetchMap }),
			}),
		});
		({ SubjectMap } = await import("../components/study/subject-map"));
		({ ServerEventsProvider } = await import("../components/server-events"));
		({ createRoot } = await import("react-dom/client"));
	});

	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	});

	beforeEach(async () => {
		state.zoomCalls.length = 0;
		state.centerCalls.length = 0;
		state.bbox = { x: [-100, 100], y: [-100, 100] };
		state.size = { w: 1000, h: 800 };
		state.fetchMap = defaultMap;
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root.render(createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: createElement(SubjectMap),
			}));
		});
		// Let the async force-graph import and the initial fetch land.
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
	});

	afterEach(() => {
		act(() => { root.unmount(); });
		host.remove();
	});

	function element(id: string): HTMLElement {
		const found = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		assert.ok(found, id);
		return found;
	}

	function click(id: string): void {
		act(() => { element(id).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
	}

	function key(target: EventTarget, value: string, extra: Record<string, unknown> = {}) {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: value }, extra);
		act(() => { target.dispatchEvent(event); });
		return event;
	}

	function graph(): GraphStub {
		const g = state.instances.at(-1);
		assert.ok(g, "the stubbed graph was created");
		return g;
	}

	function aria(): string {
		return String(document.querySelector<HTMLElement>('[role="img"]')?.getAttribute("aria-label"));
	}

	function node(g: GraphStub, id: string): StubNode {
		const found = g.data.nodes.find((n) => n.id === id);
		assert.ok(found, id);
		return found;
	}

	function frame(g: GraphStub, zoom: number): void {
		act(() => { g.handlers.pre!({}, zoom); });
	}

	it("zoom in/out and fit buttons reach the graph camera", () => {
		assert.ok(state.instances.length >= 1, "the stubbed graph was created");
		click("subject-map-fit");
		const fitted = state.zoomCalls.at(-1)!;
		close(fitted, 1.5); // fitView caps the stub's 200×200 bbox at FIT_ZOOM_MAX
		assert.deepEqual(state.centerCalls.at(-1), [0, 0]);
		click("subject-map-zoom-in");
		const zoomedIn = state.zoomCalls.at(-1)!;
		close(zoomedIn, fitted * ZOOM_STEP);
		click("subject-map-zoom-out");
		close(state.zoomCalls.at(-1)!, zoomedIn / ZOOM_STEP);
		click("subject-map-fit");
		close(state.zoomCalls.at(-1)!, fitted);
	});

	it("keyboard routes +, =, -, _, 0 and f but ignores typing targets and modifiers", () => {
		click("subject-map-fit");
		const beforeKeys = state.zoomCalls.length;
		for (const value of ["+", "=", "-", "_"]) key(window, value);
		assert.equal(state.zoomCalls.length, beforeKeys + 4);
		const beforeFit = state.centerCalls.length;
		for (const value of ["0", "f"]) key(window, value);
		assert.equal(state.centerCalls.length, beforeFit + 2);
		const input = document.createElement("input");
		document.body.append(input);
		const beforeTyping = state.zoomCalls.length;
		key(input, "+");
		key(input, "f", { metaKey: true });
		assert.equal(state.zoomCalls.length, beforeTyping, "typing never zooms the map");
		input.remove();
	});

	it("a hover repaint does not mark the view adjusted, so a resize re-fits", async () => {
		click("subject-map-fit");
		// Outside the programmatic-write suppression window: a redraw must still
		// be ignored as a user gesture.
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 130)); });
		state.zoomCalls.length = 0;
		state.centerCalls.length = 0;
		act(() => { state.instances.at(-1)!.handlers.hover?.({ id: "s" }, null); });
		assert.equal(state.centerCalls.length, 0, "a repaint does not move the camera");
		state.bbox = { x: [0, 200], y: [-50, 150] };
		state.size = { w: 900, h: 700 };
		act(() => { for (const cb of resizeCallbacks) cb(); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
		assert.deepEqual(state.centerCalls.at(-1), [100, 50], "resize re-fits the shifted bbox");
	});

	it("pinch with one finger on the idea card leaves the map alone", () => {
		const box = element("subject-map");
		const card = document.createElement("div");
		card.setAttribute("data-testid", "map-idea-card");
		box.append(card);
		state.zoomCalls.length = 0;
		for (const type of ["touchstart", "touchmove"]) {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { touches: [
				{ target: box, clientX: 100, clientY: 100 },
				{ target: card, clientX: 200, clientY: 200 },
			] });
			act(() => { box.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, false, `${type} stays with the card`);
		}
		assert.equal(state.zoomCalls.length, 0, "no map zoom from a pinch over the card");
		card.remove();
	});

	it("repaint frames keep hubs visible; hover, zoom and expansion reveal ideas with a capped count", async () => {
		const g = graph();
		const hub = node(g, "s"), t1 = node(g, "t1");
		const a0 = node(g, "t1-i0"), a7 = node(g, "t1-i7"), b0 = node(g, "t2-i0");
		const shown = (n: StubNode) => g.handlers.nodeVis!(n) === true;

		// A frame runs after the graph was created with graphData === null. It must
		// call the newest computeVisible, not the mount-time empty fallback.
		frame(g, 1);
		assert.equal(shown(hub), true, "subject survives a frame");
		assert.equal(shown(t1), true, "topic survives a frame");
		assert.equal(shown(a0), false, "ideas are hidden by default");
		assert.equal(aria(), "Your subjects, topics and ideas");

		// Hovering a topic reveals its ideas but still caps them at six.
		act(() => { g.handlers.hover!(t1, null); });
		frame(g, 1);
		assert.equal(shown(a0), true, "hover reveals the topic's ideas");
		assert.equal(shown(a7), false, "hover must not lift the cap");
		assert.equal(shown(b0), false, "the other topic stays hidden");
		assert.match(aria(), /2 ideas hidden; click to show all/);

		act(() => { g.handlers.hover!(null, null); });
		frame(g, 1);
		assert.equal(shown(a0), false, "hovering off hides them again");

		// Zoom past IDEA_REVEAL_ZOOM: ideas of on-screen topics appear and the
		// host aria-label tracks the new hidden count even without a React render.
		act(() => { g.zoom(2); });
		frame(g, 2);
		assert.equal(shown(a0), true, "zoom reveals local ideas");
		assert.equal(shown(b0), true, "the second on-screen topic too");
		assert.match(aria(), /4 ideas hidden; click to show all/);

		act(() => { g.zoom(1); });
		frame(g, 1);
		assert.equal(shown(a0), false, "zooming back out hides them again");
		assert.equal(aria(), "Your subjects, topics and ideas", "aria clears on zoom out");

		// A lone topic click expands after 300 ms (still capped).
		await act(async () => { g.handlers.click!(t1); await new Promise((r) => setTimeout(r, 350)); });
		frame(g, 1);
		assert.equal(shown(a0), true, "single click expands after the delay");
		assert.equal(shown(a7), false, "expansion is still capped");
		assert.match(aria(), /2 ideas hidden/);
	});

	it("a second topic's click does not cancel the first topic's pending expansion", async () => {
		const g = graph();
		const t1 = node(g, "t1"), t2 = node(g, "t2");
		const a0 = node(g, "t1-i0"), b0 = node(g, "t2-i0");
		await act(async () => {
			g.handlers.click!(t1);
			g.handlers.click!(t2);
			await new Promise((r) => setTimeout(r, 350));
		});
		frame(g, 1);
		assert.equal(g.handlers.nodeVis!(a0), true, "topic 1 expanded");
		assert.equal(g.handlers.nodeVis!(b0), true, "topic 2 expanded too");
		assert.match(aria(), /4 ideas hidden/);
	});

	it("a pending topic expansion is dropped when the subject scope switches", async () => {
		const g = graph();
		const t1 = node(g, "t1");
		// Arm the 300 ms timer, then switch subjects before it fires. The new
		// subject reuses the topic id so a leaked expansion would be observable.
		act(() => { g.handlers.click!(t1); });
		state.fetchMap = makeMap("s2", "t1");
		// SubjectMap's props are optional, so give createElement a typed view with
		// a required props object (React's createElement overload needs P present).
		const Scoped = SubjectMap as unknown as (props: { subjectId?: string }) => ReturnType<typeof SubjectMap>;
		await act(async () => {
			root.render(createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: createElement(Scoped, { subjectId: "s2" }),
			}));
			await new Promise((r) => setTimeout(r, 400));
		});
		const next = graph();
		const idea = node(next, "t1-i0");
		frame(next, 1);
		assert.equal(next.handlers.nodeVis!(idea), false, "previous scope's topic id did not carry over");
	});

	it("ignores a stale map response that lands after the scope switches", async () => {
		const previousFetch = globalThis.fetch;
		const pending: Array<(value: unknown) => void> = [];
		(globalThis as Record<string, unknown>).fetch = (async () => ({
			ok: true,
			json: async () => await new Promise((resolve) => { pending.push(resolve); }),
		})) as unknown as typeof fetch;
		const Scoped = SubjectMap as unknown as (props: { subjectId?: string }) => ReturnType<typeof SubjectMap>;
		const render = (subjectId: string) => act(() => {
			root.render(createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: createElement(Scoped, { subjectId }),
			}));
		});
		try {
			render("s1");
			await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
			assert.equal(pending.length, 1, "the s1 request was issued");
			render("s2");
			await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
			assert.equal(pending.length, 2, "the s2 request was issued");
			// s2 answers first, then the older s1 answer lands last.
			await act(async () => { pending[1]!({ map: makeMap("s2", "t1") }); });
			await act(async () => { pending[0]!({ map: makeMap("s1", "t1") }); });
			const current = graph();
			assert.ok(current.data.nodes.some((n) => n.id === "s2"), "the current scope's hub is shown");
			assert.ok(!current.data.nodes.some((n) => n.id === "s1"), "the stale scope's hub was discarded");
		} finally {
			(globalThis as Record<string, unknown>).fetch = previousFetch;
		}
	});
});
