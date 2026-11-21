import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_COLUMN_WIDTH, MIN_COLUMN_WIDTH, SNAP_MARGIN, WORKSPACE_STORAGE_PREFIX,
	columnAtPoint, dockBesideWindow, dockWindow, emptyWorkspaceLayout, layoutFromSideWindows,
	moveWindow, parseWorkspaceLayout, previewRect, resizeColumns, serializeWorkspaceLayout,
	snapEdge, undockWindow, workspaceStorageKey,
	type Frame, type WorkspaceColumn, type WorkspaceLayout, type WorkspaceWindow,
} from "../src/core/workspace.ts";

const area = { left: 100, top: 50, width: 1000, height: 600 };
const win = (id: string, kind: WorkspaceWindow["kind"] = "chat"): WorkspaceWindow => ({ id, kind, refId: id, title: id });
const column = (id: string, windows: string[], width = DEFAULT_COLUMN_WIDTH): WorkspaceColumn => ({ id, width, windows, slots: windows.map((window) => [window]) });
const layout = (columns: WorkspaceColumn[], floating: Record<string, Frame> = {}, focusedId: string | null = null): WorkspaceLayout => ({ columns, floating, focusedId, collapsed: {} });
const frame = (x = 10, y = 20, width = 400, height = 300): Frame => ({ x, y, width, height });

describe("constants", () => {
	it("exposes the shared storage prefix", () => {
		assert.equal(WORKSPACE_STORAGE_PREFIX, "lh:workspace:");
		assert.equal(workspaceStorageKey("chat_1"), "lh:workspace:chat_1");
		assert.equal(SNAP_MARGIN, 48);
		assert.equal(MIN_COLUMN_WIDTH, 280);
		assert.equal(DEFAULT_COLUMN_WIDTH, 480);
	});
});

describe("snapEdge", () => {
	it("returns null in the center and outside the board", () => {
		assert.equal(snapEdge({ x: 600, y: 350 }, area), null);
		assert.equal(snapEdge({ x: 99, y: 350 }, area), null);
		assert.equal(snapEdge({ x: 1200, y: 350 }, area), null);
		assert.equal(snapEdge({ x: 600, y: 40 }, area), null);
	});

	it("snaps to each edge inside the margin", () => {
		assert.equal(snapEdge({ x: 110, y: 350 }, area), "left");
		assert.equal(snapEdge({ x: 1090, y: 350 }, area), "right");
		assert.equal(snapEdge({ x: 600, y: 60 }, area), "top");
		assert.equal(snapEdge({ x: 600, y: 640 }, area), "bottom");
	});

	it("accepts clientX/clientY and x/y frames alike", () => {
		assert.equal(snapEdge({ clientX: 105, clientY: 350 }, area), "left");
		assert.equal(snapEdge({ x: 105, y: 350 }, { x: 100, y: 50, width: 1000, height: 600 }), "left");
	});

	it("resolves ties left → right → top → bottom", () => {
		// A tiny square: every edge is 10px away from the pointer.
		const tiny = { left: 0, top: 0, width: 20, height: 20 };
		assert.equal(snapEdge({ x: 10, y: 10 }, tiny, 20), "left");
	});

	it("respects a custom margin", () => {
		assert.equal(snapEdge({ x: 180, y: 350 }, area, 100), "left");
		assert.equal(snapEdge({ x: 180, y: 350 }, area, 48), null);
	});
});

describe("previewRect", () => {
	it("gives left/right 40% of the board", () => {
		assert.deepEqual(previewRect("left", area), { left: 100, top: 50, width: 400, height: 600 });
		assert.deepEqual(previewRect("right", area), { left: 700, top: 50, width: 400, height: 600 });
	});

	it("gives top/bottom 40% of the hovered column", () => {
		const col = { left: 100, top: 50, width: 300, height: 500 };
		assert.deepEqual(previewRect("top", area, col), { left: 100, top: 50, width: 300, height: 200 });
		assert.deepEqual(previewRect("bottom", area, col), { left: 100, top: 350, width: 300, height: 200 });
	});

	it("falls back to the board when no column is supplied", () => {
		assert.deepEqual(previewRect("bottom", area), { left: 100, top: 410, width: 1000, height: 240 });
	});
});

