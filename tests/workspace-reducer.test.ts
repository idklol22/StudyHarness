import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_COLUMN_WIDTH,
	assertWorkspaceInvariant, duplicateWorkspaceIds, emptyWorkspaceLayout, parseWorkspaceLayout, removeId,
	serializeWorkspaceLayout, workspaceReducer,
	type Frame, type WorkspaceAction, type WorkspaceColumn, type WorkspaceLayout,
} from "../src/core/workspace.ts";

const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });
const col = (id: string, slots: string[][], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({
	id, width, slots, windows: slots.map((slot) => slot[0]!),
});
const lay = (columns: WorkspaceColumn[], floating: Record<string, Frame> = {}, focusedId: string | null = null): WorkspaceLayout => ({
	columns, floating, focusedId, collapsed: {},
});
function countId(layout: WorkspaceLayout, id: string): number {
	let count = 0;
	for (const column of layout.columns) {
		for (const slot of column.slots ?? column.windows.map((window) => [window])) {
			for (const window of slot) if (window === id) count++;
		}
	}
	if (id in layout.floating) count++;
	return count;
}

describe("workspace invariant", () => {
	it("catches a duplicate in two columns, twice in one slot, and docked + floating", () => {
		const cases = [
			lay([col("a", [["chat:x"]]), col("b", [["chat:x"]])]),
			lay([col("a", [["chat:x", "chat:x"]])]),
			lay([col("a", [["chat:x"]])], { "chat:x": frame() }),
		];
		for (const layout of cases) {
			assert.deepEqual(duplicateWorkspaceIds(layout), ["chat:x"]);
			assert.throws(() => assertWorkspaceInvariant(layout), /chat:x/);
		}
		const clean = lay([col("a", [["chat:x"]])]);
		assert.deepEqual(duplicateWorkspaceIds(clean), []);
		assert.doesNotThrow(() => assertWorkspaceInvariant(clean));
	});

	it("removing a stack anchor keeps its other members as separate slots", () => {
		const start = lay([col("a", [["chat:anchor", "chat:t1", "chat:t2"], ["chat:other"]])]);
		const next = workspaceReducer(start, { type: "close", id: "chat:anchor" });
		assert.deepEqual(next.columns[0]?.slots, [["chat:t1"], ["chat:t2"], ["chat:other"]]);
		assert.equal(countId(next, "chat:anchor"), 0);
		assert.equal(countId(start, "chat:anchor"), 1, "input unchanged");
	});

	it("every id-bearing action applied to a duplicated layout yields exactly one copy", () => {
		const duplicated = lay([
			col("a", [["chat:dup", "chat:anchor"], ["chat:dup"]]),
			col("b", [["chat:dup"]]),
		], { "chat:dup": frame() }, "chat:dup");
		const actions: WorkspaceAction[] = [
			{ type: "dock", id: "chat:dup", edge: "left" },
			{ type: "dock", id: "chat:dup", edge: "top", columnId: "b" },
			{ type: "move", id: "chat:dup", columnId: "b", index: 1 },
			{ type: "undock", id: "chat:dup", frame: frame(1, 2) },
			{ type: "stack", id: "chat:dup", ontoId: "chat:anchor" },
			{ type: "split", id: "chat:dup" },
			{ type: "reorderTab", id: "chat:dup", toColumnId: "a", toSlot: 0, toIndex: 0 },
			{ type: "focus", id: "chat:dup" },
			{ type: "setFrame", id: "chat:dup", frame: frame(3, 4) },
			{ type: "bringToFront", id: "chat:dup" },
			{ type: "close", id: "chat:dup" },
		];
		for (const action of actions) {
			const result = workspaceReducer(duplicated, action);
			assert.deepEqual(duplicateWorkspaceIds(result), [], action.type);
			assert.equal(countId(result, "chat:dup"), action.type === "close" ? 0 : 1, action.type);
			assert.equal(countId(duplicated, "chat:dup"), 4, `${action.type} mutated its input`);
		}
	});

	it("no-ops invalid inputs without touching the input object", () => {
		const start = lay([col("a", [["chat:x"], ["chat:y"]])]);
		const snapshot = JSON.stringify(start);
		const invalid: WorkspaceAction[] = [
			{ type: "resizeColumn", index: 0, dx: Number.NaN },
			{ type: "dock", id: "chat:z", edge: "right", width: Number.POSITIVE_INFINITY },
			{ type: "undock", id: "chat:x", frame: { x: 0, y: 0, width: Number.NaN, height: 10 } },
			{ type: "setFrame", id: "chat:x", frame: { x: 0, y: 0, width: 0, height: 10 } },
			{ type: "move", id: "chat:x", columnId: "missing", index: 0 },
			{ type: "stack", id: "chat:x", ontoId: "missing" },
			{ type: "reorderTab", id: "chat:x", toColumnId: "a", toSlot: 9, toIndex: 0 },
			{ type: "focus", id: "chat:unknown" },
			{ type: "close", id: "chat:unknown" },
		];
		for (const action of invalid) assert.equal(workspaceReducer(start, action), start, action.type);
		assert.equal(JSON.stringify(start), snapshot);
	});

	it("docking and undocking keep one copy and keep focus/collapse bookkeeping tidy", () => {
		const start = lay([], { "chat:x": frame() }, "chat:x");
		const docked = workspaceReducer(start, { type: "dock", id: "chat:x", edge: "left" });
		assert.equal(countId(docked, "chat:x"), 1);
		assert.deepEqual(docked.floating, {});
		assert.equal(docked.focusedId, "chat:x");
		const floating = workspaceReducer(docked, { type: "undock", id: "chat:x", frame: frame(5, 6) });
		assert.equal(countId(floating, "chat:x"), 1);
		assert.deepEqual(floating.columns, []);
		assert.deepEqual(floating.floating["chat:x"], frame(5, 6));
		assert.equal(workspaceReducer(floating, { type: "focus", id: "chat:x" }), floating);
		assert.deepEqual(duplicateWorkspaceIds(removeId(floating, "chat:x")), []);
	});

	it("undock introduces an absent id so a new follow-up can be added then focused", () => {
		const empty = emptyWorkspaceLayout();
		const snapshot = JSON.stringify(empty);
		const added = workspaceReducer(empty, {
			type: "undock", id: "followup:new", frame: frame(1, 2, 300, 200),
		});
		assert.notEqual(added, empty, "undock must insert an id that is not in the layout");
		assert.deepEqual(added.floating["followup:new"], frame(1, 2, 300, 200));
		assert.equal(countId(added, "followup:new"), 1);
		assert.equal(added.focusedId, null);
		assert.equal(JSON.stringify(empty), snapshot, "input unchanged");

		// The reconcile effect focuses only after the window was inserted.
		const focused = workspaceReducer(added, { type: "focus", id: "followup:new" });
		assert.equal(focused.focusedId, "followup:new");
		assert.equal(countId(focused, "followup:new"), 1);
		assert.deepEqual(duplicateWorkspaceIds(focused), []);
	});

	it("column resize applies per-move deltas without compounding pointer travel", () => {
		let current = lay([col("a", [["chat:a"]], 400), col("b", [["chat:b"]], 400)]);
		// Three pointermoves at cumulative offsets +10/+20/+30 px are sent as
		// per-move deltas (clientX - lastX) by startColumnResize. Sending the
		// cumulative offsets instead would add them to the changing width each
		// time and overshoot to [460, 340].
		let lastX = 0;
		for (const clientX of [10, 20, 30]) {
			const dx = clientX - lastX;
			lastX = clientX;
			current = workspaceReducer(current, { type: "resizeColumn", index: 0, dx });
		}
		// T34: the divider only resizes the left neighbour now; the right
		// column keeps its 400 px width and the row absorbs the extra pixels.
		assert.deepEqual(current.columns.map((column) => column.width), [430, 400]);
	});
});

describe("randomized reducer sequence", () => {
	it("keeps the invariant and never mutates its JSON input over 500 seeded actions", () => {
		const initial: WorkspaceLayout = {
			columns: [
				col("ca", [["chat:a", "chat:b"], ["chat:c"]]),
				col("cb", [["reader:pdf:1"]]),
			],
			floating: { "followup:t": frame(10, 10, 320, 240) },
			focusedId: "chat:a",
			collapsed: { "chat:b": true },
			sizes: { "chat:a": { width: 520 } },
			zOrder: ["followup:t"],
		};
		const pristine = JSON.stringify(initial);
		let seed = 0x2f6e2b1;
		const rand = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 0x100000000;
		};
		const pick = <T>(values: readonly T[]): T => values[Math.floor(rand() * values.length)]!;
		const ids = ["chat:a", "chat:b", "chat:c", "reader:pdf:1", "followup:t"] as const;
		const columns = ["ca", "cb", "cc"] as const;
		const edges = ["left", "right", "top", "bottom"] as const;
		const randomFrame = () => frame(rand() * 100, rand() * 100, 200 + rand() * 300, 150 + rand() * 200);

		let current = initial;
		for (let step = 0; step < 500; step++) {
			const id = pick(ids);
			const input = current;
			const before = JSON.stringify(input);
			let action: WorkspaceAction;
			switch (Math.floor(rand() * 11)) {
				case 0: action = { type: "dock", id, edge: pick(edges), width: 280 + rand() * 300, columnId: pick([...columns, undefined]) }; break;
				case 1: action = { type: "move", id, columnId: pick(columns), index: Math.floor(rand() * 4) }; break;
				case 2: action = { type: "undock", id, frame: randomFrame() }; break;
				case 3: action = { type: "stack", id, ontoId: pick(ids) }; break;
				case 4: action = { type: "split", id, columnId: pick([...columns, undefined]), index: Math.floor(rand() * 3) }; break;
				case 5: action = { type: "reorderTab", id, toColumnId: pick(columns), toSlot: Math.floor(rand() * 3), toIndex: Math.floor(rand() * 3) }; break;
				case 6: action = { type: "focus", id }; break;
				case 7: action = { type: "close", id }; break;
				case 8: action = { type: "setFrame", id, frame: randomFrame() }; break;
				case 9: action = { type: "resizeColumn", index: Math.floor(rand() * 3), dx: (rand() - 0.5) * 200 }; break;
				default: action = { type: "bringToFront", id }; break;
			}
			current = workspaceReducer(input, action);
			assert.deepEqual(duplicateWorkspaceIds(current), [], `step ${step}: ${JSON.stringify(action)}`);
			assert.equal(JSON.stringify(input), before, `step ${step} mutated its input`);
			assert.equal(JSON.stringify(initial), pristine, `step ${step} mutated the initial layout`);
		}
	});
});

