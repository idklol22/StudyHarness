/** 03-T142 — pure tab-stack rules: groups, placement, actions and migration. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	allGroups,
	assertLayoutInvariant,
	columnTileIds,
	emptyStudySpace,
	groupById,
	groupForTile,
	parseStudySpace,
	readingOrder,
	serializeStudySpace,
	stackInsertIndex,
	studySpaceReducer,
	type Column,
	type StudySpaceAction,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { dropTargetFromPoint, newColumnPlacement } from "../src/core/study-space/geometry.ts";
import { studySpaceActionForWorkspace } from "../src/core/study-space/shortcuts.ts";

const tile = (id: string, kind: TileRef["kind"] = "pdf"): TileRef => ({
	id, kind, subjectId: "s1", title: `Tile ${id}`,
});

/** A state with one column holding the given groups. */
const stateOf = (groups: Array<{ id: string; tabs: string[]; active?: string }>, extras: string[] = []): StudySpaceState => {
	const tiles: Record<string, TileRef> = {};
	const tabIds = groups.flatMap((group) => group.tabs);
	for (const id of [...tabIds, ...extras]) tiles[id] = tile(id);
	return {
		...emptyStudySpace(),
		columns: [{
			id: "col-1", width: "full", split: 0.5,
			groups: groups.map((group) => ({
				id: group.id,
				tabIds: group.tabs,
				activeTabId: group.active ?? group.tabs[0]!,
			})),
		}],
		tiles,
	};
};

describe("mixed-kind groups", () => {
	it("holds pdf, note, slides and chat tabs in one group", () => {
		const s = stateOf([{ id: "g-1", tabs: ["pdf", "note", "slides", "chat"] }], []);
		s.tiles.note = tile("note", "note");
		s.tiles.slides = tile("slides", "slides");
		s.tiles.chat = tile("chat", "chat");
		assert.deepEqual(columnTileIds(s.columns[0]!), ["pdf", "note", "slides", "chat"]);
		assert.deepEqual(assertLayoutInvariant(s), []);
		assert.equal(readingOrder(s).length, 4);
	});
});

describe("open joins the focused group and activates", () => {
	it("appends a new file to the focused tab's group", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a", "b"] }], []);
		s.focusedTileId = "b";
		const next = studySpaceReducer(s, { type: "open", tile: tile("c") });
		assert.deepEqual(columnTileIds(next.columns[0]!), ["a", "b", "c"]);
		assert.equal(groupById(next, "g-1")!.activeTabId, "c");
		assert.equal(next.activeGroupId, "g-1");
		assert.equal(next.focusedTileId, "c");
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("falls back to activeGroupId, then the last group", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a"] }, { id: "g-2", tabs: ["b"] }], []);
		s.activeGroupId = "g-1";
		const next = studySpaceReducer(s, { type: "open", tile: tile("c") });
		assert.equal(groupById(next, "g-1")!.tabIds.length, 2);
		assert.equal(next.activeGroupId, "g-1");
	});
});

