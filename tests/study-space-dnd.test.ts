/** T152 — pure drop hit-testing and drop application (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyDrop as applyDropFromIndex,
} from "../src/core/study-space/index.ts";
import {
	applyDrop,
	dropTargetAt,
	GAP_EXPANDED,
	GAP_ZONE,
	type DndGeometry,
	type DragSource,
} from "../src/core/study-space/dnd.ts";
import type { Rect } from "../src/core/study-space/geometry.ts";
import {
	assertLayoutInvariant,
	COLUMN_MIN_WIDTH,
	columnTileIds,
	studySpaceReducer,
	type Column,
	type ColumnWidth,
	type StudySpaceState,
	type TabGroup,
	type TileKind,
	type TileRef,
} from "../src/core/study-space/layout.ts";

const rect = (left: number, top: number, width: number, height: number): Rect => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
	width,
	height,
});

const NO_MARKER: Rect = rect(0, 0, 0, 0);

/** Two 400px columns at x=0 and x=412 (boundaries at 0, 406, 812). */
function geometry(): DndGeometry {
	return {
		strip: rect(0, 0, 1200, 800),
		columns: [
			{
				id: "col-1", index: 0, rect: rect(0, 0, 400, 800),
				groups: [{
					id: "g-1",
					rect: rect(0, 0, 400, 800),
					tabBar: rect(0, 0, 400, 30),
					tabs: [
						{ id: "a", rect: rect(0, 0, 100, 30) },
						{ id: "b", rect: rect(100, 0, 100, 30) },
					],
				}],
			},
			{
				id: "col-2", index: 1, rect: rect(412, 0, 400, 800),
				groups: [{
					id: "g-2",
					rect: rect(412, 0, 400, 800),
					tabBar: rect(412, 0, 400, 30),
					tabs: [{ id: "c", rect: rect(412, 0, 100, 30) }],
				}],
			},
		],
	};
}

const fromElsewhere: DragSource = { kind: "tab", tabId: "z", fromGroupId: "g-other" };

const tile = (id: string, kind: TileKind = "pdf"): TileRef => ({
	id, kind, subjectId: "s1", title: `Tile ${id}`,
});

const group = (id: string, tabIds: string[], activeTabId = tabIds[0] ?? ""): TabGroup => ({
	id, tabIds: [...tabIds], activeTabId,
});

const column = (id: string, groups: TabGroup[], width: ColumnWidth = "full", pxWidth?: number): Column => ({
	id, width, groups, split: 0.5, ...(pxWidth === undefined ? {} : { pxWidth }),
});

const state = (columns: Column[], tiles: TileRef[], focusedTileId: string | null = null): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
	focusedTileId,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});

const tabSource = (id: string, fromGroupId: string): DragSource => ({ kind: "tab", tabId: id, fromGroupId });

const base = (): StudySpaceState => state(
	[column("col-1", [group("g-1", ["a", "b"])]), column("col-2", [group("g-2", ["c"])])],
	[tile("a"), tile("b"), tile("c")],
	"a",
);

describe("constants and barrel export", () => {
	it("exposes the shared gap constants and exports applyDrop from the index", () => {
		assert.equal(GAP_ZONE, 40);
		assert.equal(GAP_EXPANDED, 120);
		assert.equal(applyDropFromIndex, applyDrop);
	});
});

