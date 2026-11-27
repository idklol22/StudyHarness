/**
 * T136 review: the chat view projects both new tool parts with an
 * `output-available` payload that satisfies the custom renderer gates, and the
 * custom renderers show a muted find list (including the empty line) and a
 * verbatim read_section body with exactly one muted caption.
 */
import React, { type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { projectView, type LhMessage, type StudySpaceApi } from "../src/core/index.ts";
import { FindInLibraryResult, ReadSectionResult } from "../components/chat.tsx";
import { StudySpaceProvider } from "../components/study-space/tile-registry.tsx";

const dom = parseHTML("<html><head></head><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, self: dom.window, document: dom.document,
	HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
});

const space: StudySpaceApi = {
	tiles: [], openTile() {}, closeTile() {}, focusTile() {}, visibleContext: () => [],
};
const render = (node: ReactNode): string => renderToStaticMarkup(<StudySpaceProvider value={space}>{node}</StudySpaceProvider>);

/** Project a persisted tool call + result exactly as projectView does for a settled turn. */
function projectedPart(name: string, details: unknown, text: string) {
	const callId = `call-${name}`;
	const assistant = { id: "a", role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: {} }], stopReason: "toolUse", timestamp: 1 } as unknown as LhMessage;
	const result = { id: `r-${name}`, role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text }], details, isError: false, timestamp: 2 } as unknown as LhMessage;
	return projectView([assistant, result]).flatMap((m) => m.parts).find((p) => p.toolCallId === callId)!;
}

const HIT = {
	subject: "OS & Networks", subjectId: "os", file: "Operating Systems Notes", fileId: "os1",
	section: "Semaphores and mutexes", pages: { from: 5, to: 11 }, score: 1.25,
};

describe("library tool parts use their custom chat UI", () => {
	it("find_in_library renders a muted clickable list, not the generic fallback", () => {
		const details = { tool: "find_in_library", sections: [HIT] };
		const part = projectedPart("find_in_library", details, `Matching sections:\n${HIT.subject} › ${HIT.file}, ${HIT.section}, pp. 5–11`);
		assert.equal(part.type, "tool-find_in_library");
		assert.equal(part.state, "output-available", "the custom renderer's gate is satisfied");
		assert.ok(Array.isArray((part.output as { sections?: unknown }).sections));

		const html = render(<FindInLibraryResult sections={(part.output as { sections: typeof HIT[] }).sections} />);
		assert.match(html, /data-testid="find-in-library-result"/);
		assert.match(html, /text-muted-foreground/, "the list is muted");
		assert.match(html, /OS &amp; Networks › Operating Systems Notes, Semaphores and mutexes, pp\. 5–11/);
		assert.match(html, /data-testid="study-tool-open-tile"/, "each line opens the file on click");
	});

	it("an empty find_in_library result renders the muted empty line", () => {
		const details = { tool: "find_in_library", sections: [] };
		const part = projectedPart("find_in_library", details, "No matching sections.");
		assert.equal(part.state, "output-available");
		const html = render(<FindInLibraryResult sections={[]} />);
		assert.match(html, /data-testid="find-in-library-empty"/);
		assert.match(html, /class="[^"]*text-muted-foreground[^"]*"[^>]*>No matching sections\.</);
	});

	it("read_section renders the shipped section text with exactly one muted caption", () => {
		const details = {
			tool: "read_section" as const, fileId: "os1", title: "Operating Systems Notes",
			section: "Semaphores and mutexes", pages: { from: 5, to: 11 }, subjectId: "os", subject: "OS & Networks",
			sectionText: "A semaphore is a synchronisation primitive.",
		};
		const modelText = `${details.title} › ${details.section}, pp. 5–11\n${details.sectionText}\n\nNeighbours: Deadlock (pp. 12–18)`;
		const part = projectedPart("read_section", details, modelText);
		assert.equal(part.type, "tool-read_section");
		assert.equal(part.state, "output-available", "the custom renderer's gate is satisfied");
		assert.equal(typeof (part.output as { sectionText?: unknown }).sectionText, "string");

		const html = render(<ReadSectionResult details={details} />);
		assert.match(html, /data-testid="read-section-result"/);
		assert.match(html, /<div class="[^"]*whitespace-pre-wrap[^"]*">A semaphore is a synchronisation primitive\.<\/div>/, "body is the section text verbatim");
		assert.match(html, /Operating Systems Notes › Semaphores and mutexes, pp\. 5–11/);
		assert.equal((html.match(/Operating Systems Notes › Semaphores and mutexes/g) ?? []).length, 1, "one caption only");
		assert.doesNotMatch(html, /Neighbours:/, "neighbour lines are model-only");
		assert.match(html, /text-muted-foreground/);
		assert.match(html, /data-testid="study-tool-open-tile"/);
	});

	it("read_section renders the honest 'no extracted text yet' body through the same UI", () => {
		const details = {
			tool: "read_section" as const, fileId: "os1", title: "Operating Systems Notes",
			section: "Semaphores and mutexes", pages: { from: 5, to: 11 }, subjectId: "os",
			sectionText: "Semaphores and mutexes (pp. 5–11): no extracted text yet",
		};
		const part = projectedPart("read_section", details, `Operating Systems Notes › Semaphores and mutexes, pp. 5–11\n${details.sectionText}`);
		assert.equal(part.state, "output-available");
		const html = render(<ReadSectionResult details={details} />);
		assert.match(html, /data-testid="read-section-result"/);
		assert.match(html, /no extracted text yet/);
	});
});