describe("chats always get their own column", () => {
	it("a new chat opens in a fresh column without opts.newColumn", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a"] }], []);
		s.focusedTileId = "a";
		const next = studySpaceReducer(s, { type: "open", tile: tile("chat", "chat") });
		assert.equal(next.columns.length, 2);
		assert.deepEqual(columnTileIds(next.columns[0]!), ["a"]);
		assert.deepEqual(columnTileIds(next.columns[1]!), ["chat"]);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("an existing chat id focuses and activates its tab", () => {
		const s = stateOf([
			{ id: "g-1", tabs: ["chat", "a"] },
			{ id: "g-2", tabs: ["b"] },
		], []);
		const next = studySpaceReducer(s, { type: "open", tile: tile("chat", "chat") });
		assert.equal(next.columns.length, 1);
		assert.equal(next.focusedTileId, "chat");
		assert.equal(groupById(next, "g-1")!.activeTabId, "chat");
	});
});

describe("joinTab / reorderTab / splitTab are atomic", () => {
	it("joinTab removes the id from every old place before appending", () => {
		const s: StudySpaceState = {
			...emptyStudySpace(),
			columns: [
				{ id: "col-1", width: "full", split: 0.5, groups: [
					{ id: "g-1", tabIds: ["a"], activeTabId: "a" },
					{ id: "g-2", tabIds: ["b", "c"], activeTabId: "b" },
				] },
			],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
		};
		const next = studySpaceReducer(s, { type: "joinTab", id: "a", ontoId: "c" });
		assert.deepEqual(columnTileIds(next.columns[0]!), ["b", "c", "a"]);
		assert.equal(allGroups(next).length, 1);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("reorderTab moves to another group at an explicit index without duplicates", () => {
		const s: StudySpaceState = {
			...emptyStudySpace(),
			columns: [
				{ id: "col-1", width: "full", split: 0.5, groups: [
					{ id: "g-1", tabIds: ["a", "b"], activeTabId: "a" },
					{ id: "g-2", tabIds: ["c"], activeTabId: "c" },
				] },
			],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
		};
		const next = studySpaceReducer(s, { type: "reorderTab", id: "a", toGroupId: "g-2", index: 0 });
		assert.deepEqual(columnTileIds(next.columns[0]!), ["b", "a", "c"]);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});

	it("splitTab removes the tab into a new column immediately right", () => {
		const s: StudySpaceState = {
			...emptyStudySpace(),
			columns: [
				{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-1", tabIds: ["a", "b"], activeTabId: "a" }] },
				{ id: "col-2", width: "full", split: 0.5, groups: [{ id: "g-2", tabIds: ["c"], activeTabId: "c" }] },
			],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
		};
		const next = studySpaceReducer(s, { type: "splitTab", id: "a" });
		assert.deepEqual(next.columns.map((column) => column.id), ["col-1", "col-3", "col-2"]);
		assert.deepEqual(next.columns.map((column) => columnTileIds(column)), [["b"], ["a"], ["c"]]);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});
});

describe("close activates the nearest neighbour", () => {
	it("picks the previous tab, then the next, and removes only the empty group", () => {
		const s = stateOf([
			{ id: "g-1", tabs: ["a", "b", "c"], active: "b" },
			{ id: "g-2", tabs: ["d"] },
		], []);
		const next = studySpaceReducer(s, { type: "close", id: "b" });
		assert.equal(groupById(next, "g-1")!.activeTabId, "a");
		assert.equal(next.focusedTileId, "a");
		assert.equal(allGroups(next).length, 2);
		assert.deepEqual(assertLayoutInvariant(next), []);
		const last = studySpaceReducer(next, { type: "close", id: "d" });
		assert.equal(last.columns.length, 1);
		assert.equal(last.columns[0]!.groups.length, 1);
	});

	it("closing the last tile leaves one permitted empty root column", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a"] }], []);
		const next = studySpaceReducer(s, { type: "close", id: "a" });
		assert.equal(next.columns.length, 1);
		assert.deepEqual(next.columns[0]!.groups, []);
		assert.deepEqual(assertLayoutInvariant(next), []);
	});
});

describe("assertLayoutInvariant survives a 200-action random sequence", () => {
	it("never reports an error and never duplicates a tile", () => {
		let seed = 0x142;
		const random = () => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x80000000;
		};
		let s = stateOf([{ id: "g-1", tabs: ["t0", "t1", "t2"] }], []);
		for (let step = 0; step < 200; step++) {
			const ids = Object.keys(s.tiles);
			const pick = () => ids[Math.floor(random() * ids.length)]!;
			const groups = allGroups(s);
			const group = groups[Math.floor(random() * groups.length)]!;
			const options: StudySpaceAction[] = [
				{ type: "open", tile: tile(`n${step}`) },
				{ type: "close", id: pick() },
				{ type: "focus", id: pick() },
				{ type: "joinTab", id: pick(), ontoId: pick() },
				{ type: "reorderTab", id: pick(), toGroupId: group.id, index: Math.floor(random() * 4) },
				{ type: "splitTab", id: pick() },
				{ type: "setActiveTab", groupId: group.id, tabId: group.tabIds[Math.floor(random() * group.tabIds.length)]! },
				{ type: "moveTile", id: pick(), toColumnId: "col-1", newColumn: random() > 0.5 },
			];
			const action = options[Math.floor(random() * options.length)]!;
			s = studySpaceReducer(s, action);
			assert.deepEqual(assertLayoutInvariant(s), [], `step ${step}: ${action.type}`);
		}
	});
});

describe("legacy parse and round-trip", () => {
	it("migrates legacy tileIds to groups (1 → 1, 2 → 2) preserving split", () => {
		const raw = JSON.stringify({
			columns: [
				{ id: "col-1", width: "full", tileIds: ["a"], split: 0.5 },
				{ id: "col-2", width: "half", tileIds: ["b", "c"], split: 0.35 },
			],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
			focusedTileId: "a",
			filesWidth: 280,
			filesCollapsed: false,
			overviewOpen: false,
			floating: {},
		});
		const s = parseStudySpace(raw);
		assert.deepEqual(s.columns.map((column) => columnTileIds(column)), [["a"], ["b", "c"]]);
		assert.equal(s.columns[1]!.groups.length, 2, "two legacy tiles become two one-tile groups");
		assert.equal(s.columns[1]!.split, 0.35);
		assert.deepEqual(assertLayoutInvariant(s), []);
	});

	it("serialize/parse round-trips groups, activeGroupId and pxWidth, without tileIds", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a", "b"], active: "b" }], []);
		s.activeGroupId = "g-1";
		s.columns[0]!.pxWidth = 600;
		const json = serializeStudySpace(s);
		assert(!json.includes("tileIds"));
		assert(json.includes("activeGroupId"));
		assert(json.includes("pxWidth"));
		assert.deepEqual(parseStudySpace(json), {
			...s,
			rows: s.rows,
			columns: s.columns.map((column) => ({ ...column, rowId: "row-1" })),
		});
	});
});

describe("ws-prev-tab / ws-next-tab cycle three tabs", () => {
	it("wraps in both directions via setActiveTab", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a", "b", "c"], active: "a" }], []);
		s.focusedTileId = "a";
		assert.deepEqual(studySpaceActionForWorkspace("ws-next-tab", s), { type: "setActiveTab", groupId: "g-1", tabId: "b" });
		assert.deepEqual(studySpaceActionForWorkspace("ws-prev-tab", s), { type: "setActiveTab", groupId: "g-1", tabId: "c" });
		const b = { ...s, focusedTileId: "b" };
		assert.deepEqual(studySpaceActionForWorkspace("ws-next-tab", b), { type: "setActiveTab", groupId: "g-1", tabId: "c" });
		const c = { ...s, focusedTileId: "c" };
		assert.deepEqual(studySpaceActionForWorkspace("ws-next-tab", c), { type: "setActiveTab", groupId: "g-1", tabId: "a" });
	});
});

