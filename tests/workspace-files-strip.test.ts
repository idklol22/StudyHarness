import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FILES_STRIP_WIDTH, FILES_WINDOW_ID, MIN_COLUMN_WIDTH,
	assertWorkspaceInvariant, defaultWorkspaceLayout, dockBeforeFilesStrip,
	dockWindow, emptyWorkspaceLayout, newWindowAction, parseWorkspaceLayout,
	resetSizes, serializeWorkspaceLayout, workspaceReducer,
	type WorkspaceColumn, type WorkspaceLayout, type WorkspaceWindow,
} from "../src/core/workspace.ts";
import { emptyPanel, initialPanelItems, type PanelItem } from "../components/panel/panel-store.ts";

const column = (id: string, windows: string[], width = 480): WorkspaceColumn => ({
	id, width, windows, slots: windows.map((window) => [window]),
});
const record = (columns: WorkspaceColumn[]): WorkspaceLayout => ({
	columns, floating: {}, focusedId: null, collapsed: {},
});

describe("T47 — default narrow files strip at the right edge", () => {
	it("1. defaultWorkspaceLayout is one 220px strip with fresh objects each call", () => {
		assert.equal(FILES_STRIP_WIDTH, 220);
		const a = defaultWorkspaceLayout();
		assert.equal(a.columns.length, 1);
		assert.deepEqual(a.columns[0], {
			id: "col-files-strip",
			width: 220,
			slots: [[FILES_WINDOW_ID]],
			windows: [FILES_WINDOW_ID],
		});
		assert.equal(a.columns[0]!.width, 220);
		assert.deepEqual(a.floating, {});
		assert.equal(a.focusedId, null);
		assert.deepEqual(a.collapsed, {});

		const b = defaultWorkspaceLayout();
		assert.notEqual(a, b);
		assert.notEqual(a.columns, b.columns);
		assert.notEqual(a.columns[0], b.columns[0]);
		assert.notEqual(a.columns[0]!.slots, b.columns[0]!.slots);
		assert.deepEqual(b, a, "both defaults have the same value");
	});

	it("2. dockBeforeFilesStrip keeps the strip last for pdf/note/figure/chat", () => {
		const start = defaultWorkspaceLayout();
		let current = start;
		for (const id of ["reader:pdf:m1", "reader:note:n1", "reader:figure:s1", "chat:c1"]) {
			const next = dockBeforeFilesStrip(current, id);
			assert.equal(next.columns.length, current.columns.length + 1);
			assert.equal(next.columns[next.columns.length - 1]!.windows[0], FILES_WINDOW_ID);
			assert.equal(next.columns[next.columns.length - 2]!.windows[0], id);
			assert.equal(next.focusedId, id);
			assert.doesNotThrow(() => assertWorkspaceInvariant(next));
			current = next;
		}
		assert.equal(current.columns[current.columns.length - 1]!.windows[0], FILES_WINDOW_ID);
		assert.deepEqual(current.columns.at(-2)!.windows, ["chat:c1"]);
		assert.equal(start.columns.length, 1, "input layout untouched");
	});

	it("3. newWindowAction is unchanged — a first pdf still docks right on empty", () => {
		const win: WorkspaceWindow = {
			id: "reader:pdf:m1", kind: "reader", refId: "pdf:m1", title: "PDF", stackKey: "files",
		};
		assert.deepEqual(newWindowAction(emptyWorkspaceLayout(), win), {
			type: "dock", id: win.id, edge: "right", width: 480,
		});
		// It is the reconcile seam, not newWindowAction, that places it left of
		// the strip.
		const seam = dockBeforeFilesStrip(defaultWorkspaceLayout(), win.id);
		assert.deepEqual(seam.columns.map((c) => c.windows[0]), [win.id, FILES_WINDOW_ID]);
		assert.deepEqual(dockWindow(emptyWorkspaceLayout(), win.id, "right"),
			workspaceReducer(emptyWorkspaceLayout(), newWindowAction(emptyWorkspaceLayout(), win)));
	});

	it("4. parseWorkspaceLayout keeps a 200/220 strip, floors normal columns, drops duplicate strip ids", () => {
		for (const width of [200, 220]) {
			const parsed = parseWorkspaceLayout(record([column("col-files", [FILES_WINDOW_ID], width)]));
			assert.equal(parsed?.columns[0]!.width, width);
		}
		const normal = parseWorkspaceLayout(record([column("a", ["chat:a"], 100)]));
		assert.equal(normal?.columns[0]!.width, MIN_COLUMN_WIDTH);
		assert.equal(MIN_COLUMN_WIDTH, 280);

		const dupes = parseWorkspaceLayout(record([
			column("col-files", [FILES_WINDOW_ID], 220),
			column("col-files-2", [FILES_WINDOW_ID], 220),
		]));
		assert.equal(dupes?.columns.length, 1);
		assert.deepEqual(dupes?.columns[0]!.windows, [FILES_WINDOW_ID]);
	});

	it("5. resetSizes pins the strip to 220 and splits the remaining host width over normal columns", () => {
		const pdf = column("col-pdf", ["reader:pdf:m1"], 400);
		const strip = column("col-files-strip", [FILES_WINDOW_ID], 300);
		const floating = { "chat:float": { x: 1, y: 2, width: 3, height: 4 } };
		const start: WorkspaceLayout = {
			columns: [pdf, strip], floating, focusedId: "reader:pdf:m1", collapsed: {},
			sizes: { "reader:pdf:m1": { width: 999 }, [FILES_WINDOW_ID]: { width: 300 } },
		};
		const next = resetSizes(start, 1200);
		assert.equal(next.columns[0]!.width, 1200 - FILES_STRIP_WIDTH);
		assert.equal(next.columns[0]!.width, 980);
		assert.equal(next.columns[1]!.width, FILES_STRIP_WIDTH);
		assert.equal(next.columns[1]!.width, 220);
		assert.equal(next.sizes, undefined, "all per-window overrides cleared");
		assert.equal(next.floating, floating);
		assert.equal(next.focusedId, "reader:pdf:m1");
		assert.equal(start.columns[1]!.width, 300, "input untouched");
	});

	it("6. initialPanelItems opens the files item once on a fresh subject chat", () => {
		const files: PanelItem = { kind: "files", id: "files", title: "Files", subjectId: "s1" };
		assert.deepEqual(initialPanelItems({ items: [], activeKey: null }, false, "s1"), [files]);
		assert.deepEqual(initialPanelItems(emptyPanel, false, "s1"), [files]);
		assert.deepEqual(initialPanelItems(emptyPanel, true, "s1"), [], "marker prevents a second open");
		const saved: PanelItem = { kind: "pdf", id: "m1", title: "M1" };
		assert.deepEqual(initialPanelItems({ items: [saved], activeKey: "pdf:m1" }, false, "s1"), [saved]);
		assert.deepEqual(initialPanelItems({ items: [saved], activeKey: "pdf:m1" }, true, "s1"), [saved]);
		assert.deepEqual(initialPanelItems(emptyPanel, false, undefined), [], "no subject ⇒ nothing");
	});

	it("7. closing the strip leaves zero columns and no pure helper re-adds it", () => {
		const fresh = defaultWorkspaceLayout();
		const closed = workspaceReducer(fresh, { type: "close", id: FILES_WINDOW_ID });
		assert.equal(closed.columns.length, 0);
		assert.deepEqual(parseWorkspaceLayout(serializeWorkspaceLayout(closed))?.columns, []);

		// No strip exists, so a new window docks right in a single column; the
		// pure helpers never resurrect the closed strip.
		const docked = dockBeforeFilesStrip(closed, "reader:pdf:m1");
		assert.equal(docked.columns.length, 1);
		assert.deepEqual(docked.columns[0]!.windows, ["reader:pdf:m1"]);
		assert.equal(closed.columns.length, 0, "closed layout still empty");
		assert.equal(resetSizes(closed, 1200), closed, "reset on an empty layout is a no-op");
	});
});
