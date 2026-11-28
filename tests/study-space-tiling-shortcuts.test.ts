/** T158 — pure tiling key map, action factories, reducer results and rebinding. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SHORTCUT_GROUPS,
	STUDY_SPACE_SHORTCUTS,
	STUDY_SPACE_KEYS_STORAGE,
	appShortcutConflicts,
	bindingForShortcut,
	fullscreenAction,
	gatherAction,
	joinNeighbourAction,
	loadShortcutOverrides,
	quarterAction,
	quarterMoveAction,
	resetShortcutOverrides,
	saveShortcutOverrides,
	shortcutConflicts,
	spreadAction,
	splitOutAction,
	stackFocusedAction,
	studySpaceShortcutAction,
	studySpaceShortcutForBinding,
	widthStepAction,
	type StudySpaceShortcutOverrides,
} from "../src/core/study-space/shortcuts.ts";
import {
	columnTileIds,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import { formatKeycap } from "../src/core/keyboard.ts";

const tile = (id: string): TileRef => ({ id, kind: "pdf", subjectId: "s1", title: `Tile ${id}` });
const col = (id: string, tabIds: string[][], width: Column["width"] = "full"): Column => ({
	id,
	width,
	split: 0.5,
	groups: tabIds.map((ids, index) => ({
		id: `${id}-g${index}`, tabIds: [...ids], activeTabId: ids[0]!,
	})),
});
const state = (columns: Column[], focusedTileId: string): StudySpaceState => ({
	columns,
	tiles: Object.fromEntries(columns.flatMap((c) => columnTileIds(c)).map((id) => [id, tile(id)])),
	focusedTileId,
	filesWidth: 280,
	filesCollapsed: false,
	overviewOpen: false,
	floating: {},
});
const run = (s: StudySpaceState, action: ReturnType<typeof studySpaceShortcutAction>) => {
	assert.ok(action);
	return studySpaceReducer(s, action);
};

class MemoryStorage {
	store = new Map<string, string>();
	getItem(key: string) { return this.store.get(key) ?? null; }
	setItem(key: string, value: string) { this.store.set(key, value); }
	removeItem(key: string) { this.store.delete(key); }
}

describe("T158 — key map", () => {
	it("every default combo resolves to its own action and no two defaults conflict", () => {
		const seen = new Set<string>();
		for (const def of STUDY_SPACE_SHORTCUTS) {
			const binding = bindingForShortcut(def.id);
			assert.ok(binding, `${def.id} has a binding`);
			assert.equal(seen.has(binding), false, `duplicate default: ${binding}`);
			seen.add(binding);
			assert.equal(studySpaceShortcutForBinding(binding), def.id, binding);
			assert.deepEqual(shortcutConflicts(binding, def.id), [], binding);
			assert.ok(Array.isArray(def.diagram.before) && Array.isArray(def.diagram.after));
		}
	});

	it("cards are grouped into exactly the six gallery sections, all populated", () => {
		assert.deepEqual([...new Set(STUDY_SPACE_SHORTCUTS.map((def) => def.group))], [...SHORTCUT_GROUPS]);
		for (const group of SHORTCUT_GROUPS) {
			assert.ok(STUDY_SPACE_SHORTCUTS.some((def) => def.group === group), group);
		}
	});

	it("the specified chords map to the specified ids", () => {
		const expected: Record<string, string> = {
			"mod+alt+shift+arrowleft": "ws-join-left",
			"mod+alt+shift+arrowright": "ws-join-right",
			"mod+alt+shift+arrowdown": "ws-split-out",
			"mod+alt+arrowdown": "ws-stack-below",
			"mod+alt+arrowup": "ws-stack-above",
			"mod+alt+g": "ws-gather",
			"mod+alt+shift+g": "ws-spread",
			"mod+alt+1": "ws-quarter-1",
			"mod+alt+2": "ws-quarter-2",
			"mod+alt+3": "ws-quarter-3",
			"mod+alt+4": "ws-quarter-4",
			"mod+alt+bracketleft": "ws-width-prev",
			"mod+alt+bracketright": "ws-width-next",
			"mod+alt+f": "ws-fullscreen",
			"mod+/": "ws-gallery",
		};
		for (const [binding, id] of Object.entries(expected)) {
			assert.equal(studySpaceShortcutForBinding(binding), id, binding);
		}
	});
});

describe("T158 — reducer results", () => {
	it("join left/right moves only the focused tab into the neighbour window", () => {
		const s = state([col("col-1", [["a"]]), col("col-2", [["b"], ["c"]])], "b");
		const left = run(s, joinNeighbourAction(s, -1));
		assert.deepEqual(columnTileIds(left.columns[0]!), ["a", "b"]);
		assert.equal(left.focusedTileId, "b");
		assert.equal(left.columns[0]!.groups[0]!.activeTabId, "b");
		assert.deepEqual(left.columns.map(columnTileIds), [["a", "b"], ["c"]]);
		const three = state([col("col-1", [["a"]]), col("col-2", [["b"]]), col("col-3", [["c"]])], "b");
		const right = run(three, joinNeighbourAction(three, 1));
		assert.deepEqual(right.columns.map(columnTileIds), [["a"], ["c", "b"]],
			"approaching from the left joins the neighbour's first window");
	});

	it("split out pulls the focused tab into a new column next to its window", () => {
		const s = state([col("col-1", [["a", "b"]]), col("col-2", [["c"]])], "b");
		const next = run(s, splitOutAction(s));
		assert.deepEqual(next.columns.map(columnTileIds), [["a"], ["b"], ["c"]]);
		assert.equal(next.focusedTileId, "b");
	});

	it("stack above/below makes a separate window in the same column", () => {
		const s = state([col("col-1", [["a"]]), col("col-2", [["b"]])], "b");
		const below = run(s, stackFocusedAction(s, "bottom"));
		assert.deepEqual(below.columns.map((c) => c.groups.map((g) => g.tabIds)), [[["a"]], [["b"]]]);
		assert.equal(below.columns[1]!.id, "col-2", "the column is kept, not replaced by a new one");
		const above = run(s, stackFocusedAction(s, "top"));
		assert.deepEqual(above.columns.map((c) => c.groups.map((g) => g.tabIds)), [[["a"]], [["b"]]]);
		const stacked = state([col("col-1", [["a", "b"], ["c"]])], "b");
		const next = run(stacked, stackFocusedAction(stacked, "bottom"));
		assert.deepEqual(next.columns[0]!.groups.map((g) => g.tabIds), [["c"], ["a", "b"]],
			"the focused window trades places with the neighbour below it");
	});

	it("gather collects every tab into the focused window; spread undoes it", () => {
		const s = state([col("col-1", [["a", "b"]]), col("col-2", [["c"]]), col("col-3", [["d"]])], "c");
		const gathered = run(s, gatherAction(s));
		assert.equal(gathered.columns.length, 1);
		assert.deepEqual(gathered.columns[0]!.groups.map((g) => g.tabIds), [["c", "a", "b", "d"]]);
		assert.equal(gathered.columns[0]!.groups[0]!.activeTabId, "c");
		const spread = run(gathered, spreadAction(gathered));
		assert.deepEqual(spread.columns.map(columnTileIds), [["c"], ["a"], ["b"], ["d"]]);
	});

	it("quarters place a half-width column with top/bottom windows and arrows move it", () => {
		const s = state([col("col-1", [["a"]], "third"), col("col-2", [["b"]], "third")], "b");
		const tl = run(s, quarterAction(s, "tl"));
		assert.equal(tl.columns[0]!.width, "half");
		assert.deepEqual(tl.columns[0]!.groups.map((g) => g.tabIds), [["b"], ["a"]]);
		assert.deepEqual(tl.quarter, { tileId: "b", quadrant: "tl" });
		const br = run(tl, quarterAction(tl, "br"));
		assert.equal(br.columns[br.columns.length - 1]!.width, "half");
		assert.deepEqual(br.columns[br.columns.length - 1]!.groups.map((g) => g.tabIds), [["a"], ["b"]]);
		assert.deepEqual(br.quarter, { tileId: "b", quadrant: "br" });
		const movedRight = run(br, quarterMoveAction(br, 1));
		assert.equal(movedRight.quarter?.quadrant, "br", "already at the right edge");
		const movedLeft = run(br, quarterMoveAction(br, -1));
		assert.equal(movedLeft.quarter?.quadrant, "bl");
		const movedUp = run(movedLeft, quarterMoveAction(movedLeft, "up"));
		assert.equal(movedUp.quarter?.quadrant, "tl");
		const movedDown = run(movedUp, quarterMoveAction(movedUp, "down"));
		assert.equal(movedDown.quarter?.quadrant, "bl");
		// Ctrl+Alt+↑/↓ stack normally; inside a quarter they move quarters.
		assert.deepEqual(studySpaceShortcutAction("ws-stack-above", movedLeft),
			{ type: "setQuarter", id: "b", quadrant: "tl" });
		assert.deepEqual(studySpaceShortcutAction("ws-stack-below", movedUp),
			{ type: "setQuarter", id: "b", quadrant: "bl" });
		assert.deepEqual(studySpaceShortcutAction("ws-stack-below", s),
			{ type: "stackFocused", id: "b", edge: "bottom" });
	});

	it("widths cycle 1/3 → 1/2 → 2/3 → full and wrap backwards", () => {
		const s = state([col("col-1", [["a"]], "third")], "a");
		assert.equal(run(s, widthStepAction(s, 1)).columns[0]!.width, "half");
		const full = state([col("col-1", [["a"]], "full")], "a");
		assert.equal(run(full, widthStepAction(full, 1)).columns[0]!.width, "third");
		assert.equal(run(full, widthStepAction(full, -1)).columns[0]!.width, "twothirds");
	});

	it("fullscreen toggles a view without changing the layout and restores exactly", () => {
		const s = state([col("col-1", [["a", "b"]]), col("col-2", [["c"]], "half")], "b");
		const action = fullscreenAction(s);
		assert.deepEqual(action, { type: "setFullscreen", id: "b" });
		const inFull = studySpaceReducer(s, action!);
		assert.equal(inFull.fullscreenTileId, "b");
		assert.deepEqual(inFull.columns, s.columns, "no column is removed or resized");
		const out = run(inFull, fullscreenAction(inFull));
		assert.equal(out.fullscreenTileId, null);
		assert.deepEqual(out.columns, s.columns);
		assert.deepEqual(out.tiles, s.tiles);
	});
});

describe("T158 — custom bindings", () => {
	it("saves overrides under lh.studyspace.keys, resolves them and resets", () => {
		const storage = new MemoryStorage();
		const overrides: StudySpaceShortcutOverrides = { "ws-gather": "mod+alt+z" };
		saveShortcutOverrides(overrides, storage);
		assert.ok(storage.getItem(STUDY_SPACE_KEYS_STORAGE));
		assert.deepEqual(loadShortcutOverrides(storage), overrides);
		assert.equal(bindingForShortcut("ws-gather", overrides), "mod+alt+z");
		assert.equal(studySpaceShortcutForBinding("mod+alt+z", overrides), "ws-gather");
		assert.deepEqual(shortcutConflicts("mod+alt+z", "ws-gather", overrides), []);
		resetShortcutOverrides(storage);
		assert.equal(storage.getItem(STUDY_SPACE_KEYS_STORAGE), null);
		assert.deepEqual(loadShortcutOverrides(storage), {});
	});

	it("detects conflicts with another gallery card and with app defaults", () => {
		assert.deepEqual(shortcutConflicts("mod+alt+g", "ws-gather"), []);
		assert.deepEqual(shortcutConflicts("mod+alt+g"), ["ws-gather"]);
		assert.ok(appShortcutConflicts("mod+k").includes("open-search-palette"));
		assert.ok(appShortcutConflicts("mod+alt+f", "ws-fullscreen").includes("ws-toggle-float"),
			"rebinds must warn that the legacy full-ish chord belongs to float/dock");
		assert.equal(studySpaceShortcutAction("ws-gallery", state([col("col-1", [["a"]])], "a")), null);
	});
});

describe("T158 review fixes — pure regressions", () => {
	it("review 4 — fullscreen refuses a floating tile, still toggles a docked one", () => {
		let s = state([col("col-1", [["a"]])], "a");
		s = studySpaceReducer(s, { type: "floatTile", id: "a" });
		assert.equal(fullscreenAction(s), null, "a float has no full-size frame to fill the strip");
		const docked = studySpaceReducer(s, { type: "dockTile", id: "a", columnId: "col-1", index: 0 });
		assert.deepEqual(fullscreenAction(docked), { type: "setFullscreen", id: "a" });
	});

	it("review 6 — a card click resolves exactly like its contextual chord", () => {
		const s = state([col("col-1", [["a"]])], "a");
		// Outside a quarter the left/right chord belongs to the legacy snap
		// handler, so both paths must no-op (never silently fall back to tl).
		assert.equal(studySpaceShortcutAction("ws-quarter-left", s), null);
		assert.equal(studySpaceShortcutAction("ws-quarter-right", s), null);
		const quartered = run(s, quarterAction(s, "br"));
		assert.deepEqual(studySpaceShortcutAction("ws-quarter-left", quartered),
			{ type: "setQuarter", id: "a", quadrant: "bl" });
		assert.deepEqual(studySpaceShortcutAction("ws-quarter-right", quartered),
			{ type: "setQuarter", id: "a", quadrant: "br" });
		// Up/down keep the documented contextual behaviour on their own chords.
		assert.deepEqual(studySpaceShortcutAction("ws-stack-above", quartered),
			{ type: "setQuarter", id: "a", quadrant: "tr" });
		assert.deepEqual(studySpaceShortcutAction("ws-stack-below", quartered),
			{ type: "setQuarter", id: "a", quadrant: "br" });
	});

	it("review 7 — keycaps use the cheat sheet's glyph vocabulary", () => {
		assert.equal(formatKeycap("arrowleft"), "←");
		assert.equal(formatKeycap("bracketleft"), "[");
		assert.equal(formatKeycap("pagedown"), "PAGEDOWN");
		assert.ok(/^(Ctrl|⌘)$/.test(formatKeycap("mod")));
	});
});
