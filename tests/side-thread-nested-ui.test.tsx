import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "react-dom/client";
import { SideThreadBody, SideThreadPopover } from "../components/side-thread.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";

/** linkedom has no native Selection/Range geometry. This stand-in implements
 *  just the slice the selection toolbar reads, so the test drives the real
 *  `captureSelection` → `SelectionToolbar` path instead of mocking it away. */
class TestRange {
	startContainer: Node;
	startOffset: number;
	endContainer: Node;
	endOffset: number;
	commonAncestorContainer: Node;
	constructor(startContainer: Node, startOffset: number, endContainer: Node, endOffset: number, commonAncestorContainer: Node = startContainer) {
		this.startContainer = startContainer; this.startOffset = startOffset;
		this.endContainer = endContainer; this.endOffset = endOffset;
		this.commonAncestorContainer = commonAncestorContainer;
	}
	cloneRange() { return new TestRange(this.startContainer, this.startOffset, this.endContainer, this.endOffset, this.commonAncestorContainer); }
	setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; }
	setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; }
	setStartBefore(node: Node) {
		const parent = node.parentNode ?? node;
		this.setStart(parent, Math.max(0, Array.from(parent.childNodes).indexOf(node as ChildNode)));
	}
	setEndAfter(node: Node) {
		const parent = node.parentNode ?? node;
		this.setEnd(parent, Array.from(parent.childNodes).indexOf(node as ChildNode) + 1);
	}
	selectNodeContents(node: Node) {
		this.startContainer = node; this.startOffset = 0;
		this.endContainer = node; this.endOffset = node.textContent?.length ?? 0;
		this.commonAncestorContainer = node;
	}
	intersectsNode(node: Node): boolean {
		if (node === this.startContainer || node === this.endContainer) return true;
		if (node.nodeType === 1 && (node as Element).contains?.(this.startContainer)) return true;
		// This fixture selects one run inside a single text node; only that
		// node overlaps the range (other messages must not).
		if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) return node === this.startContainer;
		return false;
	}
	toString(): string {
		const text = this.startContainer.textContent ?? "";
		return this.startContainer === this.endContainer ? text.slice(this.startOffset, this.endOffset) : text.slice(this.startOffset);
	}
	getBoundingClientRect() { return { left: 10, top: 10, right: 100, bottom: 30, width: 90, height: 20, x: 10, y: 10, toJSON() {} }; }
	getClientRects() { return [this.getBoundingClientRect()]; }
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

const state: SideThreadState = {
	threadId: "side_parent", segmentId: "lesson",
	messages: [
		{ id: "msg_q", role: "user", text: "Why continuous?", at: "2026-11-21T00:00:01Z" },
		{ id: "msg_1", role: "assistant", text: "Because it is continuous.", at: "2026-11-21T00:00:02Z" },
	],
	answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" },
};

class TestDOMRect {
	constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
	get left() { return this.x; }
	get top() { return this.y; }
	get right() { return this.x + this.width; }
	get bottom() { return this.y + this.height; }
}