describe("newColumnPlacement", () => {
	it("returns an on-screen index and a scrollLeft that fully reveals the new column", () => {
		const state: StudySpaceState = {
			...emptyStudySpace(),
			columns: [
				{ id: "col-1", width: "full", split: 0.5, pxWidth: 400, groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }] },
				{ id: "col-2", width: "full", split: 0.5, pxWidth: 400, groups: [{ id: "g-2", tabIds: ["b"], activeTabId: "b" }] },
				{ id: "col-3", width: "full", split: 0.5, pxWidth: 400, groups: [{ id: "g-3", tabIds: ["c"], activeTabId: "c" }] },
			],
			tiles: { a: tile("a"), b: tile("b"), c: tile("c") },
		};
		const view = { scrollLeft: 0, width: 800, gap: 12 };
		const placement = newColumnPlacement(state, view);
		assert.ok(placement.index >= 0 && placement.index <= 3);
		assert.ok(placement.scrollLeft >= 0);
		// The new column's left edge is derived from the same widths used here.
		const widths = [400, 400, 400];
		let newLeft = 0;
		for (let i = 0; i < placement.index; i++) newLeft += widths[i]! + 12;
		const hypothetical = [...state.columns, { id: "new", width: "full" as const, split: 0.5, groups: [] }];
		const allWidths = [400, 400, 400, Math.max(240, widths[0]!)];
		const newWidth = allWidths[placement.index] ?? 400;
		assert.ok(newLeft >= placement.scrollLeft - 0.01, "new column starts at or after the viewport left edge");
		assert.ok(newLeft + newWidth <= placement.scrollLeft + view.width + 0.01, "new column ends at or before the viewport right edge");
	});

	it("ignores an off-screen requested anchor", () => {
		const state: StudySpaceState = {
			...emptyStudySpace(),
			columns: ["a", "b", "c", "d"].map((id) => ({
				id: `col-${id}`, width: "full" as const, split: 0.5, pxWidth: 400,
				groups: [{ id: `g-${id}`, tabIds: [id], activeTabId: id }],
			})),
			tiles: Object.fromEntries(["a", "b", "c", "d"].map((id) => [id, tile(id)])),
		};
		const view = { scrollLeft: 0, width: 800, gap: 12 };
		const withAnchor = newColumnPlacement(state, view, "col-d");
		const withoutAnchor = newColumnPlacement(state, view);
		assert.deepEqual(withAnchor, withoutAnchor, "an off-screen anchor falls back to the visible-centre rule");
		// Both indices stay inside the visible prefix and reveal the column.
		assert.ok(withAnchor.index <= 2, `index ${withAnchor.index} must be among visible columns`);
	});
});