describe("dropTargetAt — tab bar zone", () => {
	it("computes the insertion slot from tab mid-points", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 30, y: 15 }, fromElsewhere), {
			kind: "tabbar", groupId: "g-1", index: 0,
			marker: rect(0, 0, 2, 30),
		});
		assert.deepEqual(dropTargetAt(geometry(), { x: 120, y: 15 }, fromElsewhere), {
			kind: "tabbar", groupId: "g-1", index: 1,
			marker: rect(100, 0, 2, 30),
		});
		assert.deepEqual(dropTargetAt(geometry(), { x: 380, y: 15 }, fromElsewhere), {
			kind: "tabbar", groupId: "g-1", index: 2,
			marker: rect(200, 0, 2, 30),
		});
	});

	it("the tab-bar marker is 2px wide and spans the full bar height", () => {
		const target = dropTargetAt(geometry(), { x: 60, y: 29 }, fromElsewhere);
		assert.equal(target.kind, "tabbar");
		if (target.kind !== "tabbar") return;
		assert.equal(target.marker.width, 2);
		assert.equal(target.marker.top, 0);
		assert.equal(target.marker.bottom, 30);
		assert.equal(target.marker.height, 30);
	});

	it("a tab bar wins over an overlapping gap hot zone", () => {
		const target = dropTargetAt(geometry(), { x: 380, y: 15 }, fromElsewhere);
		assert.equal(target.kind, "tabbar");
	});

	it("chat onto PDF and PDF onto chat are both ordinary tab-bar drops", () => {
		const chat: DragSource = { kind: "tab", tabId: "chat1", fromGroupId: "g-2" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 30, y: 15 }, chat), {
			kind: "tabbar", groupId: "g-1", index: 0, marker: rect(0, 0, 2, 30),
		});
		const pdf: DragSource = { kind: "tab", tabId: "pdf1", fromGroupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 430, y: 15 }, pdf), {
			kind: "tabbar", groupId: "g-2", index: 0, marker: rect(412, 0, 2, 30),
		});
	});
});

describe("dropTargetAt — gap zone", () => {
	it("detects the gap before the first column (edge case)", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 10, y: 400 }, fromElsewhere), {
			kind: "gap", columnIndex: 0,
			marker: rect(0 - GAP_EXPANDED / 2, 0, GAP_EXPANDED, 800),
		});
	});

	it("detects the gap between two columns", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 406, y: 400 }, fromElsewhere), {
			kind: "gap", columnIndex: 1,
			marker: rect(406 - GAP_EXPANDED / 2, 0, GAP_EXPANDED, 800),
		});
	});

	it("detects the gap after the last column (edge case)", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 820, y: 400 }, fromElsewhere), {
			kind: "gap", columnIndex: 2,
			marker: rect(812 - GAP_EXPANDED / 2, 0, GAP_EXPANDED, 800),
		});
	});

	it("the gap marker is GAP_EXPANDED wide, centred on the boundary, strip-high", () => {
		const target = dropTargetAt(geometry(), { x: 406 + GAP_ZONE, y: 700 }, fromElsewhere);
		assert.equal(target.kind, "gap");
		if (target.kind !== "gap") return;
		assert.equal(target.marker.width, GAP_EXPANDED);
		assert.equal(target.marker.left + target.marker.width / 2, 406);
		assert.equal(target.marker.top, 0);
		assert.equal(target.marker.bottom, 800);
		assert.equal(target.marker.height, 800);
	});

	it("outside GAP_ZONE the boundary is not a gap", () => {
		for (const x of [406 - GAP_ZONE - 1, 406 + GAP_ZONE + 1]) {
			assert.notEqual(dropTargetAt(geometry(), { x, y: 400 }, fromElsewhere).kind, "gap");
		}
	});
});

describe("dropTargetAt — group body zones", () => {
	it("top third is a stack with the top half of the group as marker", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 200, y: 100 }, fromElsewhere), {
			kind: "stack", columnId: "col-1", groupId: "g-1", edge: "top",
			marker: rect(0, 0, 400, 400),
		});
	});

	it("bottom third is a stack with the bottom half of the group as marker", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 200, y: 700 }, fromElsewhere), {
			kind: "stack", columnId: "col-1", groupId: "g-1", edge: "bottom",
			marker: rect(0, 400, 400, 400),
		});
	});

	it("middle third is a centre with the whole group as marker", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 200, y: 400 }, fromElsewhere), {
			kind: "center", groupId: "g-1", marker: rect(0, 0, 400, 800),
		});
	});

	it("a point outside every measured rect is none", () => {
		assert.deepEqual(dropTargetAt(geometry(), { x: 600, y: 850 }, fromElsewhere), { kind: "none" });
	});
});

