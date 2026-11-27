/**
 * Mounted tests for the subject-page click focus (T123): a click on the
 * `/subjects/<id>` map glides/zooms the camera and paints a branch focus but
 * never changes which nodes/links exist; a second click of the same, still-
 * focused node opens. Same linkedom + force-graph stub pattern as
 * tests/subject-map-zoom.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

interface StubNode {
	id: string;
	kind: "subject" | "topic" | "idea";
	x?: number;
	y?: number;
	r: number;
	parentId?: string;
	href?: string;
}

interface GraphStub {
	handlers: Record<string, (...args: any[]) => unknown>;
	zoomValue: number;
	center: { x: number; y: number };
	data: { nodes: StubNode[]; links: unknown[] };
	zoom(k?: number): unknown;
	centerAt(x?: number, y?: number): unknown;
}

interface StubState {
	instances: GraphStub[];
	zoomCalls: number[];
	centerCalls: Array<[number, number]>;
	pushes: string[];
	size: { w: number; h: number };
}

const forceGraphStub = `
export default class ForceGraphStub {
	constructor() {
		globalThis.__clickStub.instances.push(this);
		this.handlers = {};
		this.zoomValue = 1;
		this.center = { x: 0, y: 0 };
		this.forces = {};
	}
	width() { return this; } height() { return this; } backgroundColor() { return this; }
	nodeId() { return this; } nodeVal() { return this; }
	nodeCanvasObjectMode() { return this; } nodeCanvasObject() { return this; }
	nodePointerAreaPaint() { return this; }
	nodeVisibility(fn) { if (typeof fn === 'function') this.handlers.nodeVis = fn; return this; }
	linkVisibility(fn) { if (typeof fn === 'function') this.handlers.linkVis = fn; return this; }
	linkCanvasObjectMode() { return this; } linkCanvasObject() { return this; }
	onRenderFramePre(cb) { this.handlers.pre = cb; return this; }
	onRenderFramePost(cb) { this.handlers.post = cb; return this; }
	enableZoomInteraction() { return this; } enablePanInteraction() { return this; }
	enableNodeDrag() { return this; }
	d3Force(name, force) {
		if (force !== undefined) { this.forces[name] = force; return this; }
		return this.forces[name] ?? { id() { return this; }, distance() { return this; }, strength() { return this; } };
	}
	d3AlphaDecay() { return this; } d3VelocityDecay() { return this; }
	cooldownTime() { return this; } warmupTicks() { return this; } cooldownTicks() { return this; }
	d3ReheatSimulation() { return this; }
	graphData(data) { if (data === undefined) return this.data; this.data = data; return this; }
	getGraphBbox() { return { x: [-100, 100], y: [-100, 100] }; }
	screen2GraphCoords(x, y) { return { x: x - globalThis.__clickStub.size.w / 2, y: y - globalThis.__clickStub.size.h / 2 }; }
	graph2ScreenCoords(x, y) { return { x: x + globalThis.__clickStub.size.w / 2, y: y + globalThis.__clickStub.size.h / 2 }; }
	onZoom(cb) { this.handlers.zoom = cb; return this; }
	onZoomEnd() { return this; }
	onNodeHover(cb) { this.handlers.hover = cb; return this; }
	onNodeClick(cb) { this.handlers.click = cb; return this; }
	onNodeDragEnd(cb) { this.handlers.dragEnd = cb; return this; }
	onBackgroundClick(cb) { this.handlers.bg = cb; return this; }
	onEngineTick() { return this; }
	onEngineStop(cb) { this.handlers.stop = cb; if (typeof cb === 'function') cb(); return this; }
	zoom(k) {
		if (k === undefined) return this.zoomValue;
		this.zoomValue = k;
		globalThis.__clickStub.zoomCalls.push(k);
		if (this.handlers.zoom) this.handlers.zoom({ k });
		return this;
	}
	centerAt(x, y) {
		if (typeof x !== 'number') return { ...this.center };
		this.center = { x, y };
		globalThis.__clickStub.centerCalls.push([x, y]);
		if (this.handlers.zoom) this.handlers.zoom({ k: this.zoomValue });
		return this;
	}
	minZoom() { return this; } maxZoom() { return this; }
	_destructor() { return this; }
}
`;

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
				"export const useRouter = () => ({ push(p) { globalThis.__clickStub.pushes.push(p); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} });",
				"export const usePathname = () => '/subjects/s';",
				"export const useSearchParams = () => new URLSearchParams();",
				"export const redirect = () => {};",
				"export const notFound = () => {};",
			].join("\n"),
			shortCircuit: true,
		};
		return nextLoad(url, context);
	},
});

describe("subject-page click focus", () => {
	let dom: ReturnType<typeof parseHTML>;
	let root: Root;
	let host: Element;
	let SubjectMap: typeof import("../components/study/subject-map").SubjectMap;
	let ServerEventsProvider: typeof import("../components/server-events").ServerEventsProvider;
	let createRoot: typeof import("react-dom/client").createRoot;
	let state: StubState;
	const previous = new Map<string, PropertyDescriptor | undefined>();

	const twoTopicMap = {
		subjects: [{
			id: "s", name: "Subject", href: "/subjects/s", ideas: [],
			topics: ["t1", "t2"].map((id) => ({
				id, name: id, href: `/subjects/s/${id}`, chats: [],
				// No ideas: the visibility-unchanged assertion then checks hubs and
				// links exactly, with zoom-based idea reveal taken out of the picture.
				ideas: [],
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
			self: globalThis,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		state = { instances: [], zoomCalls: [], centerCalls: [], pushes: [], size: { w: 1000, h: 800 } };
		(globalThis as unknown as { __clickStub: StubState }).__clickStub = state;
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => state.size.w });
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { configurable: true, get: () => state.size.h });
		Object.assign(dom.window.HTMLElement.prototype, {
			getBoundingClientRect: () => ({
				left: 0, top: 0, width: state.size.w, height: state.size.h,
				right: state.size.w, bottom: state.size.h,
			}),
		});
		Object.assign(globalThis, {
			// Reduced motion: the fade/glide jump to the end — no rAF loops.
			matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
			getComputedStyle: () => ({ fontFamily: "system-ui", getPropertyValue: () => "#888888" }),
			ResizeObserver: class { observe() {} disconnect() {} },
			requestAnimationFrame: (cb: FrameRequestCallback) => { cb(performance.now()); return 1; },
			cancelAnimationFrame: () => {},
			fetch: async () => ({ ok: true, json: async () => ({ map: twoTopicMap }) }),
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
		state.pushes.length = 0;
		state.instances.length = 0;
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		// The subject page passes subjectId + compact + hideIdeaCard.
		const Scoped = SubjectMap as unknown as (props: { subjectId: string; compact: boolean; hideIdeaCard: boolean }) => ReturnType<typeof SubjectMap>;
		await act(async () => {
			root.render(createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: createElement(Scoped, { subjectId: "s", compact: true, hideIdeaCard: true }),
			}));
		});
		await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
	});

	afterEach(() => {
		act(() => { root.unmount(); });
		host.remove();
	});

	function graph(): GraphStub {
		const g = state.instances.at(-1);
		assert.ok(g, "the stubbed graph was created");
		return g;
	}

	function node(g: GraphStub, id: string): StubNode {
		const found = g.data.nodes.find((n) => n.id === id);
		assert.ok(found, id);
		return found;
	}

	/** Snapshot which ids the visibility filters currently accept. */
	function visibleIds(g: GraphStub): { nodes: string[]; links: string[] } {
		return {
			nodes: g.data.nodes.filter((n) => g.handlers.nodeVis!(n)).map((n) => n.id),
			links: g.data.links.filter((l: any) => g.handlers.linkVis!(l)).map((l: any) => l.id),
		};
	}

	it("a click glides/zooms onto the topic but never changes visibility", () => {
		const g = graph();
		const topic = node(g, "t1");
		// Establish the baseline at the fitted zoom; the two-topic map has no ideas,
		// so the id sets must be identical before and after the focus click.
		const fittedZoom = state.zoomCalls.at(-1)!;
		act(() => { g.handlers.pre!({}, 1); });
		const before = visibleIds(g);
		const beforeZoom = state.zoomCalls.length;
		const beforeCenter = state.centerCalls.length;

		act(() => { g.handlers.click!(topic); });
		act(() => { g.handlers.pre!({}, 1); });

		assert.deepEqual(visibleIds(g), before, "no node/link appeared or disappeared");
		assert.ok(state.zoomCalls.length > beforeZoom, "the camera zoomed");
		assert.ok(state.centerCalls.length > beforeCenter, "the camera centred");
		// Reduced motion jumps to the exact focus target: centred on the topic.
		assert.deepEqual(state.centerCalls.at(-1), [topic.x, topic.y]);
		assert.ok(state.zoomCalls.at(-1)! >= fittedZoom, "focus never zooms out past the fit");
	});

	it("a second click of the same topic opens it without changing visibility", () => {
		const g = graph();
		const topic = node(g, "t1");
		act(() => { g.handlers.click!(topic); });
		assert.equal(state.pushes.length, 0, "first click only focuses");

		act(() => { g.handlers.click!(topic); });
		assert.deepEqual(state.pushes, [topic.href ?? `/subjects/s/${topic.id}`], "second click opens");
	});

	it("clicking a different topic focuses it without opening", () => {
		const g = graph();
		act(() => { g.handlers.click!(node(g, "t1")); });
		const zoomed = state.zoomCalls.at(-1);
		act(() => { g.handlers.click!(node(g, "t2")); });
		assert.equal(state.pushes.length, 0, "no navigation");
		assert.deepEqual(state.centerCalls.at(-1), [node(g, "t2").x, node(g, "t2").y]);
		assert.equal(state.zoomCalls.at(-1), zoomed, "same focus zoom, new centre");
	});

	it("a background click clears the focus and glides back to the pre-click camera", () => {
		const g = graph();
		act(() => { g.zoom(1.5); g.centerAt(0, 0); });
		act(() => { g.handlers.pre!({}, 1); });
		const fittedZoom = state.zoomCalls.at(-1)!;
		const fittedCenter = state.centerCalls.at(-1)!;
		act(() => { g.handlers.click!(node(g, "t1")); });
		assert.notEqual(state.centerCalls.at(-1)![0], fittedCenter[0], "focused away from the fit centre");

		act(() => { g.handlers.bg!({ clientX: 10, clientY: 10 }); });
		assert.equal(state.zoomCalls.at(-1), fittedZoom, "camera returned to the pre-click zoom");
		assert.deepEqual(state.centerCalls.at(-1), fittedCenter, "camera returned to the pre-click centre");
		assert.equal(state.pushes.length, 0, "an empty click never navigates or fits");
	});
});

