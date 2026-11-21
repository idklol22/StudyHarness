/**
 * Mounted Workspace fixture for the T33 wheel-router component tests.
 *
 * linkedom has no layout engine, so `getBoundingClientRect`, `clientWidth`,
 * `scrollWidth` and `scrollLeft` are backed by small data attributes; the
 * `elementsFromPoint` stack is driven by the test. Everything else is the real
 * Workspace component, the real single host wheel listener and the real
 * keyboard dispatch seam.
 */
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { InteractionLayersProvider } from "../../components/interaction-layers.tsx";
import { Workspace } from "../../components/workspace.tsx";
import { kbdEventForAction, type KeyAction } from "../../src/core/keyboard.ts";
import { serializeWorkspaceLayout, workspaceStorageKey, type WorkspaceLayout } from "../../src/core/workspace.ts";

export interface WheelInit {
	deltaX?: number;
	deltaY?: number;
	deltaMode?: number;
	clientX?: number;
	clientY?: number;
	ctrlKey?: boolean;
	metaKey?: boolean;
}

export interface WheelFixture {
	dom: ReturnType<typeof parseHTML>;
	host: HTMLElement;
	area: HTMLElement;
	/** Elements returned by elementsFromPoint, topmost first. */
	setPointStack(elements: HTMLElement[]): void;
	/** Dispatch a real bubbling/cancelable wheel event on the host. */
	wheel(init?: WheelInit, target?: HTMLElement): Event;
	/** Dispatch the same window event the keyboard dispatcher emits. */
	fireKey(action: KeyAction): void;
	/** Drop an id from the durable chat source (what a /tiles navigation does
	 *  after a card close), so the registry and `hasWindows` actually change. */
	removeChatFromSource(id: string): void;
	/** Run the queued requestAnimationFrame callbacks. */
	flushRaf(): void;
	/** Let the 180 ms idle gesture boundary elapse. */
	settleIdle(): Promise<void>;
	readonly rafPending: number;
	readonly cancellations: number;
	dispose(): Promise<void>;
}

const numberAttr = (element: Element, name: string, fallback: number): number => {
	const raw = element.getAttribute(name);
	return raw === null ? fallback : Number(raw);
};

export async function mountWheelWorkspace(start: WorkspaceLayout): Promise<WheelFixture> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root' data-cw='1400'></div></body></html>");
	const store = new Map<string, string>([[workspaceStorageKey("fixture"), serializeWorkspaceLayout(start)]]);
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, value); },
			removeItem: (key: string) => { store.delete(key); },
		},
	});
	Object.assign(dom.window, { innerWidth: 1200, innerHeight: 800 });

	const proto = dom.window.HTMLElement.prototype;
	Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return numberAttr(this, "data-cw", 800); } });
	Object.defineProperty(proto, "clientHeight", { configurable: true, get() { return numberAttr(this, "data-ch", 600); } });
	Object.defineProperty(proto, "scrollWidth", { configurable: true, get() { return numberAttr(this, "data-sw", 1600); } });
	Object.defineProperty(proto, "scrollLeft", {
		configurable: true,
		get() { return numberAttr(this, "data-sl", 0); },
		set(value: number) { this.setAttribute("data-sl", String(value)); },
	});
	proto.getBoundingClientRect = function (this: HTMLElement) {
		const [left = 0, top = 0, right = 0, bottom = 0] = (this.getAttribute("data-rect") ?? "").split(",").map(Number);
		return { left, top, right, bottom, width: right - left, height: bottom - top,
			x: left, y: top, toJSON() {} } as DOMRect;
	};

	let stack: HTMLElement[] = [];
	Object.assign(dom.document, {
		elementsFromPoint: () => stack.slice(),
		elementFromPoint: () => stack[0] ?? null,
	});

	// Manual rAF queue: routed wheel events only move scrollLeft when the test
	// flushes, and unmount must cancel a pending frame.
	const frames = new Map<number, FrameRequestCallback>();
	let nextFrame = 1;
	let cancellations = 0;
	const raf = (callback: FrameRequestCallback): number => {
		const id = nextFrame++;
		frames.set(id, callback);
		return id;
	};
	const caf = (id: number): void => { if (frames.delete(id)) cancellations++; };

	const globals: Record<string, unknown> = {
		window: dom.window,
		document: dom.document,
		navigator: globalThis.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		MutationObserver: dom.window.MutationObserver,
		requestAnimationFrame: raf,
		cancelAnimationFrame: caf,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const chatIds = [...start.columns.flatMap((column) => column.slots ?? column.windows.map((id) => [id])).flat(), ...Object.keys(start.floating)]
		.filter((id) => id.startsWith("chat:"))
		.map((id) => id.slice("chat:".length));
	let workspaceChats = Object.fromEntries(chatIds.map((id) => [id, { id, title: id, initialMessages: [] }]));
	const root: Root = createRoot(dom.document.querySelector<HTMLElement>("#root")!);
	const router = { bfcacheId: "wheel-fixture", push() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, replace() {} };
	const renderTree = () => createElement(AppRouterContext.Provider, { value: router },
		createElement(InteractionLayersProvider, null,
			createElement(Workspace, { chatId: "fixture", workspaceChats, renderChat: () => null })));
	try {
		await act(async () => {
			root.render(renderTree());
		});
	} catch (error) {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
		throw error;
	}

	const host = dom.document.querySelector<HTMLElement>('[data-testid="workspace-host"]')!;
	const area = dom.document.querySelector<HTMLElement>('[data-testid="workspace"]')!;
	assertFound(host, "workspace host");
	assertFound(area, "tiling row");
	area.setAttribute("data-cw", "800");
	area.setAttribute("data-sw", "2400");
	const column = dom.document.querySelector<HTMLElement>('[data-testid^="workspace-column-"]');
	column?.setAttribute("data-rect", "0,0,240,600");

	let disposed = false;
	return {
		dom, host, area,
		setPointStack(elements) { stack = elements.slice(); },
		wheel(init = {}, target) {
			const event = new dom.window.Event("wheel", { bubbles: true, cancelable: true });
			Object.assign(event, {
				deltaX: 0, deltaY: 0, deltaMode: 0, clientX: 10, clientY: 10,
				ctrlKey: false, metaKey: false, ...init,
			});
			act(() => { (target ?? host).dispatchEvent(event); });
			return event;
		},
		fireKey(action) {
			act(() => { window.dispatchEvent(new dom.window.CustomEvent(kbdEventForAction(action))); });
		},
		removeChatFromSource(id) {
			const next = { ...workspaceChats };
			delete next[id];
			workspaceChats = next;
			act(() => { root.render(renderTree()); });
		},
		flushRaf() {
			act(() => {
				const queued = [...frames.values()];
				frames.clear();
				for (const callback of queued) callback(0);
			});
		},
		async settleIdle() {
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 210)); });
		},
		get rafPending() { return frames.size; },
		get cancellations() { return cancellations; },
		async dispose() {
			if (disposed) return;
			disposed = true;
			await act(async () => { root.unmount(); });
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function assertFound(element: HTMLElement | null, label: string): asserts element is HTMLElement {
	if (!element) throw new Error(`fixture: missing ${label}`);
}
