/** T184 UI — search field, hidden badge/menu, show-hidden control, instructor (static render + linkedom). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSubject, emptyLibrary, setHiddenInMap, setInstructor, type Library } from "../src/core/study/model.ts";
import { ShowHiddenControl, SubjectsOverviewView, type SubjectsOverviewViewProps } from "../components/study/subjects-overview.tsx";
import { InstructorField, instructorDecision } from "../components/study/instructor-field.tsx";

function fixture() {
	let lib: Library = emptyLibrary();
	const a = createSubject(lib, "Machine Learning"); lib = a.library;
	const b = createSubject(lib, "Algorithms"); lib = b.library;
	lib = setInstructor(lib, a.subject.id, "Dr. Élise Marchand");
	lib = setHiddenInMap(lib, b.subject.id, true);
	return { lib, a: a.subject.id, b: b.subject.id };
}

function render(over: Partial<SubjectsOverviewViewProps> = {}, fx = fixture()) {
	const { lib } = fx;
	const props: SubjectsOverviewViewProps = {
		library: lib, libraryLoaded: true, progress: {}, pathname: "/subjects", collapsed: false, mounted: false,
		narrow: false, view: "3d", adding: false, graph: null,
		onTogglePanel() {}, onSelectView() {}, onAddSubject() {}, onCancelAdd() {}, onCreateSubject() {}, ...over,
	};
	return parseHTML(`<!doctype html><html><body>${renderToStaticMarkup(<SubjectsOverviewView {...props} />)}</body></html>`).document;
}

describe("subjects overview search, hide and instructor (T184)", () => {
	it("renders the search field and all subjects with no query", () => {
		const doc = render();
		assert.ok(doc.querySelector('[data-testid="subjects-search"]'));
		assert.equal(doc.querySelectorAll('[data-testid^="subject-row-"]').length, 2);
	});
	it("filters instantly and shows the matched field (accent-insensitive instructor)", () => {
		const fx = fixture(); const a = fx.a;
		const doc = render({ query: "elise" }, fx);
		const rows = doc.querySelectorAll('[data-testid^="subject-row-"]');
		assert.equal(rows.length, 1);
		assert.match(doc.querySelector(`[data-testid="subject-match-${a}"]`)?.textContent ?? "", /Instructor: Dr\. Élise/);
	});
	it("shows an honest no-match line", () => {
		assert.ok(render({ query: "zzzz" }).querySelector('[data-testid="subjects-no-match"]'));
	});
	it("shows the instructor under the name and a hidden badge, greyed", () => {
		const fx = fixture(); const { a, b } = fx;
		const doc = render({}, fx);
		assert.match(doc.querySelector(`[data-testid="subject-instructor-${a}"]`)?.textContent ?? "", /Élise/);
		assert.equal(doc.querySelector(`[data-testid="subject-hidden-${b}"]`)?.textContent, "hidden");
		assert.match(doc.querySelector(`[data-testid="subject-row-${b}"]`)?.getAttribute("class") ?? "", /opacity-60/);
		assert.equal(doc.querySelector(`[data-testid="subject-hidden-${a}"]`), null);
	});
	it("Show hidden (n) appears on the 3D map only when something is hidden", () => {
		assert.match(render().querySelector('[data-testid="show-hidden"]')?.textContent ?? "", /Show hidden \(1\)/);
		assert.equal(render({ view: "2d" }).querySelector('[data-testid="show-hidden"]'), null);
		assert.equal(renderToStaticMarkup(<ShowHiddenControl count={0} showing={false} onChange={() => {}} />), "");
	});
	it("instructor field adds, edits and never shows a spinner", () => {
		const empty = parseHTML(`<body>${renderToStaticMarkup(<InstructorField onCommit={() => {}} />)}</body>`).document;
		assert.equal(empty.querySelector('[data-testid="instructor-display"]')?.textContent, "Add instructor");
		const set = parseHTML(`<body>${renderToStaticMarkup(<InstructorField value="Dr. Lee" onCommit={() => {}} />)}</body>`).document;
		assert.equal(set.querySelector('[data-testid="instructor-display"]')?.textContent, "Instructor: Dr. Lee");
		assert.equal(instructorDecision("Dr. Lee", "  Dr.   Lee ", false), null);
		assert.equal(instructorDecision("Dr. Lee", "", false), "");
		assert.equal(instructorDecision("", "Kim", true), null);
		assert.equal(instructorDecision("", " Kim  Park", false), "Kim Park");
	});
});
