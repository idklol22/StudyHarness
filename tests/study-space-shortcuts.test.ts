/** T139 — pure study-space shortcut mapping (node:test via tsx). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds, COLUMN_MIN_WIDTH,
	emptyStudySpace,
	FLOATING_MIN_HEIGHT,
	FLOATING_MIN_WIDTH,
	SPLIT_MAX,
	SPLIT_MIN,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import {
	FOLLOW_UP_MAX_DEPTH,
	floatStateFor,
	followUpOpenAction,
	followUpTitle,
	scrollDeltaFor,
	STUDY_SPACE_FLOAT_KEY,
	studySpaceActionForWorkspace,
} from "../src/core/study-space/shortcuts.ts";
import { KEYBOARD_ACTIONS, type KeyAction } from "../src/core/keyboard.ts";

const tile = (id: string, extra: Partial<TileRef> = {}): TileRef => ({
	id,
	kind: "pdf",
	subjectId: "s1",
	title: `Tile ${id}`,
	...extra,
});

const col = (id: string, tileIds: string[], width: Column["width"] = "full", split = 0.5): Column => {
	const groups = tileIds.length
		? [{ id: `g-${id}`, tabIds: [...tileIds], activeTabId: tileIds[0]! }]
		: [];
	return { id, width, groups, split };
};

const state = (columns: Column[], tiles: TileRef[], focusedTileId: string | null = null): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
	focusedTileId,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});

/** A three-column strip: col-1=[a,b], col-2=[c], col-3=[d]; c focused. */
const base = () => state(
	[col("col-1", ["a", "b"], "third"), col("col-2", ["c"], "half"), col("col-3", ["d"], "half", 0.35)],
	[tile("a"), tile("b"), tile("c"), tile("d")],
	"c",
);

