/**
 * T159 UI: a file whose topic digest failed or is still running shows that state on the file,
 * and the Retry action calls back with that file's id (the page wires it to the existing
 * `understand-material` library action). Both entry points — the subject-page card and the
 * Files table menu — are covered here. linkedom, never jsdom (swarm/DECISIONS.md).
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
const { FilesTable } = await import("../components/study/files-table.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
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
		fetch: async () => ({ ok: true, json: async () => ({ notebooks: [] }) }) as Response,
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

function click(target: Element): void {
	act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
}

describe("SubjectFiles topic retry (T159)", () => {
	it("renders the pending badge, reason tooltip and file-named Retry only where needed", () => {
		const { library, material } = fixture();
		const html = renderToStaticMarkup(React.createElement(SubjectFiles, {
			library, subjectId: library.subjects[0]!.id, files: [material], progress: [],
			onRetryTopics: () => {},
		}));
		const doc = parseHTML(`<html><body>${html}</body></html>`);
		const badge = doc.document.querySelector('[data-testid="topics-pending"]');
		assert.match(badge?.textContent ?? "", /Topics pending: retry/);
		assert.equal(badge?.getAttribute("title"), "The topic finder did not submit.", "the failure reason is shown on the badge");
		const button = doc.document.querySelector('[data-testid="topic-retry"]')!;
		assert.ok(button, "the retry action is visible");
		assert.equal(button.getAttribute("aria-label"), `Retry finding topics for ${material.fileName}`);
		assert.equal(button.getAttribute("title"), "The topic finder did not submit.", "the failure reason is shown on the retry control");

		// A host with no callback must not render a Retry button that silently does nothing.
		const dead = parseHTML(`<html><body>${renderToStaticMarkup(React.createElement(SubjectFiles, {
			library, subjectId: library.subjects[0]!.id, files: [material], progress: [],
		}))}</body></html>`);
		assert.equal(dead.document.querySelector('[data-testid="topic-retry"]'), null);

		const healthy = { ...material, digest: { status: "done" as const, at: "2026-11-30T00:00:00Z" } };
		const okHtml = renderToStaticMarkup(React.createElement(SubjectFiles, {
			library: { ...library, materials: [healthy] }, subjectId: library.subjects[0]!.id, files: [healthy], progress: [],
			onRetryTopics: () => {},
		}));
		const okDoc = parseHTML(`<html><body>${okHtml}</body></html>`);
		assert.equal(okDoc.document.querySelector('[data-testid="topics-pending"]'), null);
	});

	it("keeps the indicator visible with a disabled Retry while the digest is pending", () => {
		const { library, material } = fixture();
		const pending = { ...material, digest: { status: "pending" as const, at: "2026-11-30T00:00:00Z" } };
		const html = renderToStaticMarkup(React.createElement(SubjectFiles, {
			library: { ...library, materials: [pending] }, subjectId: library.subjects[0]!.id, files: [pending], progress: [],
			onRetryTopics: () => {},
		}));
		const doc = parseHTML(`<html><body>${html}</body></html>`);
		// 01-T176 review: the last-known digest state stays visible; no wait label.
		assert.match(doc.document.querySelector('[data-testid="topics-pending"]')?.textContent ?? "", /Topics pending/);
		assert.doesNotMatch(doc.document.querySelector('[data-testid="topics-pending"]')?.textContent ?? "", /Retrying…/);
		const button = doc.document.querySelector('[data-testid="topic-retry"]')!;
		assert.ok(button, "the pending file still has a retry control");
		assert.ok(button.hasAttribute("disabled"), "the retry cannot be clicked twice while it runs");
		assert.equal(button.getAttribute("aria-busy"), "true", "the inert state is announced without a wait label");
		assert.equal(button.textContent, "Retry", "the action label is stable");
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
		click(button);
		assert.deepEqual(calls, [material.id]);
		act(() => { root.unmount(); });
		host.remove();
	});
});

describe("FilesTable topic retry (T159)", () => {
	it("the menu's Retry action dispatches understand-material for that file", async () => {
		const { library, material } = fixture();
		const calls: unknown[] = [];
		const host = document.createElement("div");
		document.body.append(host);
		const root: Root = createRoot(host);
		await act(async () => {
			root.render(React.createElement(ServerEventsProvider, {
				connect: () => ({ close() {}, onOpen() {}, onEvent() {} }),
				children: React.createElement(FilesTable, {
					library, subjectId: library.subjects[0]!.id, files: [material], topicPage: false,
					act: async (body: unknown) => { calls.push(body); }, onMessage: () => {},
				}),
			}));
		});
		const menu = host.querySelector('[data-testid="file-menu"]')!;
		assert.ok(menu, "the file has an actions menu");
		click(menu);
		const retry = host.querySelector('[data-testid="file-action-retry-topics"]')!;
		assert.ok(retry, "the menu offers a retry on a failed file");
		assert.equal(retry.getAttribute("aria-label"), `Retry finding topics for ${material.fileName}`);
		assert.equal(retry.getAttribute("title"), "The topic finder did not submit.", "the reason is shown on the table retry");
		click(retry);
		assert.deepEqual(calls, [{ action: "understand-material", id: material.id }]);
		act(() => { root.unmount(); });
		host.remove();
	});
});