describe("component wiring (source smoke)", () => {
	const source = readFileSync(new URL("../components/study/subject-map.tsx", import.meta.url), "utf8");

	it("passes focusReveals: !subjectId and never arms topic expansion on that branch", () => {
		assert.ok(source.includes("focusReveals: !subjectId"), "sub-page disables focus reveal");
		assert.ok(source.includes("if (subjectId) {"), "a dedicated subject-page click branch");
		// The timer call still exists for Home/overview, but must not be inside the
		// subject-page branch (checked by the ordering assertion below).
		const branch = source.slice(source.indexOf("if (subjectId) {"));
		const nonSubject = branch.indexOf("// Home/overview maps keep");
		assert.ok(nonSubject > 0, "the non-subject branch follows the subject branch");
		assert.equal(branch.slice(0, nonSubject).includes("topicClicks.current.set"), false, "no expansion timer on the subject page");
	});

	it("routes click focus through one camera writer and the shared open decision", () => {
		for (const token of [
			"focusAction(focusIdRef.current, n.id, false)",
			"mapFocusEffect(", "fadeFocus(true)", "glideCamera(target)",
			"focusCameraForNode(", "applyCamera(to)",
			"focusAlpha(now - start, entering)",
			"focusEffectRef.current = EMPTY_FOCUS_EFFECT",
		]) assert.ok(source.includes(token), token);
	});
});