describe("columnAtPoint", () => {
	const columns = [column("a", ["chat:a"], 300), column("b", ["chat:b"], 200), column("c", ["chat:c"], 400)];

	it("resolves columns and boundaries from the row origin", () => {
		assert.equal(columnAtPoint(columns, 100, 100), "a");
		assert.equal(columnAtPoint(columns, 399, 100), "a");
		assert.equal(columnAtPoint(columns, 400, 100), "b"); // boundary belongs to the right column
		assert.equal(columnAtPoint(columns, 599, 100), "b");
		assert.equal(columnAtPoint(columns, 600, 100), "c");
	});

	it("clamps outside points and tolerates an empty row", () => {
		assert.equal(columnAtPoint(columns, 50, 100), "a");
		assert.equal(columnAtPoint(columns, 5000, 100), "c");
		assert.equal(columnAtPoint([], 100, 100), null);
	});
});

describe("dockWindow", () => {
	it("unshifts left, pushes right and removes the floating frame", () => {
		const start = layout([], { "chat:x": frame() }, "chat:x");
		const left = dockWindow(start, "chat:x", "left");
		assert.deepEqual(left.columns, [{ id: slug("chat:x"), width: DEFAULT_COLUMN_WIDTH, windows: ["chat:x"], slots: [["chat:x"]] }]);
		assert.deepEqual(left.floating, {});
		assert.equal(left.focusedId, "chat:x");

		const right = dockWindow(start, "chat:x", "right", 320);
		assert.equal(right.columns[0]?.windows[0], "chat:x");
		assert.equal(right.columns[0]?.width, 320);
	});

	it("inserts top/bottom at the target column's edges", () => {
		const start = layout([column("host", ["chat:a", "chat:b"])], { "chat:z": frame() });
		const top = dockWindow(start, "chat:z", "top", DEFAULT_COLUMN_WIDTH, "host");
		assert.deepEqual(top.columns[0]?.windows, ["chat:z", "chat:a", "chat:b"]);
		const bottom = dockWindow(start, "chat:z", "bottom", DEFAULT_COLUMN_WIDTH, "host");
		assert.deepEqual(bottom.columns[0]?.windows, ["chat:a", "chat:b", "chat:z"]);
	});

	it("never duplicates and never mutates its input", () => {
		const start = layout([column("a", ["chat:x"]), column("b", ["chat:y"])]);
		const snapshot = JSON.stringify(start);
		const again = dockWindow(start, "chat:x", "right");
		assert.equal(again.columns.filter((col) => col.windows.includes("chat:x")).length, 1);
		assert.equal(JSON.stringify(start), snapshot);
	});
});

