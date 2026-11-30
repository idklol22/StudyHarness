/** 01-T164 — the calm inline ghost rows, pill and bulk actions, rendered in linkedom (never jsdom). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { act } from "react";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { groupChats, type ChatLike } from "../components/study/group-chats.ts";
import { SubjectPanelView, subjectRows } from "../components/study/subject-panel.tsx";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
const win = dom.window as unknown as Window & typeof globalThis;
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true, writable: true });
Object.assign(globalThis, {
	window: win,
	self: win, // next/link's idle-callback shim reads `self` when mounting in linkedom
	document: dom.document,
	HTMLElement: win.HTMLElement,
	Element: win.Element,
	Event: win.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
	fetch: async () => ({ ok: true, json: async () => ({}) }) as Response,
});

function fixture(): { lib: Library; a: string; b: string; parent: string } {
	let lib = emptyLibrary();
	const a = createSubject(lib, "Alpha"); lib = a.library;
	const b = createSubject(lib, "Beta"); lib = b.library;
	const parent = createTopic(lib, a.subject.id, "Basics"); lib = parent.library;
	const other = createTopic(lib, a.subject.id, "Advanced"); lib = other.library;
	const cells = createTopic(lib, b.subject.id, "Cells"); lib = cells.library;
	const files = [
		{ id: "m1", scope: { subjectId: a.subject.id }, fileName: "notes.pdf" },
		{ id: "m2", scope: { subjectId: a.subject.id }, fileName: "handout.pdf" },
	].map((m) => ({ ...m, sha256: "a".repeat(64), pageCount: 10, bytes: 1, addedAt: "2026-01-01" }));
	lib = {
		...lib,
		materials: files as Library["materials"],
		suggestions: [
			{ id: "g1", materialId: "m1", createdAt: "2026-02-01", topics: [{ name: "Cell division", pages: { from: 1, to: 10 }, summary: "Mitosis in detail", ideas: [], parentTopicId: parent.topic.id }] },
			{ id: "g2", materialId: "m2", createdAt: "2026-02-02", topics: [{ name: "Membranes", pages: { from: 1, to: 4 }, summary: "", ideas: [], linkTo: { kind: "topic", id: cells.topic.id } }] },
		],
	};
	return { lib, a: a.subject.id, b: b.subject.id, parent: parent.topic.id };
}

interface Calls {
	accept: string[];
	dismiss: string[];
	addAll: number;
	dismissAll: number;
}

function Harness({ lib, a, parent, calls }: { lib: Library; a: string; parent: string; calls: Calls }) {
	const [visible, setVisible] = React.useState(true);
	const rows = subjectRows(lib, groupChats<ChatLike>(lib, []));
	return (
		<SubjectPanelView
			rows={rows}
			library={lib}
			expanded={new Set([a, parent])}
			pathname="/"
			adding=""
			onToggle={() => {}}
			onAddSubject={() => {}}
			onAddTopic={() => {}}
			onNewChat={() => {}}
			onCancelAdd={() => {}}
			onCreateSubject={() => {}}
			onCreateTopic={() => {}}
			onChanged={() => {}}
			ghostsVisible={visible}
			onToggleGhosts={() => setVisible((v) => !v)}
			onAcceptSuggestion={(id) => { calls.accept.push(id); }}
			onDismissSuggestion={(id) => { calls.dismiss.push(id); }}
			onAcceptAll={() => { calls.addAll++; }}
			onDismissAll={() => { calls.dismissAll++; }}
		/>
	);
}

async function mount(lib: Library, a: string, parent: string) {
	const calls: Calls = { accept: [], dismiss: [], addAll: 0, dismissAll: 0 };
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => { root.render(<Harness lib={lib} a={a} parent={parent} calls={calls} />); });
	const click = async (element: Element) => { await act(async () => { element.dispatchEvent(new win.Event("click", { bubbles: true })); }); };
	const key = async (element: Element, value: string) => {
		const event = new win.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value });
		await act(async () => { element.dispatchEvent(event); });
	};
	return {
		calls, host,
		ghosts: () => [...host.querySelectorAll('[data-testid="ghost-row"]')],
		click, key,
		async unmount() { await act(async () => { root.unmount(); }); host.remove(); },
	};
}

describe("inline suggestion ghosts", () => {
	it("puts a ghost after its parent's topics, keeps a top-level ghost, and uses only quiet tokens", async () => {
		const f = fixture();
		const view = await mount(f.lib, f.a, f.parent);
		try {
			const ghosts = view.ghosts();
			assert.equal(ghosts.length, 2);
			const nested = view.host.querySelector<HTMLElement>('[data-suggestion-id="g1"]')!;
			const top = view.host.querySelector<HTMLElement>('[data-suggestion-id="g2"]')!;
			const order = [...view.host.querySelectorAll('[data-testid^="topic-"], [data-testid="ghost-row"]')].map((el) => el.getAttribute("data-testid"));
			assert.ok(order.indexOf(`topic-${f.parent}`) < order.indexOf("ghost-row"), "the ghosts follow their parent topics");
			assert.match(nested.getAttribute("class") ?? "", /border-dashed/);
			assert.match(nested.getAttribute("class") ?? "", /text-\[13px\]/);
			assert.equal(nested.getAttribute("title"), "Mitosis in detail", "the reason is the hover title");
			assert.equal(top.getAttribute("data-suggestion-id"), "g2");
			assert.match(top.textContent ?? "", /same as Beta › Cells/, "a resolved link gets a quiet chip");
			assert.match(view.host.innerHTML, /min-h-8/);
			assert.match(view.host.innerHTML, /ml-5[^\"]*border-l border-border\/60 pl-2/, "ghosts live in the topic container");
			assert.equal(view.host.querySelector('[data-testid="suggestions-card"]'), null, "no card is rendered");
			assert.equal(view.host.querySelector('[data-testid="suggestions-pill"]')?.textContent, "2 suggestions");
		} finally { await view.unmount(); }
	});

	it("hover-only accept/dismiss controls call the right callbacks; Enter accepts and Delete dismisses", async () => {
		const f = fixture();
		const view = await mount(f.lib, f.a, f.parent);
		try {
			const ghost = view.host.querySelector<HTMLElement>('[data-suggestion-id="g1"]')!;
			const accept = ghost.querySelector<HTMLElement>('[data-testid="ghost-accept"]')!;
			const dismiss = ghost.querySelector<HTMLElement>('[data-testid="ghost-dismiss"]')!;
			assert.equal(accept.getAttribute("aria-label"), "Accept suggestion: Cell division");
			assert.equal(dismiss.getAttribute("aria-label"), "Dismiss suggestion: Cell division");
			assert.match(accept.getAttribute("class") ?? "", /opacity-0/);
			assert.match(accept.getAttribute("class") ?? "", /group-hover:opacity-100/);
			assert.match(accept.getAttribute("class") ?? "", /max-sm:opacity-100/);
			await view.click(accept);
			await view.click(dismiss);
			assert.deepEqual(view.calls.accept, ["g1"]);
			assert.deepEqual(view.calls.dismiss, ["g1"]);
			await view.key(ghost, "Enter");
			await view.key(ghost, "Delete");
			assert.deepEqual(view.calls.accept, ["g1", "g1"]);
			assert.deepEqual(view.calls.dismiss, ["g1", "g1"]);
			await view.key(accept, "Enter"); // child buttons own their keys
			assert.equal(view.calls.accept.length, 2);
		} finally { await view.unmount(); }
	});

	it("the pill hides the rows but stays, and the bulk buttons fire straight away", async () => {
		const f = fixture();
		const view = await mount(f.lib, f.a, f.parent);
		try {
			await view.click(view.host.querySelector('[data-testid="suggestions-add-all"]')!);
			await view.click(view.host.querySelector('[data-testid="suggestions-dismiss-all"]')!);
			assert.equal(view.calls.addAll, 1);
			assert.equal(view.calls.dismissAll, 1);
			const pill = view.host.querySelector('[data-testid="suggestions-pill"]')!;
			assert.equal(pill.getAttribute("aria-expanded"), "true");
			await view.click(pill);
			assert.equal(view.ghosts().length, 0, "hidden rows are absent");
			assert.ok(view.host.querySelector('[data-testid="suggestions-pill"]'), "the pill stays");
			assert.equal(view.host.querySelector('[data-testid="suggestions-add-all"]'), null);
			assert.equal(pill.getAttribute("aria-expanded"), "false");
			await view.click(pill);
			assert.equal(view.ghosts().length, 2);
		} finally { await view.unmount(); }
	});

	it("an empty library has neither pill nor ghosts", async () => {
		const f = fixture();
		const view = await mount({ ...f.lib, suggestions: [] }, f.a, f.parent);
		try {
			assert.equal(view.host.querySelector('[data-testid="suggestions-pill"]'), null);
			assert.equal(view.ghosts().length, 0);
		} finally { await view.unmount(); }
	});
});
