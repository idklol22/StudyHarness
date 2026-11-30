/**
 * T77 — the /subjects overview. Static render of the PURE view (classic-JSX
 * shim, same as the other UI tests): no router, no browser, no WebGL. What is
 * pinned is the markup a learner sees — the 244px subject-only panel, its two
 * collapse buttons, the 2D/3D pressed states, and the empty/loading copy.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSubject, emptyLibrary, type Library, type Material } from "../src/core/study/model.ts";
import {
	SubjectsOverviewView,
	type SubjectsOverviewViewProps,
} from "../components/study/subjects-overview.tsx";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

function fixture(): { lib: Library; a: string; b: string } {
	let lib = emptyLibrary();
	const first = createSubject(lib, "Machine Learning"); lib = first.library;
	const second = createSubject(lib, "Algorithms"); lib = second.library;
	const material: Material = {
		id: "m1",
		sha256: "a".repeat(64),
		fileName: "notes.pdf",
		pageCount: 8,
		bytes: 100,
		scope: { subjectId: first.subject.id },
		addedAt: "2026-01-01T00:00:00.000Z",
	};
	lib = { ...lib, materials: [material] };
	return { lib, a: first.subject.id, b: second.subject.id };
}

function render(over: Partial<SubjectsOverviewViewProps> = {}, fx = fixture()) {
	const { lib, a, b } = fx;
	const props: SubjectsOverviewViewProps = {
		library: lib,
		libraryLoaded: true,
		progress: { [a]: [{ id: "m1", pageCount: 8, readPages: 3, notedPages: 0 }] },
		pathname: "/subjects",
		collapsed: false,
		mounted: false,
		narrow: false,
		view: "3d",
		adding: false,
		graph: <div data-testid="graph-stub" />,
		onTogglePanel() {},
		onSelectView() {},
		onAddSubject() {},
		onCancelAdd() {},
		onCreateSubject() {},
		...over,
	};
	const html = renderToStaticMarkup(<SubjectsOverviewView {...props} />);
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	return { html, doc, a, b };
}

describe("T77 subjects overview markup", () => {
	it("fills the area right of the rail with an exact 244px, transition-gated panel", () => {
		const { doc } = render();
		const root = doc.querySelector('[data-testid="subjects-overview"]')!;
		assert.equal(root.className, "flex h-dvh min-w-0 bg-background text-foreground");
		const panel = doc.querySelector('[data-testid="subjects-panel"]')!;
		assert.match(panel.className, /w-\[244px\]/);
		assert.match(panel.className, /shrink-0/);
		assert.match(panel.className, /overflow-hidden/);
		assert.match(panel.className, /border-r border-border/);
		assert.doesNotMatch(panel.className, /transition-\[width\]/, "no first-frame animation");

		const mounted = render({ mounted: true }).doc.querySelector('[data-testid="subjects-panel"]')!;
		assert.match(mounted.className, /transition-\[width\] duration-200/);
		const collapsed = render({ collapsed: true }).doc.querySelector('[data-testid="subjects-panel"]')!;
		assert.match(collapsed.className, /w-0 border-r-0/);
		assert.doesNotMatch(collapsed.className, /w-\[244px\]/);
	});

	it("shows one subject-only row per subject: dot, 14px name, 12px meta; no topics or chevrons", () => {
		const { doc, a, b } = render();
		const rows = [...doc.querySelectorAll('[data-testid^="subject-row-"]')];
		assert.equal(rows.length, 2);
		assert.deepEqual(rows.map((r) => r.getAttribute("href")).sort(), [`/subjects/${a}`, `/subjects/${b}`].sort());

		for (const row of rows) {
			assert.match(row.className, /min-h-11/);
			assert.match(row.className, /rounded-lg px-2\.5 py-2/);
			const dot = row.querySelector("span[aria-hidden='true']")!;
			assert.match(dot.className, /size-\[9px\]/);
			assert.match(dot.className, /rounded-full/);
			assert.match(dot.getAttribute("style") ?? "", /^background:hsl\(/);
			assert.ok(row.querySelector(".text-sm.font-semibold"), "14px semibold name");
			assert.ok(row.querySelector(".text-xs.text-muted-foreground"), "12px muted meta");
		}
		const ml = rows.find((r) => r.getAttribute("href") === `/subjects/${a}`)!;
		assert.match(ml.textContent ?? "", /1 file, 3 of 8 pages read/);
		assert.equal(doc.querySelector('[data-testid^="topic-"]'), null, "no nested topics");
		assert.equal(doc.querySelector("[aria-expanded]"), null, "no chevrons");

		const fx = fixture();
		const active = render({ pathname: `/subjects/${fx.a}` }, fx).doc.querySelectorAll('[aria-current="page"]');
		assert.equal(active.length, 1);
		assert.equal(active[0]!.getAttribute("href"), `/subjects/${fx.a}`);
	});

	it("offers a collapse button when open and a Show subjects button when collapsed", () => {
		const open = render().doc;
		assert.ok(open.querySelector('[aria-label="Collapse panel"]'));
		assert.equal(open.querySelector('[aria-label="Show subjects"]'), null);
		assert.ok(open.querySelector('[aria-label="New subject"]'));

		const closed = render({ collapsed: true });
		assert.ok(closed.doc.querySelector('[aria-label="Show subjects"]'), "prepended when the panel is collapsed");
		assert.match(closed.html, /All subjects/);
		const code = source("../components/study/subjects-overview.tsx");
		assert.match(code, /PanelLeftCloseIcon/);
		assert.match(code, /PanelLeftOpenIcon/);
	});

	it("pins the 2D/3D segmented control and both persisted view keys", () => {
		const group = render().doc.querySelector('[role="group"][aria-label="View"]')!;
		const buttons = [...group.querySelectorAll("button")];
		assert.deepEqual(buttons.map((b) => b.textContent), ["2D", "3D"]);
		assert.deepEqual(buttons.map((b) => b.getAttribute("aria-pressed")), ["false", "true"]);
		assert.match(buttons[1]!.className, /bg-primary text-primary-foreground/);
		assert.match(buttons[0]!.className, /text-muted-foreground hover:bg-accent/);
		assert.match(buttons[0]!.className, /size-6/, "24px buttons");

		const two = [...render({ view: "2d" }).doc.querySelectorAll('[role="group"][aria-label="View"] button')];
		assert.deepEqual(two.map((b) => b.getAttribute("aria-pressed")), ["true", "false"]);

		const code = source("../components/study/subjects-overview.tsx");
		assert.match(code, /lh:subjects\.panel-collapsed\.v1/);
		assert.match(code, /lh\.subjects\.graph-view\.v1/);
		assert.match(code, /<Knowledge3D embedded[ />]/);
		assert.match(code, /<SubjectMap library=\{library\} \/>/);
	});

	it("pins the 40px panel header, 60px main header and the graph card", () => {
		const { html } = render();
		assert.match(html, /class="flex h-10 shrink-0 items-center gap-1 px-2\.5"/);
		assert.match(html, /class="flex h-\[60px\] shrink-0 items-center gap-2 border-b border-border px-4"/);
		assert.match(html, /class="flex-1 min-h-0 m-3 relative overflow-hidden rounded-lg border border-border bg-card"/);
		assert.match(html, /data-testid="graph-stub"/);
	});

	it("paints the honest empty copy before the library arrives (never a loading state)", () => {
		const empty = render({ library: emptyLibrary(), progress: {} });
		assert.match(empty.html, /No subjects yet — add one with \+\./);
		assert.equal(empty.doc.querySelectorAll('[data-testid^="subject-row-"]').length, 0);

		const beforeData = render({ library: emptyLibrary(), progress: {}, libraryLoaded: false });
		assert.match(beforeData.html, /No subjects yet — add one with \+\./);
		assert.doesNotMatch(beforeData.html, /Loading subjects/);
		assert.equal(beforeData.doc.querySelectorAll('[data-testid^="subject-row-"]').length, 0);
	});

	it("points an empty graph at the panel's +, never at a chat composer", () => {
		const empty = render({ library: emptyLibrary(), progress: {} });
		const slot = empty.doc.querySelector('[data-testid="subjects-graph-empty"]')!;
		assert.ok(slot, "the container owns the empty copy");
		assert.match(slot.textContent ?? "", /\+ button in the panel/);
		assert.doesNotMatch(empty.html, /Start a chat below/);

		// A non-empty library leaves the graph slot alone.
		assert.equal(render().doc.querySelector('[data-testid="subjects-graph-empty"]'), null);

		// Embedded 3D has its own branch; Home keeps its original copy.
		const code = source("../components/study/knowledge-3d.tsx");
		assert.match(code, /embedded \? EMPTY_EMBEDDED_COPY : EMPTY_HOME_COPY/);
		assert.match(code, /Add a subject with the \+ button in the panel/);
	});

	it("overlays the panel under 720px without a horizontal scroll", () => {
		const { doc } = render({ narrow: true });
		const root = doc.querySelector('[data-testid="subjects-overview"]')!;
		assert.match(root.className, /relative/);
		assert.match(root.className, /min-w-0/);
		const panel = doc.querySelector('[data-testid="subjects-panel"]')!;
		assert.match(panel.className, /absolute left-0 top-0 z-20 h-full w-\[244px\] bg-background/);
		assert.match(source("../components/study/subjects-overview.tsx"), /const NARROW = 720;/);
	});
});
