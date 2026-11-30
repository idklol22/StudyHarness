/** FIX B2 — the Files panel's explorer tree, note search and templates. */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import React, { act, createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { Library, Material, Topic } from "../src/core/index.ts";
import type { NoteTemplate } from "../src/core/study-space/note-templates.ts";

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
		}
		return nextLoad(url, context);
	},
});

const { FilesPanel } = await import("../components/study-space/files-panel.tsx");

type FilesPanelState = {
	width: number; collapsed: boolean; query: string; loading: boolean; narrow: boolean;
	onQueryChange: (value: string) => void; onToggleCollapsed: () => void;
	onResize: (width: number) => void; onResetWidth: () => void; onClose: () => void;
	onNewNote: (subjectId: string) => void;
	onNewNoteFromTemplate?: (subjectId: string, template: NoteTemplate, markdown: string) => void;
	currentSubjectId?: string; currentTag?: string;
};

const material = (id: string, name: string, topicId?: string): Material => ({
	id, sha256: id.repeat(64).slice(0, 64), fileName: name, pageCount: 1, bytes: 10,
	scope: { subjectId: "s1", ...(topicId ? { topicId } : {}) },
	addedAt: "2026-01-01T00:00:00Z", kind: "text",
	meta: { title: name.replace(/\.md$/, "") },
});
const topic: Topic = {
	id: "t1", subjectId: "s1", name: "Linear algebra", parentId: null, order: 0,
	createdAt: "2026-01-01T00:00:00Z", context: "",
};
const library: Library = {
	version: 1,
	subjects: [{ id: "s1", name: "Maths", createdAt: "2026-01-01T00:00:00Z", context: "" }],
	topics: [topic],
	materials: [material("m1", "Vectors.md", "t1"), material("m2", "Notes.md")],
};
const notes = [
	{ id: "m1", title: "Vectors", subjectId: "s1", text: "A vector space has a basis." },
	{ id: "m2", title: "Notes", subjectId: "s1", text: "Meeting about eigenvectors." },
];
const custom: NoteTemplate = { id: "custom", label: "My template", description: "User folder", markdown: "# Custom" };

function state(overrides: Partial<FilesPanelState> = {}): FilesPanelState {
	return {
		width: 280, collapsed: false, query: "", loading: false, narrow: false,
		onQueryChange: () => {}, onToggleCollapsed: () => {}, onResize: () => {},
		onResetWidth: () => {}, onClose: () => {}, onNewNote: () => {},
		...overrides,
	};
}

describe("Files panel explorer tree (SSR)", () => {
	it("shows only subject names by default, with no topic branches", () => {
		const html = renderToStaticMarkup(createElement(FilesPanel, {
			library, state: state({ currentSubjectId: "s1", currentTag: "exam" }),
			onOpenFile: () => {}, notes, userTemplates: [custom],
		}));
		assert.match(html, /aria-label="Toggle Maths"/);
		assert.doesNotMatch(html, /data-testid="topic-node"/);
		assert.doesNotMatch(html, /Linear algebra/);
		assert.doesNotMatch(html, /title="Vectors"/);
		assert.match(html, /Current/);
		assert.match(html, /exam/);
		assert.match(html, /aria-label="Search notes"/);
		assert.match(html, /data-testid="new-note-template"/);
	});

	it("shows a PDF shared by two topics once under its subject", () => {
		const shared = { ...material("m1", "Vectors.pdf", "t1"), id: "m1b", sha256: "a".repeat(64) };
		const first = { ...material("m1", "Vectors.pdf", "t1"), sha256: "a".repeat(64) };
		const sharedLibrary: Library = {
			...library,
			materials: [first, shared, material("m2", "Notes.md")],
		};
		const html = renderToStaticMarkup(createElement(FilesPanel, {
			library: sharedLibrary, state: { ...state(), query: "Vectors" }, onOpenFile: () => {},
		}));
		const rows = html.match(/title="Vectors\.pdf"/g) ?? [];
		assert.equal(rows.length, 1, "one row despite two topic records");
	});

	it("keeps the collapsed rail when the panel is collapsed", () => {
		const html = renderToStaticMarkup(createElement(FilesPanel, {
			library, state: state({ collapsed: true }), onOpenFile: () => {},
		}));
		assert.match(html, /aria-label="Open files"/);
		assert.doesNotMatch(html, /data-testid="topic-node"/);
	});
});

describe("Files panel interactions (mounted)", () => {
	const dom = parseHTML("<html><body></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	let createRoot: typeof import("react-dom/client").createRoot;
	let root: Root;
	let host: HTMLElement;

	before(async () => {
		for (const [key, value] of Object.entries({
			window: dom.window, document: dom.document,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
			requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		({ createRoot } = await import("react-dom/client"));
	});
	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	});
	beforeEach(() => { host = document.createElement("div"); document.body.append(host); });
	afterEach(() => { act(() => { root.unmount(); }); host.remove(); });

	function mount(props: { onNewNoteFromTemplate?: FilesPanelState["onNewNoteFromTemplate"] } = {}) {
		root = createRoot(host);
		act(() => { root.render(createElement(FilesPanel, {
			library, state: state(props), onOpenFile: () => {}, notes, userTemplates: [custom],
		})); });
	}
	function find(selector: string): HTMLElement {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element, selector);
		return element;
	}
	function click(target: HTMLElement) {
		act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
	}

	it("starts collapsed and expands a subject to its files, with no topic rows", () => {
		mount();
		assert.equal(document.querySelector('button[title="Vectors"]'), null, "files are hidden until the subject is opened");
		click(find('[aria-label="Toggle Maths"]'));
		assert.ok(document.querySelector('button[title="Vectors"]'), "the subject's files load on click");
		assert.equal(document.querySelector('[data-testid="topic-node"]'), null, "topics are never rendered");
	});

	it("offers built-in and user templates and calls the creation callback", () => {
		let created = "";
		mount({ onNewNoteFromTemplate: (_subject, template) => { created = template.id; } });
		click(find('[data-testid="new-note-template"]'));
		const options = document.querySelectorAll('[data-testid="template-option"]');
		assert.equal(options.length, 4, "3 built-ins plus the user template");
		act(() => { (options[3] as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
		assert.equal(created, "custom");
	});
});