describe("defensive parse", () => {
	it("repairs a persisted duplicate, keeps a valid focus, and normalises legacy windows", () => {
		const parsed = parseWorkspaceLayout({
			columns: [
				{ id: "a", width: 320, windows: ["chat:keep", "chat:dup", "chat:keep"] },
				{ id: "b", width: 320, slots: [["chat:dup", "chat:other"], ["chat:dup"]], windows: ["chat:dup"] },
			],
			floating: { "chat:dup": frame(1, 2), "reader:pdf:1": frame(3, 4) },
			focusedId: "chat:dup",
			collapsed: { "chat:keep": true, "chat:ghost": true },
			sizes: { "chat:keep": { width: 400 }, "chat:ghost": { height: 9 } },
			zOrder: ["chat:dup", "reader:pdf:1", "chat:ghost", "chat:dup"],
		})!;
		assert.deepEqual(duplicateWorkspaceIds(parsed), []);
		assert.deepEqual(parsed.columns[0]?.slots, [["chat:keep"], ["chat:dup"]]);
		assert.deepEqual(parsed.columns[0]?.windows, ["chat:keep", "chat:dup"]);
		assert.deepEqual(parsed.columns[1]?.slots, [["chat:other"]]);
		assert.deepEqual(parsed.floating, { "reader:pdf:1": frame(3, 4) });
		assert.equal(parsed.focusedId, "chat:dup");
		assert.deepEqual(parsed.collapsed, { "chat:keep": true });
		assert.deepEqual(parsed.sizes, { "chat:keep": { width: 400 } });
		assert.deepEqual(parsed.zOrder, ["chat:dup", "reader:pdf:1"]);
		assert.equal(parseWorkspaceLayout({ focusedId: "chat:ghost", floating: { "chat:x": frame() } })!.focusedId, null);
	});

	it("round-trips stacks, sizes, z-order and floating frames through serialize → parse", () => {
		const layout: WorkspaceLayout = {
			columns: [
				col("a", [["chat:a", "chat:b"], ["chat:c"]], 520),
				col("b", [["reader:pdf:1"]], 400),
			],
			floating: { "followup:t": frame(7, 8, 321, 222) },
			focusedId: "chat:b",
			collapsed: { "chat:c": true },
			sizes: { "chat:a": { width: 600, height: 250 } },
			zOrder: ["followup:t"],
		};
		assert.deepEqual(parseWorkspaceLayout(serializeWorkspaceLayout(layout)), layout);
	});
});