describe("studySpaceActionForWorkspace — window control", () => {
	it("snap left/right moves the tile to a new column on that side at half width", () => {
		const s = base();
		assert.deepEqual(studySpaceActionForWorkspace("ws-snap-left", s), {
			type: "moveTile", id: "c", toColumnId: "col-1", newColumn: true, width: "half",
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-snap-right", s), {
			type: "moveTile", id: "c", toColumnId: "col-2", newColumn: true, width: "half",
		});
		assert.equal(studySpaceActionForWorkspace("ws-snap-left", emptyStudySpace()), null);
	});

	it("maximize/restore resize the focused column", () => {
		const s = base();
		assert.deepEqual(studySpaceActionForWorkspace("ws-maximize", s), {
			type: "resizeColumn", columnId: "col-2", width: "full",
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-restore", s), {
			type: "resizeColumn", columnId: "col-2", width: "third",
		});
		assert.equal(studySpaceActionForWorkspace("ws-maximize", emptyStudySpace()), null);
	});

	it("column prev/next move the focused column", () => {
		const s = base();
		assert.deepEqual(studySpaceActionForWorkspace("ws-col-prev", s), { type: "moveFocusedColumn", direction: -1 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-col-next", s), { type: "moveFocusedColumn", direction: 1 });
		// The reducer itself no-ops when there is no focused column.
		assert.deepEqual(studySpaceActionForWorkspace("ws-col-prev", emptyStudySpace()), { type: "moveFocusedColumn", direction: -1 });
	});

	it("scroll prev/next are owned by the effect, so the pure mapping returns null", () => {
		const s = base();
		assert.equal(studySpaceActionForWorkspace("ws-scroll-prev", s), null);
		assert.equal(studySpaceActionForWorkspace("ws-scroll-next", s), null);
	});
});

describe("studySpaceActionForWorkspace — focus, close, overview", () => {
	it("ws-focus-N focuses the Nth tile in reading order, or no-ops out of range", () => {
		const s = base();
		for (let n = 1; n <= 4; n++) {
			assert.deepEqual(studySpaceActionForWorkspace(`ws-focus-${n}` as KeyAction, s), {
				type: "focus", id: ["a", "b", "c", "d"][n - 1],
			});
		}
		for (const n of [5, 6, 7, 8, 9]) {
			assert.equal(studySpaceActionForWorkspace(`ws-focus-${n}` as KeyAction, s), null);
		}
	});

	it("ws-close closes the focused tile; ws-overview toggles the boolean", () => {
		const s = base();
		assert.deepEqual(studySpaceActionForWorkspace("ws-close", s), { type: "close", id: "c" });
		assert.equal(studySpaceActionForWorkspace("ws-close", emptyStudySpace()), null);
		assert.deepEqual(studySpaceActionForWorkspace("ws-overview", s), { type: "setOverview", open: true });
		assert.deepEqual(studySpaceActionForWorkspace("ws-overview", { ...s, overviewOpen: true }), {
			type: "setOverview", open: false,
		});
	});
});

describe("studySpaceActionForWorkspace — float / dock", () => {
	it("floats a docked tile using its slot index and docks a floating one back", () => {
		const s = base();
		assert.deepEqual(studySpaceActionForWorkspace("ws-toggle-float", s), {
			type: "floatTile", id: "c",
		});
		const floated = studySpaceReducer(s, { type: "floatTile", id: "c" });
		assert.deepEqual(studySpaceActionForWorkspace("ws-toggle-float", floated), {
			type: "dockTile", id: "c", columnId: "col-2", index: 0,
		});
		assert.equal(studySpaceActionForWorkspace("ws-toggle-float", emptyStudySpace()), null);
	});
});

describe("studySpaceActionForWorkspace — sizing", () => {
	it("grow/shrink width nudges the focused column by 40 exact pixels", () => {
		const s = base(); // col-2 is "half" → measured 594px on the 1200px nominal strip
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-width", s), {
			type: "setColumnPxWidth", columnId: "col-2", width: 634,
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-shrink-width", s), {
			type: "setColumnPxWidth", columnId: "col-2", width: 554,
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-width", {
			...s,
			columns: s.columns.map((column, index) => index === 1 ? { ...column, pxWidth: 500 } : column),
		}), { type: "setColumnPxWidth", columnId: "col-2", width: 540 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-width", {
			...s,
			floating: {
				f: {
					x: 40, y: 40, width: 400, height: 300, z: 1,
					originColumnId: "col-2", index: 0,
				},
			},
			tiles: { ...s.tiles, f: { id: "f", kind: "pdf", subjectId: "s1", title: "F" } },
			focusedTileId: "f",
		}), { type: "resizeFloat", id: "f", edge: "e", dx: 40, dy: 0 });
	});

	it("grow/shrink height changes the split only for a two-group column, clamped", () => {
		const twoGroups = (split: number): Column => ({
			id: "col-1", width: "full", split,
			groups: [
				{ id: "g-a", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-b", tabIds: ["b"], activeTabId: "b" },
			],
		});
		const two = state([twoGroups(0.5)], [tile("a"), tile("b")], "a");
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-height", two), {
			type: "setSplit", columnId: "col-1", split: 0.55,
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-shrink-height", two), {
			type: "setSplit", columnId: "col-1", split: 0.45,
		});
		const nearMax = { ...two, columns: [twoGroups(SPLIT_MAX)] };
		assert.deepEqual(studySpaceActionForWorkspace("ws-grow-height", nearMax), {
			type: "setSplit", columnId: "col-1", split: SPLIT_MAX,
		});
		const nearMin = { ...two, columns: [twoGroups(SPLIT_MIN)] };
		assert.deepEqual(studySpaceActionForWorkspace("ws-shrink-height", nearMin), {
			type: "setSplit", columnId: "col-1", split: SPLIT_MIN,
		});
		const one = state([col("col-1", ["a"])], [tile("a")], "a");
		assert.equal(studySpaceActionForWorkspace("ws-grow-height", one), null);
		assert.equal(studySpaceActionForWorkspace("ws-shrink-height", one), null);
	});

	it("reset-size resets every column", () => {
		assert.deepEqual(studySpaceActionForWorkspace("ws-reset-size", base()), { type: "resetSizes" });
	});
});

