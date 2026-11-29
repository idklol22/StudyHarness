/**
 * T159 UI: a file whose topic digest failed shows "Topics pending: retry",
 * and the Retry action calls back with that file's id (the page wires it to
 * the existing `understand-material` library action). linkedom, never jsdom.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "react-dom/client";
import type { Library, Material } from "../src/core/study/model.ts";

const { createRoot } = await import("react-dom/client");
const { SubjectFiles } = await import("../components/study/subject-files.tsx");
const { emptyLibrary, createSubject, addMaterial } = await import("../src/core/study/model.ts");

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

function fixture(): { library: Library; material: Material } {
	const subject = createSubject(emptyLibrary(), "Algorithms");
	const added = addMaterial(subject.library, {
		sha256: "b".repeat(64), fileName: "lecture.pdf", pageCount: 12, bytes: 100,
		scope: { subjectId: subject.subject.id },
	});
	const material = { ...added.material, digest: { status: "failed" as const, at: "2026-11-30T00:00:00Z", error: "The topic finder did not submit." } };
	return { library: { ...added.library, materials: [material] }, material };
}

describe("SubjectFiles topic retry (T159)", () => {
	it("renders the pending badge and Retry button only on a failed file", () => {
		const { library, material } = fixture();
		const html = renderToStaticMarkup(React.createElement(SubjectFiles, {
			library, subjectId: library.subjects[0]!.id, files: [material], progress: [],
		}));
		const doc = parseHTML(`<html><body>${html}</body></html>`);
		assert.match(doc.document.querySelector('[data-testid="topics-pending"]')?.textContent ?? "", /Topics pending: retry/);
		assert.ok(doc.document.querySelector('[data-testid="topic-retry"]'), "the retry action is visible");

		const healthy = { ...material, digest: { status: "done" as const, at: "2026-11-30T00:00:00Z" } };
		const okHtml = renderToStaticMarkup(React.createElement(SubjectFiles, {
			library: { ...library, materials: [healthy] }, subjectId: library.subjects[0]!.id, files: [healthy], progress: [],
		}));
		const okDoc = parseHTML(`<html><body>${okHtml}</body></html>`);
		assert.equal(okDoc.document.querySelector('[data-testid="topics-pending"]'), null);
	});

	it("Retry calls back with the file id so the digest can be re-run", async () => {
		const { library, material } = fixture();
		const calls: string[] = [];
		const host = document.createElement("div");
		document.body.append(host);
		const root: Root = createRoot(host);
		await act(async () => {
			root.render(React.createElement(SubjectFiles, {
				library, subjectId: library.subjects[0]!.id, files: [material], progress: [],
				onRetryTopics: (id: string) => { calls.push(id); },
			}));
		});
		const button = host.querySelector('[data-testid="topic-retry"]')!;
		assert.ok(button, "the card has a retry button");
		act(() => { button.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		assert.deepEqual(calls, [material.id]);
		act(() => { root.unmount(); });
		host.remove();
	});
});
