import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_COLUMN_WIDTH, dockWindow, emptyWorkspaceLayout, hasDuplicateWindows, layoutWindowIds,
	moveWindow, openNestedFollowup, undockWindow,
	type Frame, type SnapEdge, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const PARENT = "followup:parent";
const CHILD = "followup:child";

const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const column = (id: string, windows: string[], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({ id, width, windows });
const layout = (columns: WorkspaceColumn[], floating: Record<string, Frame> = {}, focusedId: string | null = null): WorkspaceLayout => ({ columns, floating, focusedId, collapsed: {} });
const slug = (id: string) => `col-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** Window ids may live in columns or in `floating`; the invariant must hold
 *  across both slots, so count them together. */
const countId = (result: WorkspaceLayout, id: string): number => layoutWindowIds(result).filter((entry) => entry === id).length;

/** Deterministic LCG: a failing randomized run is reproducible by seed. */
function seeded(seed: number): () => number {
	let value = seed >>> 0;
	return () => {
		value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
		return value / 0x100000000;
	};
}

describe("layoutWindowIds / hasDuplicateWindows", () => {
	it("lists docked ids (left→right, top→bottom) then floating ids", () => {
		const start = layout([column("a", [PARENT, "chat:x"]), column("b", ["reader:pdf:1"])], { "followup:other": frame() });
		assert.deepEqual(layoutWindowIds(start), [PARENT, "chat:x", "reader:pdf:1", "followup:other"]);
		assert.equal(hasDuplicateWindows(start), false);
		assert.equal(hasDuplicateWindows(layout([])), false);
	});

	it("detects a window present twice in a column or in both slots", () => {
		assert.equal(hasDuplicateWindows(layout([column("a", [PARENT, PARENT])])), true);
		assert.equal(hasDuplicateWindows(layout([column("a", [PARENT])], { [PARENT]: frame() })), true);
	});
});

describe("openNestedFollowup", () => {
	it("docks the child in a fresh column right of the docked parent and keeps the parent intact", () => {
		const parentWidth = 360;
		const start = layout([
			column("left", ["chat:first"]),
			column("parent-col", [PARENT, "chat:sibling"], parentWidth),
			column("right", ["chat:last"]),
		], { "followup:other": frame() }, "chat:first");
		const snapshot = JSON.stringify(start);

		const next = openNestedFollowup(start, CHILD, PARENT);

		assert.equal(countId(next, PARENT), 1, "parent still present exactly once");
		assert.deepEqual(next.columns[1]!.windows, [PARENT, "chat:sibling"], "parent keeps its column and neighbours");
		assert.equal(next.columns[1]!.id, "parent-col");
		assert.equal(next.columns[1]!.width, parentWidth, "parent column width unchanged");
		assert.deepEqual(next.columns[2]!.windows, [CHILD], "child at the top of the new column");
		assert.equal(next.columns[2]!.id, slug(CHILD));
		assert.equal(next.columns[2]!.width, DEFAULT_COLUMN_WIDTH);
		assert.deepEqual(next.columns.map((c) => c.id), ["left", "parent-col", slug(CHILD), "right"]);
		assert.equal(next.floating[CHILD], undefined, "child is not floating");
		assert.equal(next.focusedId, CHILD);
		assert.equal(hasDuplicateWindows(next), false);
		assert.equal(JSON.stringify(start), snapshot, "input unchanged");
	});

	it("removes the child from an existing docked slot (including a multi-window column)", () => {
		const start = layout([
			column("old", ["chat:z", CHILD, "chat:y"]),
			column("parent-col", [PARENT, "chat:x"]),
		]);
		const next = openNestedFollowup(start, CHILD, PARENT);
		assert.equal(countId(next, CHILD), 1);
		assert.deepEqual(next.columns.map((c) => c.windows), [["chat:z", "chat:y"], [PARENT, "chat:x"], [CHILD]]);
		assert.equal(hasDuplicateWindows(next), false);
	});

	it("removes the child's floating frame before docking it", () => {
		const keep = frame(90, 91);
		const start = layout([column("parent-col", [PARENT])], { [CHILD]: frame(1, 2), "followup:keep": keep });
		const next = openNestedFollowup(start, CHILD, PARENT);
		assert.equal(countId(next, CHILD), 1);
		assert.equal(next.floating[CHILD], undefined);
		assert.deepEqual(next.floating["followup:keep"], keep, "unrelated floats survive");
		assert.deepEqual(next.columns.map((c) => c.windows), [[PARENT], [CHILD]]);
		assert.equal(hasDuplicateWindows(next), false);
	});

	it("falls back to right of the row when the parent is floating, leaving the parent float intact", () => {
		const parentFrame = frame(30, 40, 300, 200);
		const start = layout([column("a", ["chat:first"])], { [PARENT]: parentFrame }, "chat:first");
		const next = openNestedFollowup(start, CHILD, PARENT);
		assert.equal(countId(next, PARENT), 1);
		assert.deepEqual(next.floating[PARENT], parentFrame, "parent stays floating at its frame");
		assert.deepEqual(next.columns.map((c) => c.windows), [["chat:first"], [CHILD]], "child docked at far right");
		assert.equal(next.floating[CHILD], undefined, "child never floats beside the parent");
		assert.equal(next.focusedId, CHILD);
		assert.equal(hasDuplicateWindows(next), false);
	});
});

describe("mixed layout actions preserve the one-slot-per-window invariant", () => {
	it("never duplicates a window across random dock/move/undock/openNested actions", () => {
		const rand = seeded(0x7a11);
		const ids = [PARENT, CHILD, "followup:nested", "chat:a", "chat:b", "reader:pdf:1"];
		const edges: readonly SnapEdge[] = ["left", "right", "top", "bottom"];
		const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
		const counts = { dock: 0, move: 0, undock: 0, openNested: 0 };

		let current = emptyWorkspaceLayout();
		current = dockWindow(current, PARENT, "right");
		current = dockWindow(current, "chat:a", "right");
		for (let step = 0; step < 400; step++) {
			const id = pick(ids);
			const roll = rand();
			if (roll < 0.25) {
				current = dockWindow(current, id, pick(edges));
				counts.dock++;
			} else if (roll < 0.5) {
				// The UI only moves an already docked window within the column row.
				const docked = layoutWindowIds(current).filter((entry) => current.columns.some((c) => c.windows.includes(entry)));
				if (!docked.length || !current.columns.length) continue;
				const target = pick(current.columns);
				current = { ...current, columns: moveWindow(current.columns, pick(docked), target.id, Math.floor(rand() * (target.windows.length + 1))) };
				counts.move++;
			} else if (roll < 0.75) {
				current = undockWindow(current, id, frame(Math.floor(rand() * 200), Math.floor(rand() * 200)));
				counts.undock++;
			} else {
				const parent = pick(ids.filter((entry) => entry !== id));
				current = openNestedFollowup(current, id, parent);
				counts.openNested++;
			}
			assert.equal(hasDuplicateWindows(current), false, `duplicate window after step ${step} (${JSON.stringify(current)})`);
		}
		for (const [action, count] of Object.entries(counts)) assert.ok(count > 0, `${action} was exercised`);
	});
});