describe("dropTargetAt — no-op exclusions", () => {
	it("a window onto its own tab bar is none", () => {
		const source: DragSource = { kind: "window", groupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 30, y: 15 }, source), { kind: "none" });
	});

	it("a window onto its own centre is none", () => {
		const source: DragSource = { kind: "window", groupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 200, y: 400 }, source), { kind: "none" });
	});

	it("a window onto another group's centre is a valid target", () => {
		const source: DragSource = { kind: "window", groupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 600, y: 400 }, source), {
			kind: "center", groupId: "g-2", marker: rect(412, 0, 400, 800),
		});
	});

	it("a window onto its own body edge may still stack", () => {
		const source: DragSource = { kind: "window", groupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 200, y: 100 }, source), {
			kind: "stack", columnId: "col-1", groupId: "g-1", edge: "top",
			marker: rect(0, 0, 400, 400),
		});
	});

	it("a tab onto its own group at its own index is none", () => {
		const source: DragSource = { kind: "tab", tabId: "a", fromGroupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 30, y: 15 }, source), { kind: "none" });
	});

	it("a tab onto its own group at a different index is allowed", () => {
		const source: DragSource = { kind: "tab", tabId: "a", fromGroupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 380, y: 15 }, source), {
			kind: "tabbar", groupId: "g-1", index: 2, marker: rect(200, 0, 2, 30),
		});
	});

	it("a tab dropped on the slot immediately after itself is none", () => {
		const source: DragSource = { kind: "tab", tabId: "a", fromGroupId: "g-1" };
		assert.deepEqual(dropTargetAt(geometry(), { x: 120, y: 15 }, source), { kind: "none" });
	});
});