async function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const { window: win, document: doc } = dom;
	const rect = { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON() {} };
	const style = () => ({ userSelect: "auto", overflowX: "visible", overflowY: "visible" });
	win.HTMLElement.prototype.getBoundingClientRect = () => rect;
	win.HTMLElement.prototype.focus = function () {};
	let currentRange: TestRange | null = null;
	const selection = {
		isCollapsed: false, rangeCount: 1,
		anchorNode: null as Node | null, anchorOffset: 0,
		focusNode: null as Node | null, focusOffset: 0,
		getRangeAt: () => currentRange!,
		removeAllRanges() { currentRange = null; this.isCollapsed = true; },
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	Object.assign(win, { getSelection: () => selection });
	(doc as unknown as { createRange: () => Range }).createRange = () => new TestRange(doc.body, 0, doc.body, 0, doc.body) as unknown as Range;
	const raf = (cb: (t: number) => void) => setTimeout(() => cb(0), 0) as unknown as number;
	Object.assign(win, {
		innerWidth: 1400, innerHeight: 900, getComputedStyle: style,
		requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id),
		NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
	});
	const overrides: Record<string, unknown> = {
		window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
		Event: win.Event, CustomEvent: win.CustomEvent, MutationObserver: win.MutationObserver,
		NodeFilter: (win as unknown as { NodeFilter: unknown }).NodeFilter, getComputedStyle: style,
		requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id), DOMRect: TestDOMRect,
	};
	const saved = new Map(Object.keys(overrides).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

	const { createRoot } = await import("react-dom/client");
	const root: Root = createRoot(doc.getElementById("root")!);
	const nestedCalls: unknown[][] = [];
	await act(async () => {
		root.render(<SideThreadPopover state={state} chatId="chat_1" composer={() => null} focused
			onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}}
			openNested={(parentThreadId, passage, anchor) => { nestedCalls.push([parentThreadId, passage, anchor]); }} />);
	});
	const helper = doc.querySelector<HTMLElement>('[data-testid="side-helper-message"]')!;
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	return {
		doc, helper, nestedCalls,
		async select(textNode: Node, from: number, to: number) {
			currentRange = new TestRange(textNode, from, textNode, to, textNode.parentElement ?? textNode);
			selection.setBaseAndExtent(textNode, from, textNode, to);
			await act(async () => { doc.dispatchEvent(new win.Event("selectionchange")); });
			// observeSelectionActions schedules the toolbar through setTimeout +
			// requestAnimationFrame; poll until React has painted the portal.
			for (let i = 0; i < 50 && !doc.querySelector('[data-testid="selection-toolbar"]'); i++) {
				await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
			}
		},
	};
}

describe("nested follow-up UI inside a follow-up window", () => {
	it("marks helper answers as selection sources so the scoped toolbar can capture them", async () => {
		const { helper } = await fixture();
		assert.equal(helper.getAttribute("data-source-message-id"), "msg_1");
	});

	it("shows the nested Follow up action above the focused popover (z-index 70 > 61)", async () => {
		const f = await fixture();
		const textNode = f.helper.querySelector("p")!.firstChild!;
		assert.equal(textNode.textContent, "Because it is continuous.");
		await f.select(textNode, 0, 7);
		const toolbar = f.doc.querySelector<HTMLElement>('[data-testid="selection-toolbar"]');
		assert.ok(toolbar, "the selection toolbar is portaled to the body");
		assert.ok(toolbar!.classList.contains("z-[70]"), toolbar!.className);
		assert.ok(toolbar!.querySelector('[data-testid="side-nested-follow-up"]'), "Follow up is offered for a follow-up answer");
		const popover = f.doc.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		assert.equal(popover.style.zIndex, "61", "the focused popover is at z-index 61");
		assert.ok(70 > Number(popover.style.zIndex), "the toolbar paints above the popover");
	});

	it("opens a nested follow-up with a plain quote when Follow up is clicked", async () => {
		const f = await fixture();
		await f.select(f.helper.querySelector("p")!.firstChild!, 0, 7);
		const action = f.doc.querySelector<HTMLElement>('[data-testid="side-nested-follow-up"]')!;
		await act(async () => { action.dispatchEvent(new f.doc.defaultView!.Event("click", { bubbles: true })); });
		assert.equal(f.nestedCalls.length, 1);
		const [parentThreadId, passage] = f.nestedCalls[0]! as [string, { text: string; parentThreadId?: string; sourceMessageId: string }];
		assert.equal(parentThreadId, "side_parent", "the branch records its parent thread");
		assert.equal(passage.text, "Because");
		assert.equal(passage.sourceMessageId, "msg_1");
		assert.equal(passage.parentThreadId, "side_parent", "the quoted passage is a plain nested quote");
		// A nested quote has no native source link — it is just a blockquote.
		const nestedState: SideThreadState = { ...state, threadId: "side_nested", parentThreadId: "side_parent",
			pendingPassage: { text: "Because", sourceMessageId: "msg_1", parentThreadId: "side_parent" } };
		const nested = renderToStaticMarkup(<SideThreadBody state={nestedState}
			onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} />);
		const nestedDoc = parseHTML(`<html><body>${nested}</body></html>`).document;
		assert.ok(nestedDoc.querySelector("blockquote"), "nested quote renders as a plain blockquote");
		assert.equal(nestedDoc.querySelector('[data-testid="side-passage-link"]'), null, "no source link on a nested quote");
	});
});