describe("studySpaceActionForWorkspace — tabs, stack, split, shell actions", () => {
	it("prev/next tab cycles the tabs of a two-tile group, no-op otherwise", () => {
		const two = state([col("col-1", ["a", "b"])], [tile("a"), tile("b")], "a");
		assert.deepEqual(studySpaceActionForWorkspace("ws-prev-tab", two), { type: "setActiveTab", groupId: "g-col-1", tabId: "b" });
		assert.deepEqual(studySpaceActionForWorkspace("ws-next-tab", two), { type: "setActiveTab", groupId: "g-col-1", tabId: "b" });
		assert.deepEqual(studySpaceActionForWorkspace("ws-next-tab", { ...two, focusedTileId: "b" }), {
			type: "setActiveTab", groupId: "g-col-1", tabId: "a",
		});
		assert.equal(studySpaceActionForWorkspace("ws-prev-tab", base()), null, "single-tile group is a no-op");
	});

	it("ws-stack stacks the focused WINDOW below its predecessor; ws-split-tab stays a tab split", () => {
		const s = base(); // c is its own window in col-2; the previous window is col-1's [a, b]
		assert.deepEqual(studySpaceActionForWorkspace("ws-stack", s), {
			type: "stackWindow", id: "c", ontoId: "a", edge: "bottom",
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-split-tab", s), { type: "splitTile", id: "c" });
		const stacked = studySpaceReducer(s, studySpaceActionForWorkspace("ws-stack", s)!);
		assert.deepEqual(stacked.columns[0]!.groups.map((group) => group.tabIds), [["a", "b"], ["c"]],
			"a separate group below the target, never a tab");
		assert.equal(stacked.focusedTileId, "c");
		assert.equal(studySpaceActionForWorkspace("ws-stack", state([col("col-1", ["a"])], [tile("a")], "a")), null,
			"no previous window is a no-op");
	});

	it("Ctrl+Shift+Up/Down and Alt+Up/Down map to whole-window moves and focus", () => {
		const s = state([{
			id: "col-1", width: "half", split: 0.5,
			groups: [
				{ id: "g-a", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-b", tabIds: ["b"], activeTabId: "b" },
				{ id: "g-c", tabIds: ["c"], activeTabId: "c" },
			],
		}], [tile("a"), tile("b"), tile("c")], "b");
		assert.deepEqual(studySpaceActionForWorkspace("ws-move-up", s), { type: "moveWindow", id: "b", direction: -1 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-move-down", s), { type: "moveWindow", id: "b", direction: 1 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-focus-prev-window", s), {
			type: "focusStackedWindow", id: "b", direction: -1,
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-focus-next-window", s), {
			type: "focusStackedWindow", id: "b", direction: 1,
		});
		assert.equal(studySpaceActionForWorkspace("ws-move-up", emptyStudySpace()), null);
	});

	it("new-chat and new-note are shell flows, never pure actions", () => {
		const s = base();
		assert.equal(studySpaceActionForWorkspace("ws-new-chat", s), null);
		assert.equal(studySpaceActionForWorkspace("ws-new-note", s), null);
	});
});

describe("scrollDeltaFor", () => {
	it("returns the previous / next column index for the focused tile", () => {
		const s = base(); // c is in col-2 (index 1)
		assert.equal(scrollDeltaFor(s, -1), 0);
		assert.equal(scrollDeltaFor(s, 1), 2);
		assert.equal(scrollDeltaFor(s, 1, 3), 2, "clamped to the last column");
		assert.equal(scrollDeltaFor(s, -1, 3), 0);
	});
});

describe("follow-up helpers", () => {
	it("title is capped at the first 28 characters of the selection", () => {
		assert.equal(followUpTitle("short"), "Follow-up: short");
		assert.equal(followUpTitle("x".repeat(60)), `Follow-up: ${"x".repeat(28)}…`);
		assert.equal(followUpTitle(""), "Follow-up");
	});

	it("opens beside the parent with parentTileId/selection and never removes the parent", () => {
		const s = base();
		const child = tile("child", { kind: "chat", title: "Follow-up: hello" });
		const action = followUpOpenAction(s, "c", "hello", child);
		assert.ok(action);
		const next = studySpaceReducer(s, action);
		assert.equal(next.tiles.c, s.tiles.c, "parent stays open and unchanged");
		assert.equal(next.tiles.child?.state?.parentTileId, "c");
		assert.equal(next.tiles.child?.state?.selection, "hello");
		assert.equal(columnTileIds(next.columns[1]!).includes("c"), true);
		assert.equal(columnTileIds(next.columns[2]!).includes("child"), true, "new column directly right of the parent");
		const columnIndex = next.columns.findIndex((column) => columnTileIds(column).includes("child"));
		assert.equal(columnTileIds(next.columns[columnIndex - 1]!).includes("c"), true);
	});

	it("caps depth at 3, ignores self-parents and walks the chain for cycles", () => {
		const s = state([col("col-1", ["a", "b", "c"])], [tile("a"), tile("b"), tile("c")], "a");
		const marked = {
			...s,
			tiles: {
				a: tile("a", { state: { parentTileId: "b", depth: 1 } }),
				b: tile("b", { state: { parentTileId: "c", depth: 2 } }),
				c: tile("c", { state: { parentTileId: "a", depth: 3 } }),
			},
		};
		assert.equal(followUpOpenAction(marked, "c", "x", tile("child")), null, "cycle is ignored");
		assert.equal(followUpOpenAction(marked, "a", "x", tile("self")), null, "self-parent is ignored");
		const deep = state(
			[col("col-1", ["a"])],
			[tile("a", { state: { depth: FOLLOW_UP_MAX_DEPTH } })],
			"a",
		);
		assert.equal(followUpOpenAction(deep, "a", "x", tile("child")), null, "max depth is ignored");
	});
});

describe("float constants", () => {
	it("exposes the float key and a default frame for a slot", () => {
		assert.equal(STUDY_SPACE_FLOAT_KEY, "float");
		const s = base();
		const frame = floatStateFor(s.tiles.c!, s.columns[1]!);
		assert.equal(frame.originColumnId, "col-2");
		assert.equal(frame.index, 0);
		assert.ok(Number.isFinite(frame.x) && Number.isFinite(frame.y));
		assert.ok(frame.width >= FLOATING_MIN_WIDTH && frame.height >= FLOATING_MIN_HEIGHT);
	});
});

describe("registry parity", () => {
	it("every workspace action has a pure mapping entry (new-chat/note deliberately null)", () => {
		// A predecessor window plus a multi-tab focused window keeps every
		// sizing/stack/tab/move chord live.
		const s = state([{
			id: "col-1", width: "half", split: 0.5,
			groups: [
				{ id: "g-1", tabIds: ["a"], activeTabId: "a" },
				{ id: "g-2", tabIds: ["b", "c"], activeTabId: "b" },
			],
		}], [tile("a"), tile("b"), tile("c")], "b");
		for (const def of KEYBOARD_ACTIONS) {
			if (def.scope !== "workspace" || def.displayOnly) continue;
			const result = studySpaceActionForWorkspace(def.id, s);
			if (def.id === "ws-new-chat" || def.id === "ws-new-note" || def.id.startsWith("ws-scroll-")) {
				assert.equal(result, null, def.id);
			} else if (/^ws-focus-[4-9]$/.test(def.id)) {
				assert.equal(result, null, `${def.id} is out of range for three tiles`);
			} else {
				assert.notEqual(result, null, `${def.id} must map to an action`);
			}
		}
	});
});