describe("applyDrop — every action kind", () => {
	it("tab / tabbar joins the group at the requested index", () => {
		const before = base();
		const after = applyDrop(before, tabSource("c", "g-2"), {
			kind: "tabbar", groupId: "g-1", index: 1, marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1"], "empty source column removed");
		assert.deepEqual(columnTileIds(after.columns[0]!), ["a", "c", "b"]);
		assert.equal(after.columns[0]!.groups[0]!.activeTabId, "c");
		assert.equal(after.focusedTileId, "c");
		assert.equal(after.activeGroupId, "g-1");
		assert.deepEqual(before.columns.map((c) => columnTileIds(c)), [["a", "b"], ["c"]], "input untouched");
		assert.notEqual(after, before);
	});

	it("a forward same-group tab move lands at the pre-lift marker slot", () => {
		const before = (): StudySpaceState => state(
			[column("col-1", [group("g-1", ["a", "b", "c", "d"])])],
			[tile("a"), tile("b"), tile("c"), tile("d")],
		);
		const drop = (index: number) => applyDrop(before(), tabSource("a", "g-1"), {
			kind: "tabbar", groupId: "g-1", index, marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(drop(2).columns[0]!), ["b", "a", "c", "d"], "marker between b and c");
		assert.deepEqual(columnTileIds(drop(3).columns[0]!), ["b", "c", "a", "d"], "marker between c and d");
		assert.deepEqual(columnTileIds(drop(4).columns[0]!), ["b", "c", "d", "a"], "marker after d");
		assert.deepEqual(columnTileIds(drop(0).columns[0]!), ["a", "b", "c", "d"], "slot before a is a no-op");
	});

	it("a self-drop that empties the source group does not duplicate the tab", () => {
		const before = (): StudySpaceState => state(
			[column("col-1", [group("g-1", ["a"])]), column("col-2", [group("g-2", ["c"])])],
			[tile("a"), tile("c")],
		);
		const ontoCenter = applyDrop(before(), tabSource("a", "g-1"), {
			kind: "center", groupId: "g-1", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(ontoCenter.columns[0]!), ["a"], "the tab appears exactly once");
		assert.deepEqual(assertLayoutInvariant(ontoCenter), []);
		const ontoTabbar = applyDrop(before(), tabSource("a", "g-1"), {
			kind: "tabbar", groupId: "g-1", index: 1, marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(ontoTabbar.columns[0]!), ["a"]);
		assert.deepEqual(assertLayoutInvariant(ontoTabbar), []);
	});

	it("window / center merges every tab and focuses its active tab", () => {
		const before = state(
			[column("col-1", [group("g-1", ["a"])]), column("col-2", [group("g-2", ["c", "d"], "d")])],
			[tile("a"), tile("c"), tile("d")],
			"a",
		);
		const after = applyDrop(before, { kind: "window", groupId: "g-2" }, {
			kind: "center", groupId: "g-1", marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1"]);
		assert.deepEqual(columnTileIds(after.columns[0]!), ["a", "c", "d"]);
		assert.equal(after.columns[0]!.groups[0]!.activeTabId, "d");
		assert.equal(after.focusedTileId, "d", "the dropped window's active tab takes focus");
		assert.equal(after.activeGroupId, "g-1");
	});

	it("window / tabbar inserts all its tabs at the index", () => {
		const before = state(
			[column("col-1", [group("g-1", ["a", "b"])]), column("col-2", [group("g-2", ["c", "d"], "d")])],
			[tile("a"), tile("b"), tile("c"), tile("d")],
		);
		const after = applyDrop(before, { kind: "window", groupId: "g-2" }, {
			kind: "tabbar", groupId: "g-1", index: 0, marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(after.columns[0]!), ["c", "d", "a", "b"]);
		assert.equal(after.focusedTileId, "d");
	});

	it("gap creates a half-width column before an existing one", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "gap", columnIndex: 0, marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-3", "col-1", "col-2"]);
		assert.equal(after.columns[0]!.width, "half", "new columns are half width");
		assert.deepEqual(columnTileIds(after.columns[0]!), ["b"]);
		assert.equal(after.focusedTileId, "b");
		assert.equal(after.activeGroupId, after.columns[0]!.groups[0]!.id);
	});

	it("gap creates a half-width column between columns", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "gap", columnIndex: 1, marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1", "col-3", "col-2"]);
		assert.equal(after.columns[1]!.width, "half");
	});

	it("gap creates a half-width column after the last column (edge case)", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "gap", columnIndex: 2, marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1", "col-2", "col-3"]);
		assert.equal(after.columns[2]!.width, "half");
	});

	it("a window dropped on a gap merges all its tabs in the new column", () => {
		const before = state(
			[column("col-1", [group("g-1", ["a"])]), column("col-2", [group("g-2", ["c", "d"], "d")])],
			[tile("a"), tile("c"), tile("d")],
		);
		const after = applyDrop(before, { kind: "window", groupId: "g-2" }, {
			kind: "gap", columnIndex: 1, marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-1", "col-3"]);
		assert.deepEqual(columnTileIds(after.columns[1]!), ["c", "d"]);
		assert.equal(
			after.columns[1]!.groups[0]!.activeTabId, "d",
			"the dropped window's active tab is active in the new group, not the first tab",
		);
		assert.equal(after.focusedTileId, "d");
	});

	it("stack / top puts a new group above the target group", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "stack", columnId: "col-2", groupId: "g-2", edge: "top", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(after.columns[1]!), ["b", "c"]);
		assert.deepEqual(after.columns[1]!.groups.map((g) => g.id), ["g-3", "g-2"]);
		assert.equal(after.focusedTileId, "b");
		assert.equal(after.activeGroupId, "g-3");
	});

	it("stack / bottom puts a new group below the target group", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "stack", columnId: "col-2", groupId: "g-2", edge: "bottom", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(after.columns[1]!), ["c", "b"]);
		assert.deepEqual(after.columns[1]!.groups.map((g) => g.id), ["g-2", "g-3"]);
		assert.equal(after.focusedTileId, "b");
	});

	it("a window dropped on a stack makes one new group with all its tabs", () => {
		const before = state(
			[column("col-1", [group("g-1", ["a", "b"], "b")]), column("col-2", [group("g-2", ["c"])])],
			[tile("a"), tile("b"), tile("c")],
		);
		const after = applyDrop(before, { kind: "window", groupId: "g-1" }, {
			kind: "stack", columnId: "col-2", groupId: "g-2", edge: "bottom", marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-2"]);
		assert.deepEqual(columnTileIds(after.columns[0]!), ["c", "a", "b"]);
		assert.equal(
			after.columns[0]!.groups[1]!.activeTabId, "b",
			"the dropped window's active tab is active in the new group, not the first tab",
		);
		assert.equal(after.focusedTileId, "b");
	});

	it("center appends as the last tab and focuses it", () => {
		const after = applyDrop(base(), tabSource("b", "g-1"), {
			kind: "center", groupId: "g-2", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(after.columns[0]!), ["a"]);
		assert.deepEqual(columnTileIds(after.columns[1]!), ["c", "b"]);
		assert.equal(after.focusedTileId, "b");
	});

	it("chat onto PDF and PDF onto chat both succeed", () => {
		const mixed = (): StudySpaceState => state(
			[column("col-1", [group("g-1", ["pdf1"])]), column("col-2", [group("g-2", ["chat1"])])],
			[tile("pdf1", "pdf"), tile("chat1", "chat")],
		);
		const ontoPdf = applyDrop(mixed(), tabSource("chat1", "g-2"), {
			kind: "center", groupId: "g-1", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(ontoPdf.columns[0]!), ["pdf1", "chat1"]);
		assert.equal(ontoPdf.focusedTileId, "chat1");
		const ontoChat = applyDrop(mixed(), tabSource("pdf1", "g-1"), {
			kind: "center", groupId: "g-2", marker: NO_MARKER,
		});
		assert.deepEqual(columnTileIds(ontoChat.columns[0]!), ["chat1", "pdf1"]);
		assert.equal(ontoChat.focusedTileId, "pdf1");
	});

	it("none leaves the very same state object alone", () => {
		const before = base();
		assert.equal(applyDrop(before, tabSource("b", "g-1"), { kind: "none" }), before);
	});

	it("a window onto its own group is a no-op", () => {
		const before = base();
		const source: DragSource = { kind: "window", groupId: "g-2" };
		assert.equal(applyDrop(before, source, { kind: "center", groupId: "g-2", marker: NO_MARKER }), before);
		assert.equal(applyDrop(before, source, { kind: "tabbar", groupId: "g-2", index: 0, marker: NO_MARKER }), before);
	});

	it("an empty source group and its now-empty column are removed, with fill applied", () => {
		const before = state(
			[column("col-1", [group("g-1", ["a"])], "half", 300), column("col-2", [group("g-2", ["c"])])],
			[tile("a"), tile("c")],
		);
		const after = applyDrop(before, tabSource("a", "g-1"), {
			kind: "center", groupId: "g-2", marker: NO_MARKER,
		});
		assert.deepEqual(after.columns.map((c) => c.id), ["col-2"]);
		assert.deepEqual(columnTileIds(after.columns[0]!), ["c", "a"]);
		assert.equal(after.columns[0]!.pxWidth, COLUMN_MIN_WIDTH + 300, "the empty column's pixels move to its neighbour");
		assert.equal(after.focusedTileId, "a");
	});

	it("the reducer handles the DropAction directly, too", () => {
		const before = base();
		const source = tabSource("b", "g-1");
		const target = { kind: "center" as const, groupId: "g-2", marker: NO_MARKER };
		assert.deepEqual(
			studySpaceReducer(before, { type: "drop", source, target }),
			applyDrop(before, source, target),
		);
		assert.equal(
			studySpaceReducer(before, { type: "drop", source, target: { kind: "none" } }),
			before,
		);
	});
});
