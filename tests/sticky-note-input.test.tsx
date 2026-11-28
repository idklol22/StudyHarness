/** FIX B2 — the sticky-note composer replaces the blocking browser prompt. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { NotesPanel } from "../components/study/notes-view.tsx";

const source = readFileSync(new URL("../components/study/notes-view.tsx", import.meta.url), "utf8");

describe("in-app sticky-note input", () => {
	it("no longer calls window.prompt", () => {
		assert.doesNotMatch(source, /window\.prompt/);
		assert.match(source, /data-testid="sticky-note-input"/);
		assert.match(source, /setStickyDraft/);
	});

	it("renders the notes panel without opening a composer until a spot is clicked", () => {
		const html = renderToStaticMarkup(
			<ServerEventsProvider connect={() => ({ close() {}, on() {} } as never)}>
				<NotesPanel subjectId="s1" label="Maths" />
			</ServerEventsProvider>,
		);
		assert.match(html, /data-testid="notes-section"/);
		assert.doesNotMatch(html, /data-testid="sticky-note-form"/);
	});
});