function slug(id: string): string {
	return `col-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

describe("undockWindow", () => {
	it("drops empty columns and records the frame without mutating", () => {
		const start = layout([column("a", ["chat:x"]), column("b", ["chat:y"])]);
		const snapshot = JSON.stringify(start);
		const next = undockWindow(start, "chat:x", frame(12, 34));
		assert.deepEqual(next.columns, [column("b", ["chat:y"])]);
		assert.deepEqual(next.floating["chat:x"], frame(12, 34));
		assert.equal(JSON.stringify(start), snapshot);
	});
});

describe("resizeColumns", () => {
	it("grows only the left neighbour — no pair-sum preservation or screen cap", () => {
		const cols = [column("a", ["chat:a"], 400), column("b", ["chat:b"], 400)];
		const next = resizeColumns(cols, 0, 1200);
		assert.equal(next[0]?.width, 1600);
		assert.equal(next[1]?.width, 400, "the right column is untouched");
		assert.equal(next[0]!.width + next[1]!.width, 2000, "the pair's sum is free to grow");
		assert.equal(cols[0]?.width, 400, "input unchanged");
	});

	it("clamps the left neighbour at MIN_COLUMN_WIDTH and ignores invalid dividers", () => {
		const cols = [column("a", ["chat:a"], 300), column("b", ["chat:b"], 300)];
		assert.equal(resizeColumns(cols, 0, -500)[0]?.width, MIN_COLUMN_WIDTH);
		assert.equal(resizeColumns(cols, 0, 500)[1]?.width, 300, "right stays put");
		assert.deepEqual(resizeColumns(cols, 9, 50).map((c) => c.width), [300, 300]);
		assert.deepEqual(resizeColumns(cols, 1, 50).map((c) => c.width), [300, 300], "one divider for two columns");
	});
});

describe("moveWindow", () => {
	it("reorders within a column", () => {
		const cols = [column("a", ["chat:x", "chat:y", "chat:z"])];
		assert.deepEqual(moveWindow(cols, "chat:z", "a", 0)[0]?.windows, ["chat:z", "chat:x", "chat:y"]);
	});

	it("drops into another column and prunes the emptied one", () => {
		const cols = [column("a", ["chat:x"]), column("b", ["chat:y", "chat:z"])];
		const next = moveWindow(cols, "chat:x", "b", 1);
		assert.deepEqual(next.map((c) => c.id), ["b"]);
		assert.deepEqual(next[0]?.windows, ["chat:y", "chat:x", "chat:z"]);
	});
});

describe("dockBesideWindow", () => {
	it("creates a column right of the parent and keeps the parent intact", () => {
		const start = layout([column("a", ["followup:parent", "chat:other"])]);
		const next = dockBesideWindow(start, "followup:child", "followup:parent");
		assert.deepEqual(next.columns.map((c) => c.windows), [["followup:parent", "chat:other"], ["followup:child"]]);
		assert.equal(next.focusedId, "followup:child");
		assert.equal(start.columns.length, 1, "input unchanged");
	});
});

describe("parseWorkspaceLayout / serializeWorkspaceLayout", () => {
	it("round-trips a valid layout", () => {
		const start = layout([column("a", ["chat:a"], 320)], { "reader:pdf:1": frame(5, 6, 300, 200) }, "chat:a");
		start.collapsed["reader:pdf:1"] = true;
		assert.deepEqual(parseWorkspaceLayout(serializeWorkspaceLayout(start)), start);
	});

	it("drops junk ids, bad frames, negative widths and repairs focus", () => {
		const raw = {
			columns: [
				{ id: "a", width: -5, windows: ["chat:ok", "bad id!", "chat:ok", "followup:x"] },
				{ id: "b", width: 0, windows: ["reader:pdf:1"] },
				{ id: "a", width: 999, windows: ["chat:dupe"] },
			],
			floating: { "chat:ok": frame(), "reader:pdf:2": { x: NaN, y: 0, width: 10, height: 10 }, "chat:gone": { x: 0, y: 0, width: -1, height: 2 } },
			collapsed: { "chat:ok": true, "unknown:1": true },
			focusedId: "chat:missing",
		};
		const parsed = parseWorkspaceLayout(raw)!;
		assert.deepEqual(parsed.columns, [
			{ id: "a", width: MIN_COLUMN_WIDTH, windows: ["chat:ok", "followup:x"], slots: [["chat:ok"], ["followup:x"]] },
			{ id: "b", width: MIN_COLUMN_WIDTH, windows: ["reader:pdf:1"], slots: [["reader:pdf:1"]] },
		]);
		assert.deepEqual(parsed.floating, {});
		assert.deepEqual(parsed.collapsed, { "chat:ok": true });
		assert.equal(parsed.focusedId, null);
	});

	it("filters unknown ids when a known-id set is supplied", () => {
		const start = layout([column("a", ["chat:a", "chat:b"])], { "chat:c": frame() }, "chat:b");
		const parsed = parseWorkspaceLayout(serializeWorkspaceLayout(start), ["chat:b"])!;
		assert.deepEqual(parsed.columns, [{ id: "a", width: DEFAULT_COLUMN_WIDTH, windows: ["chat:b"], slots: [["chat:b"]] }]);
		assert.deepEqual(parsed.floating, {});
		assert.equal(parsed.focusedId, "chat:b");
	});

	it("tolerates partial records and rejects corrupt ones", () => {
		assert.deepEqual(parseWorkspaceLayout({}), emptyWorkspaceLayout());
		assert.deepEqual(parseWorkspaceLayout({ columns: [{ id: "a", width: 300, windows: ["chat:a"] }] }), layout([column("a", ["chat:a"], 300)]));
		assert.equal(parseWorkspaceLayout("not json"), null);
		assert.equal(parseWorkspaceLayout("[]"), null);
		assert.equal(parseWorkspaceLayout(null), null);
	});

	it("migrates old side-window frames into floating follow-ups", () => {
		const old = {
			windows: {
				side_a: { frame: frame(10, 20), collapsed: false },
				side_b: { frame: frame(40, 50), collapsed: true },
			},
			focusedThreadId: "side_a",
			arranged: false,
		};
		assert.deepEqual(layoutFromSideWindows(old, ["side_a", "side_b"]), {
			columns: [],
			floating: { "followup:side_a": frame(10, 20), "followup:side_b": frame(40, 50) },
			focusedId: "followup:side_a",
			collapsed: { "followup:side_b": true },
		});
		assert.equal(layoutFromSideWindows("not json"), null);
	});
});
