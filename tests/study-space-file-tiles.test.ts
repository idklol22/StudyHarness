/** T128 — PDF & slides file tiles: pure content helpers + renderer registration. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	ASK_ABOUT_EVENT,
	emptyLibrary,
	nearestChatTile,
	pagePatch,
	parseAskAboutDetail,
	type Column,
	type Material,
	type StudySpaceApi,
	type TileRef,
} from "../src/core/index.ts";
import { PlaceholderTile } from "../components/study-space/tiles/placeholder-tile.tsx";
import { StudySpaceProvider, tileComponent } from "../components/study-space/tile-registry.tsx";

// Module-load registration order: placeholders first, then the two real tiles.
// (ESM evaluates these imports in declaration order, and never during render.)
import "../components/study-space/tiles/pdf-tile.tsx";
import "../components/study-space/tiles/slides-tile.tsx";

const api: StudySpaceApi = {
	tiles: [],
	openTile() {},
	closeTile() {},
	focusTile() {},
	visibleContext: () => [],
};

const tile = (over: Partial<TileRef> = {}): TileRef => ({
	id: "pdf-1", kind: "pdf", subjectId: "subject-1", fileId: "file-1", title: "Paper", ...over,
});

const inProvider = (node: React.ReactNode) => createElement(StudySpaceProvider, { value: api, children: node });

describe("pagePatch", () => {
	it("floors and clamps to a finite integer >= 1", () => {
		assert.deepEqual(pagePatch(3.9), { page: 3 });
		assert.deepEqual(pagePatch(2, 1.9), { page: 2 });
		assert.deepEqual(pagePatch(1), { page: 1 });
		assert.deepEqual(pagePatch(4.9, 3), { page: 4 });
		assert.deepEqual(pagePatch(1, Number.NaN), { page: 1 });
	});

	it("returns null for unchanged, NaN, 0, negatives, infinities, strings and nullish values", () => {
		assert.equal(pagePatch(3, 3), null);
		assert.equal(pagePatch(3, 3.9), null, "previous is floored before the comparison");
		assert.equal(pagePatch(Number.NaN), null);
		assert.equal(pagePatch(Number.POSITIVE_INFINITY), null);
		assert.equal(pagePatch(0), null);
		assert.equal(pagePatch(-2), null);
		assert.equal(pagePatch(0.9), null);
		assert.equal(pagePatch("3"), null);
		assert.equal(pagePatch(null), null);
		assert.equal(pagePatch(undefined), null);
	});
});

describe("nearestChatTile", () => {
	const column = (id: string, tileIds: string[]): Column => ({ id, tileIds, width: "third", split: 0.5 });
	const chat = (id: string): TileRef => tile({ id, kind: "chat", chatId: id, fileId: undefined, title: id });

	it("picks the nearest column, then reading order within that column", () => {
		const tiles = [
			tile({ id: "from" }),
			chat("near-first"), chat("near-second"),
			chat("right"),
		];
		const columns = [
			column("from-col", ["from"]),
			column("near-col", ["near-first", "near-second"]),
			column("right-col", ["right"]),
		];
		// The middle column is the only one one column away; within it the
		// first tile id in reading order wins.
		assert.equal(nearestChatTile(tiles, columns, "from")?.id, "near-first");
		// A column with no chat is skipped in favour of the next one out.
		assert.equal(nearestChatTile(tiles, [column("from-col", ["from"]), column("empty", ["from"]), column("near-col", ["near-second"])], "from")?.id, "near-second");
	});

	it("breaks equal column distances by earlier column, then reading order", () => {
		const tiles = [tile({ id: "from" }), chat("left"), chat("right")];
		const columns = [column("left-col", ["left"]), column("from-col", ["from"]), column("right-col", ["right"])];
		assert.equal(nearestChatTile(tiles, columns, "from")?.id, "left");
		assert.equal(nearestChatTile(tiles, [...columns].reverse(), "from")?.id, "right", "the earlier column in the array wins a distance tie");
	});

	it("returns null for no chat, self, unknown id, and does not mutate its inputs", () => {
		const tiles = [tile({ id: "from" }), chat("self-chat")];
		const columns = [column("from-col", ["from", "self-chat"])];
		const tilesBefore = JSON.stringify(tiles);
		const columnsBefore = JSON.stringify(columns);
		assert.equal(nearestChatTile(tiles, columns, "from")?.id, "self-chat", "a different chat is still eligible");
		assert.equal(nearestChatTile([tile({ id: "from" })], columns, "from"), null, "no chat at all");
		assert.equal(nearestChatTile([chat("only")], [column("c", ["only"])], "only"), null, "self is not the target");
		assert.equal(nearestChatTile(tiles, columns, "missing"), null, "unknown id");
		assert.equal(JSON.stringify(tiles), tilesBefore);
		assert.equal(JSON.stringify(columns), columnsBefore);
	});
});

describe("parseAskAboutDetail", () => {
	it("accepts a valid detail and trims the text", () => {
		assert.deepEqual(parseAskAboutDetail({
			text: "  a selected passage  ", subjectId: " subject-1 ", fileId: "file-1", page: 4,
		}), { text: "a selected passage", subjectId: "subject-1", fileId: "file-1", page: 4 });
		assert.equal(ASK_ABOUT_EVENT, "lh:study-space-ask-about");
	});

	it("rejects empty, oversized and non-string text and empty subject ids", () => {
		for (const text of ["", "   ", "x".repeat(4001), 42, null, undefined]) {
			assert.equal(parseAskAboutDetail({ text, subjectId: "s" }), null);
		}
		assert.equal(parseAskAboutDetail({ text: "x".repeat(4000), subjectId: "s" })?.text.length, 4000);
		for (const subjectId of ["", "  ", 1, null]) {
			assert.equal(parseAskAboutDetail({ text: "hi", subjectId }), null);
		}
		assert.equal(parseAskAboutDetail(null), null);
		assert.equal(parseAskAboutDetail("hi"), null);
		assert.equal(parseAskAboutDetail([]), null);
	});

	it("drops malformed optional citation fields", () => {
		assert.deepEqual(parseAskAboutDetail({ text: "hi", subjectId: "s", fileId: 9, page: "2" }), { text: "hi", subjectId: "s" });
	});
});

describe("tile renderer registration", () => {
	it("the two real modules replace only their own placeholders at module load", () => {
		assert.notEqual(tileComponent("pdf"), PlaceholderTile);
		assert.notEqual(tileComponent("slides"), PlaceholderTile);
		for (const kind of ["chat", "note", "generated"] as const) {
			assert.equal(tileComponent(kind), PlaceholderTile);
		}
	});

	it("renders the reader testid from the pdf tile inside a StudySpaceProvider", () => {
		const Pdf = tileComponent("pdf")!;
		const html = renderToStaticMarkup(inProvider(createElement(Pdf, {
			tile: tile({ state: { page: 2 } }), focused: false, setState() {}, openTile() {},
		})));
		const document = parseHTML(`<html><body>${html}</body></html>`).document;
		assert.ok(document.querySelector('[data-testid="pdf-reader"]'));
		assert.match(html, /Loading…/);
		assert(!html.includes("tile-pdf"), "the placeholder is gone");
	});

	it("renders the slides testid from the slides tile and the slide view itself", async () => {
		const Slides = tileComponent("slides")!;
		const props = {
			tile: tile({ id: "slides-1", kind: "slides" as const, state: { page: 2 } }),
			focused: false, setState() {}, openTile() {},
		};
		const html = renderToStaticMarkup(inProvider(createElement(Slides, props)));
		assert.ok(parseHTML(`<html><body>${html}</body></html>`).document.querySelector('[data-testid="tile-slides-view"]'));

		const material: Material = {
			id: "file-1", sha256: "sha", fileName: "Deck.pdf", pageCount: 3, bytes: 1,
			scope: { subjectId: "subject-1" }, addedAt: "2026-01-01T00:00:00Z", pages: { from: 1, to: 3 },
		};
		const dom = parseHTML("<html><body></body></html>");
		Object.assign(globalThis, {
			window: dom.window, document: dom.document,
			Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
			CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
			localStorage: { getItem: () => null, setItem() {} },
		});
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async (input: unknown) => String(input) === "/api/study/library"
			? Response.json({ library: { ...emptyLibrary(), materials: [material] } })
			: Response.json({});

		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const host = dom.document.createElement("div");
		dom.document.body.append(host);
		const root = createRoot(host as unknown as HTMLElement);
		try {
			await act(async () => {
				root.render(inProvider(createElement(Slides, props)));
			});
			assert.ok(dom.document.querySelector('[data-testid="tile-slides-view"]'));
			assert.ok(dom.document.querySelector('[data-testid="slide-view"]'));
			assert.equal(dom.document.querySelectorAll('button[aria-label="Previous page"]').length, 1);
			assert.equal(dom.document.querySelectorAll('button[aria-label="Next page"]').length, 1);
		} finally {
			await act(async () => root.unmount());
			host.remove();
			globalThis.fetch = originalFetch;
		}
	});
});
