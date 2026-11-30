/**
 * T180 — adding a subject must actually reach the library and show up in the list.
 *
 * The packaged renderer's add-subject input is mounted only after the "+" click.
 * `autoFocus` alone lost the keystrokes when that click also activated the
 * Electron window, so the form never submitted and no POST was made. The
 * request also has to apply the response's library directly: waiting for a
 * second GET lets an older in-flight refresh put the pre-create list back into
 * the versioned snapshot ("the new subject never appears"). linkedom, never
 * jsdom (swarm/DECISIONS.md).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyLibrary, createSubject } from "../src/core/study/model.ts";
import { postCreateSubject, SubjectsOverviewView, type SubjectsOverviewViewProps } from "../components/study/subjects-overview.tsx";

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();

before(() => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		self: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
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

function response(body: unknown, status = 200): Response {
	return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function props(over: Partial<SubjectsOverviewViewProps> = {}): SubjectsOverviewViewProps {
	const made = createSubject(emptyLibrary(), "Existing");
	return {
		library: made.library,
		libraryLoaded: true,
		progress: {},
		pathname: "/subjects",
		collapsed: false,
		mounted: true,
		narrow: false,
		view: "3d",
		adding: false,
		graph: null,
		onTogglePanel: () => {},
		onSelectView: () => {},
		onAddSubject: () => {},
		onCancelAdd: () => {},
		onCreateSubject: () => {},
		...over,
	};
}

describe("T180 add subject: request", () => {
	it("posts the exact create action and returns the library from the response", async () => {
		const created = createSubject(emptyLibrary(), "Thermodynamics");
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const fetcher = (async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return response({ subject: created.subject, library: created.library });
		}) as typeof fetch;
		const result = await postCreateSubject("Thermodynamics", fetcher);
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(calls.length, 1, "one POST, no follow-up GET to race with the refresh");
		assert.equal(calls[0]!.url, "/api/study/library");
		assert.equal(calls[0]!.init.method, "POST");
		assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { action: "create-subject", name: "Thermodynamics" });
		if (result.ok) assert.ok(result.library.subjects.some((s) => s.name === "Thermodynamics"));
	});

	it("reports a failed POST instead of pretending the subject was added", async () => {
		const fetcher = (async () => response({ error: "Could not change the library." }, 500)) as typeof fetch;
		const result = await postCreateSubject("Nope", fetcher);
		assert.deepEqual(result, { ok: false, error: "Could not change the library." });
	});
});

describe("T180 add subject: input focus and wiring", () => {
	it("focuses the inline input when it mounts, not just via the autoFocus attribute", () => {
		const panel = source("../components/study/subject-panel.tsx");
		assert.match(panel, /useRef<HTMLInputElement>/, "the input has a ref");
		assert.match(panel, /useFocusOnMount\(\(\) => \{ input\.current\?\.focus\(\); \}, \[\]\)/, "focus is applied in the mount commit");
		assert.match(panel, /<input\s+ref=\{input\}/, "the ref is attached to the input");
	});

	it("the + action opens a named input whose form submits the trimmed name", () => {
		const closed = parseHTML(`<html><body>${renderToStaticMarkup(React.createElement(SubjectsOverviewView, props()))}</body></html>`);
		assert.ok(closed.document.querySelector('button[aria-label="New subject"]'), "the + action is visible");
		assert.equal(closed.document.querySelector('input[aria-label="New subject name"]'), null, "the input is closed by default");

		const open = parseHTML(`<html><body>${renderToStaticMarkup(React.createElement(SubjectsOverviewView, props({ adding: true })))}</body></html>`);
		const input = open.document.querySelector('input[aria-label="New subject name"]');
		assert.ok(input, "clicking + opens the inline input");
		assert.equal(input!.getAttribute("placeholder"), "New subject name");
		assert.ok(input!.closest("form"), "Enter submits the form");

		const panel = source("../components/study/subject-panel.tsx");
		assert.match(panel, /onSubmit=\{\(e\) => \{ e\.preventDefault\(\); if \(name\.trim\(\)\) onAdd\(name\.trim\(\)\); \}\}/, "the form forwards the typed name");
	});

	it("paints the new subject row from the library the POST returned", () => {
		const made = createSubject(emptyLibrary(), "Quantum Mechanics");
		const html = renderToStaticMarkup(React.createElement(SubjectsOverviewView, props({ library: made.library, adding: false })));
		const doc = parseHTML(`<html><body>${html}</body></html>`);
		const rows = [...doc.document.querySelectorAll('[data-testid^="subject-row-"]')];
		assert.equal(rows.length, 1);
		assert.match(rows[0]!.textContent ?? "", /Quantum Mechanics/);

		const overview = source("../components/study/subjects-overview.tsx");
		assert.match(overview, /writeSnapshot\("library", result\.library\)/, "the POST payload refreshes the snapshot immediately");
		assert.doesNotMatch(overview, /setAdding\(false\); refresh\(\)/, "no second GET decides whether the row appears");
	});
});
