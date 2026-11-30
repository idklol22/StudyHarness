import { columnTileIds } from "../src/core/study-space/layout.ts";
/** T128 — PDF & slides file tiles: pure helpers, shell wiring and renderer registration. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	ASK_ABOUT_EVENT,
	emptyLibrary,
	emptyStudySpace,
	nearestChatTile,
	pagePatch,
	parseAskAboutDetail,
	type Column,
	type Material,
	type StudySpaceAction,
	type StudySpaceApi,
	type StudySpaceState,
	type TileRef,
} from "../src/core/index.ts";
import { PlaceholderTile } from "../components/study-space/tiles/placeholder-tile.tsx";
import { StudySpaceProvider, tileComponent } from "../components/study-space/tile-registry.tsx";

// CSS modules are a build-time concept; tsx needs a loader shim so the real
// shell (which imports study-space.module.css) can be imported in node:test.
registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith(".css")) {
			return {
				format: "module",
				shortCircuit: true,
				source: "export default new Proxy({}, { get: (_, key) => String(key) });",
			};
		}
		return nextLoad(url, context);
	},
});

// Import the PRODUCTION shell, not the tile modules directly. Its module graph
// is what registers the real renderers in every real bundle; if these imports
// are dropped from study-space.tsx the assertions below fail.
const { handleAskAboutEvent, StudySpace } = await import("../components/study-space/study-space.tsx");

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
	const column = (id: string, tileIds: string[]): Column => ({ id, groups: tileIds.length ? [{ id: `g-${id}`, tabIds: [...tileIds], activeTabId: tileIds[0]! }] : [], width: "third", split: 0.5 });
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

describe("the shell's ASK_ABOUT_EVENT handler", () => {
	const column = (id: string, tileIds: string[]): Column => ({ id, groups: tileIds.length ? [{ id: `g-${id}`, tabIds: [...tileIds], activeTabId: tileIds[0]! }] : [], width: "third", split: 0.5 });
	const chat = (id: string): TileRef => tile({ id, kind: "chat", chatId: id, fileId: undefined, title: id });
	const stateWith = (tiles: TileRef[], columns: Column[], focusedTileId: string | null = null): StudySpaceState => ({
		...emptyStudySpace(),
		tiles: Object.fromEntries(tiles.map((entry) => [entry.id, entry])),
		columns,
		focusedTileId,
	});
	const event = (detail: unknown) => ({ detail }) as unknown as Event;
	const capture = () => {
		const actions: StudySpaceAction[] = [];
		const updates: Array<[string, Record<string, unknown>]> = [];
		return {
			actions,
			updates,
			dispatch: (action: StudySpaceAction) => { actions.push(action); },
			setState: (id: string, partial: Record<string, unknown>) => { updates.push([id, partial]); },
		};
	};

	it("is wired by the connected shell module", () => {
		assert.equal(typeof StudySpace, "function");
		assert.equal(typeof handleAskAboutEvent, "function");
	});

	it("ignores a malformed event without touching state", () => {
		const sink = capture();
		const current = stateWith([tile(), chat("chat-1")], [column("c1", ["pdf-1"]), column("c2", ["chat-1"])]);
		handleAskAboutEvent(event({ text: "   ", subjectId: "subject-1" }), current, sink.dispatch, sink.setState);
		handleAskAboutEvent(event({ text: "hi", subjectId: "" }), current, sink.dispatch, sink.setState);
		assert.deepEqual(sink.actions, []);
		assert.deepEqual(sink.updates, []);
	});

	it("opens a fresh chat with the draft and citation when no chat tile exists", () => {
		const sink = capture();
		const current = stateWith([tile({ state: { page: 3 } })], [column("c1", ["pdf-1"])]);
		handleAskAboutEvent(event({ text: "  read this  ", subjectId: "subject-1", fileId: "file-1", page: 3 }), current, sink.dispatch, sink.setState);
		assert.deepEqual(sink.updates, []);
		assert.equal(sink.actions.length, 1);
		const action = sink.actions[0]!;
		assert.equal(action.type, "open");
		if (action.type !== "open") return;
		assert.equal(action.tile.kind, "chat");
		assert.equal(action.tile.subjectId, "subject-1");
		assert.equal(action.tile.title, "New chat");
		assert.deepEqual(action.tile.state, { draft: "read this", draftRef: { fileId: "file-1", page: 3 } });
		assert.deepEqual(action.opts, { focus: true });
	});

	it("fills the nearest chat tile instead of opening a new one", () => {
		const sink = capture();
		const current = stateWith(
			[tile({ state: { page: 2 } }), chat("chat-1")],
			[column("c1", ["pdf-1"]), column("c2", ["chat-1"])],
		);
		handleAskAboutEvent(event({ text: "hello", subjectId: "subject-1", fileId: "file-1", page: 2 }), current, sink.dispatch, sink.setState);
		assert.deepEqual(sink.actions, []);
		assert.deepEqual(sink.updates, [["chat-1", { draft: "hello", draftRef: { fileId: "file-1", page: 2 } }]]);
	});

	it("infers the source by fileId: first candidate by default, focused candidate when set", () => {
		const pdfA = tile({ id: "pdf-a", fileId: "file-1", state: { page: 2 } });
		const pdfB = tile({ id: "pdf-b", fileId: "file-1", state: { page: 5 } });
		const tiles = [pdfA, pdfB, chat("chat-a"), chat("chat-b")];
		const columns = [
			column("c1", ["pdf-a"]), column("c2", ["chat-a"]), column("c3", ["pdf-b", "chat-b"]),
		];
		const detail = { text: "passage", subjectId: "subject-1", fileId: "file-1", page: 2 };

		const first = capture();
		handleAskAboutEvent(event(detail), stateWith(tiles, columns), first.dispatch, first.setState);
		assert.deepEqual(first.updates.map(([id]) => id), ["chat-a"], "candidates[0] is the source when nothing is focused");

		const focused = capture();
		handleAskAboutEvent(event(detail), stateWith(tiles, columns, "pdf-b"), focused.dispatch, focused.setState);
		assert.deepEqual(focused.updates.map(([id]) => id), ["chat-b"], "the focused tile of the same file wins");
	});
});

describe("tile renderer registration", () => {
	it("the production shell registers the real pdf, slides, note and chat tiles, leaving other placeholders", () => {
		assert.notEqual(tileComponent("pdf"), PlaceholderTile);
		assert.notEqual(tileComponent("slides"), PlaceholderTile);
		assert.notEqual(tileComponent("note"), PlaceholderTile, "T129 replaces the note placeholder");
		assert.notEqual(tileComponent("chat"), PlaceholderTile, "T130 replaces the chat placeholder");
		assert.equal(tileComponent("generated"), PlaceholderTile);
	});

	it("renders the reader testid from the pdf tile inside a StudySpaceProvider", () => {
		const Pdf = tileComponent("pdf")!;
		const html = renderToStaticMarkup(inProvider(createElement(Pdf, {
			tile: tile({ state: { page: 2 } }), focused: false, setState() {}, openTile() {},
		})));
		const document = parseHTML(`<html><body>${html}</body></html>`).document;
		assert.ok(document.querySelector('[data-testid="pdf-reader"]'));
		// T176: a cold PDF tile paints an instant page shell, never a wait.
		assert.ok(document.querySelector('[data-testid="reader-page-shell"]'));
		assert.doesNotMatch(html, /Loading…|animate-spin|skeleton/i);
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
		// T176: a cold library paints an honest empty slide slot, never a wait.
		assert.doesNotMatch(html, /Loading…|animate-spin|skeleton/i);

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
