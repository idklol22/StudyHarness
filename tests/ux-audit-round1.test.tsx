/**
 * UX audit round 1: icon-only controls must carry an accessible name, and
 * resize separators must be reachable and operable from the keyboard.
 * The icon buttons are rendered (so a name lost to a refactor is caught);
 * the side-panel separator is pinned at the markup seam because rendering it
 * requires the full chat provider tree.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Conversation, ConversationDownload, ConversationScrollButton } from "../components/ai-elements/conversation.tsx";
import { GraphChromeRow } from "../components/graph-view.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = (relative: string) => readFileSync(path.join(root, relative), "utf8");

describe("icon-only controls expose accessible names", () => {
	it("the chat scroll-to-bottom and download buttons are named", () => {
		const scroll = renderToStaticMarkup(
			<Conversation initial={false as never}>
				<ConversationScrollButton />
			</Conversation>,
		);
		assert.match(scroll, /aria-label="Scroll to bottom"/);

		const download = renderToStaticMarkup(<ConversationDownload messages={[]} />);
		assert.match(download, /aria-label="Download conversation"/);
	});

	it("the graph display settings button is named", () => {
		const html = renderToStaticMarkup(
			<InteractionLayersProvider>
				<GraphChromeRow
					isEmpty={false}
					query=""
					onQuery={() => undefined}
					noMatch={false}
					importing={false}
					searchInputRef={{ current: null }}
					onImportFiles={() => undefined}
					settings={{} as never}
					changeSettings={() => undefined}
					onOpenChains={() => undefined}
				/>
			</InteractionLayersProvider>,
		);
		assert.match(html, /aria-label="Graph display settings"/);
	});

	it("the coverage ring button is named (not just tooltip-described)", () => {
		const ring = source("components/extraction-coverage.tsx");
		const at = ring.indexOf('data-testid="coverage-ring"');
		assert.ok(at > -1);
		const button = ring.slice(at - 200, at + 300);
		assert.match(button, /aria-label="How much of this session isn't mapped yet"/);
	});
});

describe("first-read failures leave a visible error, not a permanent loader", () => {
	for (const file of ["components/study/scope-page.tsx", "components/study/subject-page.tsx"]) {
		it(`${file} shows the load error and an honest empty state before the library arrives`, () => {
			const page = source(file);
			const at = page.indexOf("if (!library) return");
			assert.ok(at > -1);
			const early = page.slice(at, at + 300);
			assert.match(early, /role=\{message \? "alert" : "status"\}/);
			assert.match(early, /\{message \|\| "No subjects yet/);
			// T176: the cold frame is real copy, never a "Loading…" line.
			assert.doesNotMatch(early, /Loading…/);
		});
	}
});

describe("resize separators are keyboard-operable", () => {
	it("the side-panel divider is focusable, valued and arrow-driven", () => {
		const panel = source("components/panel/side-panel.tsx");
		const at = panel.indexOf('role="separator"');
		assert.ok(at > -1);
		const divider = panel.slice(at, at + 700);
		assert.match(divider, /tabIndex=\{0\}/);
		assert.match(divider, /aria-valuenow=/);
		assert.match(divider, /onKeyDown=\{onDividerKeyDown\}/);
		assert.match(panel, /event\.key === "ArrowLeft" \? 40 : event\.key === "ArrowRight" \? -40/);
		assert.match(panel, /resizePanelByPixels\(fraction, dx, total\)/);
	});
});
