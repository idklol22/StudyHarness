/**
 * 02-T161 UI: the topic tree (shared 36px-indent primitives, keyboard, localStorage), the "+" subtopic
 * action, Make-subtopic promotion, delete-dialog options and the suggestion editor's parent select.
 * linkedom, never jsdom (swarm/DECISIONS.md).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "react-dom/client";
import { createSubject, createTopic, emptyLibrary, type Library } from "../src/core/study/model.ts";
import { mergeIdeas, setIdeas } from "../src/core/study/ideas.ts";
import { treeRowLayout } from "../components/tree-presentation.tsx";

const { createRoot } = await import("react-dom/client");
const { TopicTree } = await import("../components/study/topic-tree.tsx");
const { IdeasSection, SuggestionsCard } = await import("../components/study/suggestions-card.tsx");

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
const storage = new Map<string, string>();

before(() => {
	const localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => { storage.set(k, String(v)); },
		removeItem: (k: string) => { storage.delete(k); },
		clear: () => storage.clear(),
	};
	for (const [key, value] of Object.entries({
		window: dom.window, self: dom.window, document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
		HTMLSelectElement: dom.window.HTMLSelectElement, Event: dom.window.Event,
		localStorage, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
});
after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

function fixture() {
	let lib = emptyLibrary();
	const s = createSubject(lib, "OS"); lib = s.library;
	const a = createTopic(lib, s.subject.id, "Algorithms"); lib = a.library;
	const b = createTopic(lib, s.subject.id, "Search", a.topic.id); lib = b.library;
	const c = createTopic(lib, s.subject.id, "Binary search", b.topic.id); lib = c.library;
	const x = createTopic(lib, s.subject.id, "Sorting"); lib = x.library;
	return { lib, subjectId: s.subject.id, a: a.topic, b: b.topic, c: c.topic, x: x.topic };
}

async function mount(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root: Root = createRoot(host);
	await act(async () => { root.render(node); });
	return {
		host, root,
		find: (selector: string) => host.querySelector(selector),
		all: (selector: string) => Array.from(host.querySelectorAll(selector)),
		click: (el: Element | null) => { assert.ok(el, "element to click"); act(() => { el!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); }); },
		focus: (el: Element | null) => {
			assert.ok(el, "element to focus");
			act(() => {
				(el as HTMLElement).focus?.();
				el!.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
			});
		},
		key: (el: Element, value: string) => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value });
			act(() => { el.dispatchEvent(event); });
		},
		type: (el: Element | null, value: string) => {
			assert.ok(el, "input to type into");
			act(() => { (el as HTMLInputElement).value = value; });
		},
		done: async () => { await act(async () => { root.unmount(); }); host.remove(); },
	};
}

const treeProps = (f: ReturnType<typeof fixture>, bodies: unknown[], overrides: Partial<React.ComponentProps<typeof TopicTree>> = {}) => ({
	library: f.lib, subjectId: f.subjectId,
	act: async (body: unknown) => { bodies.push(body); return { library: f.lib }; },
	onLibrary: () => {},
	...overrides,
});

describe("TopicTree", () => {
	it("renders role=tree, default-collapsed rows and the shared TreeRow layout", () => {
		const f = fixture(); storage.clear();
		const html = renderToStaticMarkup(React.createElement(TopicTree, treeProps(f, [])));
		const doc = parseHTML(`<html><body>${html}</body></html>`);
		assert.equal(doc.document.querySelector('[role="tree"]')?.getAttribute("aria-label"), "Topics");
		const rows = Array.from(doc.document.querySelectorAll("[data-topic-id]"));
		assert.deepEqual(rows.map((r) => r.getAttribute("data-topic-id")), [f.a.id, f.x.id], "nested topics start collapsed");
		assert.equal(rows[0]?.getAttribute("tabindex"), "0", "the first visible row is the tab stop when nothing is focused");
		assert.equal(rows[1]?.getAttribute("tabindex"), "-1", "the other rows use roving tabindex");
		for (const row of rows) {
			assert.ok(row.getAttribute("class")?.includes(treeRowLayout({ depth: 0 }).className), "uses the shared row primitive");
			assert.equal(row.getAttribute("role"), "treeitem");
		}
		assert.equal(doc.document.querySelector(`[data-topic-id="${f.a.id}"]`)?.getAttribute("aria-expanded"), "false", "with no active topic everything starts collapsed");
		const first = rows[0]!;
		const trailing = first.querySelector('[data-testid="topic-file-count"]')?.parentElement;
		assert.match(trailing?.getAttribute("class") ?? "", /focus-within:opacity-100/, "hover controls stay visible when focused (review #4)");
		assert.doesNotMatch(trailing?.getAttribute("class") ?? "", /focus-visible:opacity-100/);
		assert.match(first.querySelector('[aria-label^="Toggle"]')?.getAttribute("class") ?? "", /\[&>svg\]:motion-reduce:transition-none/, "the chevron is instant under reduced motion");
	});

	it("expands and collapses by disclosure click and by keyboard, at 36px per depth", async () => {
		const f = fixture(); storage.clear();
		const ui = await mount(React.createElement(TopicTree, treeProps(f, [])));
		const at = (id: string) => ui.find(`[data-topic-id="${id}"]`);
		ui.click(ui.find(`[data-topic-id="${f.a.id}"] [aria-label="Toggle ${f.a.name}"]`));
		assert.ok(at(f.b.id), "the child appears after expanding");
		const bRow = at(f.b.id)!;
		assert.equal(bRow.getAttribute("data-depth"), "1");
		const spacer = bRow.querySelector("span[aria-hidden='true']") as HTMLElement | null;
		assert.match(spacer?.getAttribute("style") ?? "", /width:\s*32px/, "depth 1 indents 36px including the gap");
		ui.click(ui.find(`[data-topic-id="${f.b.id}"] [aria-label="Toggle ${f.b.name}"]`));
		assert.ok(at(f.c.id), "the grandchild appears");
		assert.equal(at(f.c.id)?.getAttribute("data-depth"), "2");
		assert.match((at(f.c.id)!.querySelector("span[aria-hidden='true']") as HTMLElement).getAttribute("style") ?? "", /width:\s*68px/);

		const tree = ui.find('[role="tree"]')!;
		ui.focus(bRow); // focus the row so arrow keys have a target
		ui.key(tree, "ArrowLeft"); // collapse b (it is open)
		assert.equal(!!at(f.c.id), false, "ArrowLeft collapses");
		ui.key(tree, "ArrowLeft"); // move to parent a
		ui.key(tree, "ArrowRight");
		assert.equal(!!at(f.b.id), true, "ArrowRight expands");
		ui.focus(at(f.b.id));
		ui.key(tree, "Enter");
		assert.equal(at(f.b.id)?.getAttribute("aria-expanded"), "true", "Enter toggles");
		await ui.done();
	});

	it("restores open ids from localStorage and persists toggles per subject", async () => {
		const f = fixture();
		storage.set(`lh.topictree.${f.subjectId}`, JSON.stringify([f.a.id, f.b.id]));
		const ui = await mount(React.createElement(TopicTree, treeProps(f, [])));
		assert.ok(ui.find(`[data-topic-id="${f.c.id}"]`), "a stored path is expanded on mount");
		ui.click(ui.find(`[data-topic-id="${f.b.id}"] [aria-label="Toggle ${f.b.name}"]`));
		const saved = JSON.parse(storage.get(`lh.topictree.${f.subjectId}`)!) as string[];
		assert.ok(!saved.includes(f.b.id), "collapsing is persisted");
		assert.ok(saved.includes(f.a.id), "the other open ids survive");
		await ui.done();
	});

	it("the hover '+' creates a subtopic with parentId; Enter/Escape drive the inline input", async () => {
		const f = fixture(); storage.clear();
		const bodies: unknown[] = [];
		const ui = await mount(React.createElement(TopicTree, treeProps(f, bodies)));
		ui.click(ui.find(`[data-topic-id="${f.a.id}"] [data-testid="topic-add-subtopic"]`));
		const input = ui.find('[data-testid="subtopic-name"]');
		assert.ok(input, "an inline input opens under the row");
		ui.type(input, "Heaps");
		ui.key(input!, "Enter");
		await act(async () => { await Promise.resolve(); });
		assert.deepEqual(bodies, [{ action: "create-topic", subjectId: f.subjectId, name: "Heaps", parentId: f.a.id }]);
		assert.equal(ui.find(`[data-topic-id="${f.a.id}"]`)?.getAttribute("aria-expanded"), "false", "Enter in the inline input does not bubble into the tree's toggle (review #2)");
		ui.click(ui.find(`[data-topic-id="${f.a.id}"] [data-testid="topic-add-subtopic"]`));
		ui.key(ui.find('[data-testid="subtopic-name"]')!, "Escape");
		assert.equal(ui.find('[data-testid="subtopic-name"]'), null, "Escape cancels");
		await ui.done();
	});

	it("the ellipsis menu offers Move to… and Delete… and opens the delete dialog", async () => {
		const f = fixture(); storage.clear();
		const ui = await mount(React.createElement(TopicTree, treeProps(f, [])));
		ui.click(ui.find(`[data-topic-id="${f.a.id}"] [data-testid="topic-menu"]`));
		assert.ok(ui.find('[data-testid="topic-move"]'), "Move to… is offered");
		ui.click(ui.find('[data-testid="topic-delete"]'));
		const dialog = document.querySelector('[data-testid="topic-delete-dialog"]');
		assert.ok(dialog, "the T160 delete dialog opens");
		assert.match(dialog?.textContent ?? "", /Delete Algorithms\?/);
		const modes = Array.from(document.querySelectorAll('[data-testid^="topic-delete-mode-"]'));
		assert.deepEqual(modes.map((m) => m.getAttribute("data-testid")), ["topic-delete-mode-promote", "topic-delete-mode-cascade"]);
		assert.match(dialog?.textContent ?? "", /subtopics and .* files/);
		await ui.done();
	});

	it("leaves Enter on the nested topic link to the link (review #3)", async () => {
		const f = fixture(); storage.clear();
		const ui = await mount(React.createElement(TopicTree, treeProps(f, [])));
		const link = ui.find(`[data-topic-id="${f.a.id}"] a`)!;
		assert.ok(link, "the row contains a topic link");
		ui.key(link, "Enter");
		assert.equal(ui.find(`[data-topic-id="${f.a.id}"]`)?.getAttribute("aria-expanded"), "false", "Enter on the link does not toggle the row");
		await ui.done();
	});

	it("offers an enabled Add topic button in the empty state (review #5)", async () => {
		const f = fixture(); storage.clear();
		const empty: Library = { ...f.lib, topics: [], materials: [] };
		const bodies: unknown[] = [];
		const ui = await mount(React.createElement(TopicTree, treeProps({ ...f, lib: empty }, bodies)));
		assert.ok(ui.find('[data-testid="topic-tree-empty"]'), "the empty line is shown");
		const add = ui.find('[data-testid="topic-tree-add"]');
		assert.ok(add, "the empty state still offers an Add topic button");
		ui.click(add);
		assert.ok(ui.find('[data-testid="topic-name"]'), "the inline root input opens");
		await ui.done();
	});

	it("a library refresh does not undo a manual collapse (review #10)", async () => {
		const f = fixture(); storage.clear();
		const bodies: unknown[] = [];
		const props = (library: Library) => ({
			library, subjectId: f.subjectId, activeTopicId: f.b.id,
			act: async (body: unknown) => { bodies.push(body); return { library }; },
			onLibrary: () => {},
		});
		const ui = await mount(React.createElement(TopicTree, props(f.lib)));
		assert.ok(ui.find(`[data-topic-id="${f.c.id}"]`), "the active path starts expanded");
		ui.click(ui.find(`[data-topic-id="${f.b.id}"] [aria-label="Toggle ${f.b.name}"]`));
		assert.equal(!!ui.find(`[data-topic-id="${f.c.id}"]`), false, "manually collapsed");
		await act(async () => { ui.root.render(React.createElement(TopicTree, props({ ...f.lib }))); });
		assert.equal(!!ui.find(`[data-topic-id="${f.c.id}"]`), false, "a file/chat refresh keeps the collapse");
		await ui.done();
	});
});

describe("02-T161 idea and suggestion controls", () => {
	it("Make subtopic posts promote-idea and shows the redirect line; failures show the API error", async () => {
		const f = fixture();
		let lib: Library = setIdeas(f.lib, { subjectId: f.subjectId, topicId: f.x.id }, mergeIdeas([], [
			{ name: "Quicksort", summary: "Pivot and partition." },
		], (() => { let n = 0; return () => `idea_${++n}`; })()));
		const calls: Array<{ body: unknown; fail?: boolean }> = [];
		const ui = await mount(React.createElement(IdeasSection, {
			library: lib, subjectId: f.subjectId, topicId: f.x.id, chatTitles: new Map(),
			act: async (body) => {
				const call = calls.shift() ?? { body };
				if (call.fail) return { error: "Choose a topic idea" } as const;
				lib = { ...lib, ideas: undefined } as Library;
				return { library: lib, topic: { id: "new_topic", name: "Quicksort" } };
			},
		}));
		const button = ui.find('[data-testid="make-subtopic"]')!;
		assert.ok(button, "the Make-subtopic button is present on topic ideas");
		assert.equal(button.getAttribute("aria-label"), "Make Quicksort a subtopic");
		ui.click(button);
		await act(async () => { await Promise.resolve(); });
		assert.deepEqual(calls.length, 0);
		assert.match(ui.find('[data-testid="idea-promoted"]')?.textContent ?? "", /Now a subtopic of Sorting/);

		calls.push({ body: {}, fail: true });
		ui.click(ui.find('[data-testid="make-subtopic"]')!);
		await act(async () => { await Promise.resolve(); });
		assert.match(ui.find('[data-testid="idea-promote-error"]')?.textContent ?? "", /Choose a topic idea/);
		await ui.done();
	});

	it("the suggestion editor offers an Under topic select and sends parentTopicId on accept", async () => {
		const f = fixture();
		let lib = f.lib;
		const material = lib.materials[0];
		if (!material) {
			// build a subject-wide file so the suggestion card has something to show
			const { addMaterial } = await import("../src/core/study/model.ts");
			const added = addMaterial(lib, { sha256: "a".repeat(64), fileName: "new.pdf", pageCount: 10, bytes: 1, scope: { subjectId: f.subjectId } });
			lib = added.library;
		}
		const file = lib.materials.find((m) => m.scope.topicId === undefined)!;
		lib = {
			...lib,
			suggestions: [{ id: "sug1", materialId: file.id, createdAt: "2026-11-30T00:00:00Z", topics: [{ name: "Heaps", parentTopicId: f.a.id, pages: { from: 1, to: 10 }, summary: "A tree.", ideas: [{ name: "Heapify", summary: "" }] }] }],
		};
		const bodies: unknown[] = [];
		const ui = await mount(React.createElement(SuggestionsCard, {
			library: lib, subjectId: f.subjectId,
			act: async (body) => { bodies.push(body); },
		}));
		assert.match(ui.find('[data-testid="suggested-parent"]')?.textContent ?? "", /under Algorithms/);
		const select = ui.find('[data-testid="suggestion-parent"]') as HTMLSelectElement;
		assert.ok(select, "the Under topic select is next to the topic select");
		assert.equal(select.value, f.a.id);
		assert.ok(Array.from(select.options).some((o) => o.textContent === "Top level"));
		ui.click(ui.find('[data-testid="accept-suggestion"]'));
		await act(async () => { await Promise.resolve(); });
		const body = bodies[0] as { action: string; edits: Record<string, { parentTopicId?: string }> };
		assert.equal(body.action, "accept-suggestion");
		assert.equal(body.edits[0]!.parentTopicId, f.a.id);
		await ui.done();
	});

	it("the parent chip follows the draft select, not the original suggestion (review #11)", async () => {
		const f = fixture();
		const { addMaterial } = await import("../src/core/study/model.ts");
		let lib = addMaterial(f.lib, { sha256: "a".repeat(64), fileName: "new.pdf", pageCount: 10, bytes: 1, scope: { subjectId: f.subjectId } }).library;
		lib = {
			...lib,
			suggestions: [{ id: "sug1", materialId: lib.materials[0]!.id, createdAt: "2026-11-30T00:00:00Z", topics: [{ name: "Heaps", parentTopicId: f.x.id, pages: { from: 1, to: 10 }, summary: "", ideas: [] }] }],
		};
		const ui = await mount(React.createElement(SuggestionsCard, { library: lib, subjectId: f.subjectId, act: async () => ({}) }));
		assert.match(ui.find('[data-testid="suggested-parent"]')?.textContent ?? "", /under Sorting/);
		const select = ui.find('[data-testid="suggestion-parent"]') as HTMLSelectElement;
		act(() => {
			Object.defineProperty(select, "value", { configurable: true, writable: true, value: f.a.id });
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		assert.match(ui.find('[data-testid="suggested-parent"]')?.textContent ?? "", /under Algorithms/);
		assert.match(ui.find('[data-testid="suggested-parent"]')?.getAttribute("class") ?? "", /rounded-full/, "it is a chip");
		await ui.done();
	});

	it("a host that forwards run's result makes the promoted line link to the topic (reviews #1, #7)", async () => {
		const f = fixture();
		const ideaId = "old_idea", newTopicId = "top_new";
		let lib: Library = setIdeas(f.lib, { subjectId: f.subjectId, topicId: f.x.id }, mergeIdeas([], [
			{ name: "Quicksort", summary: "" },
		], () => ideaId));
		const after: Library = {
			...lib,
			topics: [
				...lib.topics.map((t) => (t.id === f.x.id ? { ...t, ideas: [] } : t)),
				{ ...f.x, id: newTopicId, name: "Quicksort", parentId: f.x.id, ideas: [], promotedFrom: ideaId },
			],
			ideaRedirects: { [ideaId]: newTopicId },
		};
		// Mirrors the fixed ScopePage host: run() updates the library AND returns the result.
		const Host = () => {
			const [library, setLibrary] = React.useState<Library>(lib);
			return React.createElement(IdeasSection, {
				library, subjectId: f.subjectId, topicId: f.x.id, chatTitles: new Map(),
				act: async () => { setLibrary(after); return { library: after, topic: { id: newTopicId, name: "Quicksort" } }; },
			});
		};
		const ui = await mount(React.createElement(Host));
		ui.click(ui.find('[data-testid="make-subtopic"]'));
		await act(async () => { await Promise.resolve(); });
		const link = ui.find('[data-testid="idea-promoted-link"]');
		assert.ok(link, "the promoted line is a link once the host forwards the new library");
		assert.equal(link?.getAttribute("href"), `/subjects/${f.subjectId}/${newTopicId}`);
		await ui.done();
	});

	it("the idea card offers an Open topic link only for a redirected idea id (review #7)", async () => {
		const f = fixture();
		const { IdeaCard } = await import("../components/study/idea-card.tsx");
		const lib: Library = { ...f.lib, ideaRedirects: { old_idea: f.x.id } };
		const picked = { idea: { id: "old_idea", name: "Quicksort", summary: "", files: [], chats: [] }, subject: { id: f.subjectId, name: "OS", href: "", topics: [], ideas: [] } };
		const html = renderToStaticMarkup(React.createElement(IdeaCard, { picked, library: lib, onClose: () => {} }));
		assert.match(html, /data-testid="idea-open-topic"/);
		assert.match(html, new RegExp(`/subjects/${f.subjectId}/${f.x.id}`));
		const plain = renderToStaticMarkup(React.createElement(IdeaCard, { picked: { ...picked, idea: { ...picked.idea, id: "unknown" } }, library: lib, onClose: () => {} }));
		assert.doesNotMatch(plain, /idea-open-topic/, "an unknown id stays a plain idea card");
	});
});