describe("review fixes", () => {
	it("reorderTab and joinTab remove a re-docked id from floating", () => {
		const base: StudySpaceState = {
			...emptyStudySpace(),
			columns: [{ id: "col-1", width: "full", split: 0.5, groups: [{ id: "g-1", tabIds: ["a"], activeTabId: "a" }] }],
			tiles: { a: tile("a"), b: tile("b") },
			floating: { b: { x: 10, y: 10, width: 300, height: 200, z: 1 } },
		};
		for (const action of [
			{ type: "reorderTab" as const, id: "b", toGroupId: "g-1", index: 0 },
			{ type: "joinTab" as const, id: "b", ontoId: "a" },
		]) {
			const next = studySpaceReducer(base, action);
			assert.deepEqual(next.floating, {}, `${action.type} must undock the id`);
			assert.deepEqual(assertLayoutInvariant(next), []);
			assert.equal(Object.keys(next.floating).length, 0);
		}
		assert.ok(base.floating.b, "input state is never mutated");
	});

	it("stackInsertIndex shifts the slot for a source ahead of the target", () => {
		const s = stateOf([{ id: "g-1", tabs: ["a", "b", "c"], active: "a" }], []);
		// Dragging `a` before `c`: after removing `a`, `c` sits at index 1.
		assert.equal(stackInsertIndex(s, "a", "c", true), 1);
		// Dragging `c` before `a` keeps the pre-removal slot 0.
		assert.equal(stackInsertIndex(s, "c", "a", true), 0);
	});

	it("a point on a tab strip resolves to a tab target, not a new column", () => {
		const column = { id: "col-1", rect: { left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 } };
		const tabRect = { left: 0, top: 0, right: 120, bottom: 28, width: 120, height: 28 };
		const tiles = [{ id: "a", rect: { ...column.rect }, tabs: [{ id: "b", rect: tabRect }] }];
		const target = dropTargetFromPoint({ x: 60, y: 14 }, [column], tiles);
		assert.equal(target?.kind, "tab");
		assert.deepEqual(target && target.kind === "tab" ? { tabId: target.tabId, before: target.before } : null, { tabId: "b", before: false });
		assert.equal(dropTargetFromPoint({ x: 200, y: 200 }, [column], tiles)?.kind, "stack");
	});

	it("the study-space CSS is balanced and keeps the glass-off overview rules", () => {
		const css = readFileSync(new URL("../components/study-space/study-space.module.css", import.meta.url), "utf8");
		const opens = (css.match(/\{/g) ?? []).length;
		const closes = (css.match(/\}/g) ?? []).length;
		assert.equal(opens, closes, "every CSS block must close (postcss parse)");
		assert.match(css, /:global\(html\[data-glass="off"\]\) \.overviewTile\s*\{[^}]*background:\s*var\(--color-card\)/);
		assert.match(css, /:global\(html\[data-glass="off"\]\) \.overviewTile\s*\{[^}]*border:\s*1px solid var\(--color-border\)/);
		assert.match(css, /\.overviewTabRow\s*\{[^}]*overflow-x:\s*auto/s);
	});
});
