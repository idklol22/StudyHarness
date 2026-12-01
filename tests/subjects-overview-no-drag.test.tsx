/**
 * Desktop regression: Electron's -webkit-app-region hit-testing swallows real
 * mouse clicks on controls that sit in (or are not carved out of) a drag
 * surface; element.click() bypasses it, so e2e missed a dead "+". Every
 * interactive Subjects-page control must be .lh-no-drag (self or ancestor)
 * and none may live inside a .lh-drag surface.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSubject, emptyLibrary } from "../src/core/study/model.ts";
import { SubjectsOverviewView, ShowHiddenControl } from "../components/study/subjects-overview.tsx";
import { InlineAdd } from "../components/study/subject-panel.tsx";

const noop = () => {};
function doc(html: string) { return parseHTML(`<html><body>${html}</body></html>`).document; }
function assertClickable(root: ParentNode) {
	const controls = [...root.querySelectorAll("button, input, a, [role=menuitem]")];
	assert.ok(controls.length > 3);
	for (const el of controls) {
		const label = el.getAttribute("aria-label") ?? el.getAttribute("data-testid") ?? el.tagName;
		assert.ok(el.closest(".lh-no-drag"), `${label} must be inside .lh-no-drag`);
		assert.equal(el.closest(".lh-drag"), null, `${label} must not be inside .lh-drag`);
	}
}

describe("Subjects page controls are not drag-region targets", () => {
	it("+ , collapse, search, rows, view toggle, add form, show hidden", () => {
		const lib = createSubject(emptyLibrary(), "Algorithms").library;
		const html = renderToStaticMarkup(
			<SubjectsOverviewView
				library={lib} libraryLoaded progress={{}} pathname="/subjects" collapsed={false} mounted={false}
				narrow={false} view="3d" adding graph={<ShowHiddenControl count={2} showing={false} onChange={noop} />}
				onTogglePanel={noop} onSelectView={noop} onAddSubject={noop} onCancelAdd={noop} onCreateSubject={noop}
			/>,
		);
		const d = doc(html);
		assert.ok(d.querySelector('button[aria-label="New subject"]'));
		assert.ok(d.querySelector('[data-testid="show-hidden"]'));
		assertClickable(d);
	});
	it("inline add form input", () => {
		const d = doc(renderToStaticMarkup(<InlineAdd placeholder="New subject name" onAdd={noop} onCancel={noop} />));
		assert.ok(d.querySelector("input")!.closest(".lh-no-drag"));
	});
});
