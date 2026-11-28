/**
 * 02-T148 — pure workflow root rules: migration, storage round-trip, the root
 * reducer (create / rename / duplicate / delete, grid wrapping, cross-workflow
 * tile moves) and duplicate isolation. node:test via tsx; no DOM, no React.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	columnTileIds,
	emptyStudySpace,
	parseStudySpace,
	serializeStudySpace,
	STUDY_SPACE_STORAGE_KEY,
	studySpaceReducer,
	type Column,
	type StudySpaceState,
	type TileRef,
} from "../src/core/study-space/layout.ts";
import {
	activeWorkflow,
	nextWorkflowId,
	parseWorkflowState,
	readWorkflowState,
	serializeWorkflowState,
	workflowReducer,
	workflowStateFromV1,
	WORKFLOW_NAME_MAX,
	WORKFLOW_STORAGE_KEY,
	writeWorkflowState,
	type Workflow,
	type WorkflowAction,
	type WorkflowState,
} from "../src/core/study-space/workflows.ts";

const tile = (id: string, extra: Partial<TileRef> = {}): TileRef => ({
	id,
	kind: "pdf",
	subjectId: "s1",
	title: `Tile ${id}`,
	...extra,
});

const column = (id: string, tabIds: string[], rowId?: string): Column => ({
	id,
	width: "full",
	groups: tabIds.length ? [{ id: `g-${id}`, tabIds: [...tabIds], activeTabId: tabIds[0]! }] : [],
	split: 0.5,
	...(rowId ? { rowId } : {}),
});

const gridWith = (tabIds: string[], tiles: TileRef[]): StudySpaceState => ({
	...emptyStudySpace(),
	columns: tabIds.length ? [column("col-1", tabIds)] : [],
	tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
	focusedTileId: tabIds[0] ?? null,
});

const wf = (id: string, name: string, grid: StudySpaceState): Workflow => ({ id, name, grid });
const root = (workflows: Workflow[], activeWorkflowId = workflows[0]!.id, zoom: WorkflowState["zoom"] = "grid"): WorkflowState => ({
	workflows,
	activeWorkflowId,
	zoom,
});

const reduce = (state: WorkflowState, action: WorkflowAction): WorkflowState => workflowReducer(state, action);

function memoryStorage(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	return {
		data,
		getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
		setItem(key: string, value: string) { data.set(key, value); },
	};
}

describe("02-T148 — v1 → v2 migration", () => {
	it("migrates a valid v1 grid into a single first workflow", () => {
		const v1 = gridWith(["a"], [tile("a")]);
		const migrated = workflowStateFromV1(serializeStudySpace(v1));
		assert.deepEqual(migrated.workflows.map((w) => [w.id, w.name]), [["wf-1", "Workflow 1"]]);
		assert.equal(migrated.activeWorkflowId, "wf-1");
		assert.equal(migrated.zoom, "grid");
		assert.deepEqual(
			migrated.workflows[0]!.grid.columns.map((c) => columnTileIds(c)),
			[["a"]],
		);
	});

	it("turns a v1 overviewOpen record into zoom 'overview'", () => {
		const v1 = { ...gridWith(["a"], [tile("a")]), overviewOpen: true };
		const migrated = workflowStateFromV1(serializeStudySpace(v1));
		assert.equal(migrated.zoom, "overview");
		// The grid's own flag stays in the v1 record; v2 owns the zoom stage.
		assert.equal(migrated.workflows[0]!.grid.overviewOpen, true);
	});

	it("v2 wins over v1; a corrupt v2 falls back to the v1 key", () => {
		const v1 = gridWith(["v1-tile"], [tile("v1-tile")]);
		const v2 = root([wf("wf-1", "Mine", gridWith(["v2-tile"], [tile("v2-tile")]))]);
		const storage = memoryStorage({
			[STUDY_SPACE_STORAGE_KEY]: serializeStudySpace(v1),
			[WORKFLOW_STORAGE_KEY]: serializeWorkflowState(v2),
		});
		assert.equal(readWorkflowState(undefined, storage).workflows[0]!.name, "Mine");

		storage.data.set(WORKFLOW_STORAGE_KEY, "{not json");
		const fallback = readWorkflowState(undefined, storage);
		assert.equal(fallback.workflows.length, 1);
		assert.equal(fallback.workflows[0]!.grid.tiles["v1-tile"]?.title, "Tile v1-tile");
		assert.equal(storage.data.get(STUDY_SPACE_STORAGE_KEY), serializeStudySpace(v1), "v1 bytes untouched");
	});

	it("missing v1 and v2 yields one empty workflow", () => {
		const state = parseWorkflowState(null, null);
		assert.equal(state.workflows.length, 1);
		assert.equal(state.workflows[0]!.id, "wf-1");
		assert.equal(state.workflows[0]!.name, "Workflow 1");
		assert.deepEqual(state.workflows[0]!.grid.tiles, {});
		assert.equal(state.zoom, "grid");
	});

	it("repairs duplicate ids and invalid names on parse", () => {
		const parsed = parseWorkflowState(JSON.stringify({
			workflows: [
				{ id: "wf-1", name: "  ", grid: {} },
				{ id: "wf-1", name: "x".repeat(100), grid: {} },
			],
			activeWorkflowId: "wf-1",
			zoom: "bogus",
		}));
		assert.notEqual(parsed.workflows[0]!.id, parsed.workflows[1]!.id, "ids deduped");
		assert.equal(parsed.workflows[0]!.name, "Workflow 1", "empty name gets fallback");
		assert.equal(parsed.workflows[1]!.name.length, WORKFLOW_NAME_MAX, "long name capped");
		assert.equal(parsed.zoom, "grid");
		assert.ok(parsed.workflows.every((w) => w.id.startsWith("wf-")));
	});

	it("serialize/parse round-trips every workflow's v1 grid exactly", () => {
		const a = gridWith(["a", "b"], [tile("a"), tile("b")]);
		const b = { ...gridWith(["c"], [tile("c")]), overviewOpen: false };
		const state = root(
			[wf("wf-1", "A", a), wf("wf-2", "B", b)],
			"wf-2",
			"overview",
		);
		const round = parseWorkflowState(serializeWorkflowState(state));
		assert.equal(round.activeWorkflowId, "wf-2");
		assert.equal(round.zoom, "overview");
		assert.deepEqual(round.workflows.map((w) => [w.id, w.name]), [["wf-1", "A"], ["wf-2", "B"]]);
		assert.deepEqual(
			round.workflows.map((w) => serializeStudySpace(w.grid)),
			state.workflows.map((w) => serializeStudySpace(w.grid)),
		);
		// The persisted grid bytes are the v1 shape, not a new format.
		const bytes = JSON.parse(serializeWorkflowState(state)) as { workflows: Array<{ grid: Record<string, unknown> }> };
		assert.ok(Array.isArray(bytes.workflows[0]!.grid.columns));
		assert.ok(bytes.workflows[0]!.grid.tiles && typeof bytes.workflows[0]!.grid.tiles === "object");
	});

	it("writeWorkflowState persists under the v2 key only", () => {
		const storage = memoryStorage();
		const state = root([wf("wf-1", "Only", emptyStudySpace())]);
		writeWorkflowState(state, storage);
		assert.equal(storage.data.has(WORKFLOW_STORAGE_KEY), true);
		assert.equal(storage.data.has(STUDY_SPACE_STORAGE_KEY), false);
		assert.deepEqual(parseWorkflowState(storage.data.get(WORKFLOW_STORAGE_KEY)).workflows[0]!.name, "Only");
	});
});

describe("02-T148 — root reducer: lifecycle actions", () => {
	const base = () => root([
		wf("wf-1", "Alpha", gridWith(["a"], [tile("a")])),
		wf("wf-2", "Beta", gridWith(["b"], [tile("b")])),
	]);

	it("createWorkflow appends wf-N, trims the name and activates the new workflow", () => {
		const next = reduce(base(), { type: "createWorkflow", name: "  Gamma  " });
		assert.equal(next.workflows.length, 3);
		assert.deepEqual([next.workflows[2]!.id, next.workflows[2]!.name], ["wf-3", "Gamma"]);
		assert.equal(next.activeWorkflowId, "wf-3");
		assert.deepEqual(next.workflows[2]!.grid.tiles, {});

		const fallback = reduce(base(), { type: "createWorkflow", name: "   " });
		assert.equal(fallback.workflows[2]!.name, "Workflow 3");
	});

	it("renameWorkflow trims, caps at 60, ignores empty names", () => {
		const baseState = base();
		const renamed = reduce(baseState, { type: "renameWorkflow", id: "wf-1", name: "  Renamed  " });
		assert.equal(renamed.workflows[0]!.name, "Renamed");
		assert.equal(reduce(baseState, { type: "renameWorkflow", id: "wf-1", name: "   " }), baseState);
		const long = reduce(baseState, { type: "renameWorkflow", id: "wf-1", name: "x".repeat(100) });
		assert.equal(long.workflows[0]!.name.length, WORKFLOW_NAME_MAX);
		assert.equal(reduce(baseState, { type: "renameWorkflow", id: "missing", name: "x" }), baseState);
	});

	it("duplicateWorkflow deep-clones the grid, names the copy and activates it", () => {
		const withDraft = base();
		withDraft.workflows[0]!.grid.tiles["a"] = tile("a", { state: { draft: "keep" } });
		const next = reduce(withDraft, { type: "duplicateWorkflow", id: "wf-1" });
		assert.equal(next.workflows.length, 3);
		assert.deepEqual([next.workflows[1]!.id, next.workflows[1]!.name], ["wf-3", "Copy of Alpha"]);
		assert.equal(next.activeWorkflowId, "wf-3");
		assert.notEqual(next.workflows[1]!.grid, withDraft.workflows[0]!.grid, "grid is a new object");
		assert.notEqual(next.workflows[1]!.grid.tiles["a"], withDraft.workflows[0]!.grid.tiles["a"]);
		assert.deepEqual(next.workflows[1]!.grid.tiles["a"]?.state, { draft: "keep" });
		const baseState = base();
		assert.equal(reduce(baseState, { type: "duplicateWorkflow", id: "missing" }), baseState);
	});

	it("a duplicate is independent: edits and closes do not touch the source", () => {
		const copy = reduce(base(), { type: "duplicateWorkflow", id: "wf-1" });
		const copyId = copy.activeWorkflowId;
		const edited = reduce(copy, { type: "grid", action: { type: "close", id: "a" } });
		const source = edited.workflows.find((w) => w.id === "wf-1")!;
		const editedCopy = edited.workflows.find((w) => w.id === copyId)!;
		assert.equal(source.grid.tiles["a"]?.id, "a", "source still has the tile");
		assert.equal(editedCopy.grid.tiles["a"], undefined, "copy lost the tile");
		// Conversely, a grid edit in the source leaves the copy alone.
		const sourceOnly = reduce(copy, {
			type: "grid",
			action: { type: "open", tile: tile("new"), opts: { focus: true } },
		});
		assert.notEqual(sourceOnly.workflows.find((w) => w.id === copyId)!.grid.tiles["new"], undefined);
	});

	it("deleteWorkflow activates the previous neighbour (or first), last is a no-op", () => {
		const three = root([
			wf("wf-1", "A", emptyStudySpace()),
			wf("wf-2", "B", emptyStudySpace()),
			wf("wf-3", "C", emptyStudySpace()),
		], "wf-3");
		const deleted = reduce(three, { type: "deleteWorkflow", id: "wf-3" });
		assert.deepEqual(deleted.workflows.map((w) => w.id), ["wf-1", "wf-2"]);
		assert.equal(deleted.activeWorkflowId, "wf-2", "previous neighbour wins");

		const first = reduce(three, { type: "deleteWorkflow", id: "wf-1" });
		assert.equal(first.activeWorkflowId, "wf-3", "deleting a non-active workflow keeps the active one");
		const deleteFirstActive = reduce({ ...three, activeWorkflowId: "wf-1" }, { type: "deleteWorkflow", id: "wf-1" });
		assert.equal(deleteFirstActive.activeWorkflowId, "wf-2", "deleting the first active falls back to the first survivor");

		const one = root([wf("wf-1", "Only", emptyStudySpace())]);
		assert.equal(reduce(one, { type: "deleteWorkflow", id: "wf-1" }), one, "last workflow cannot be deleted");
	});

	it("nextWorkflowId is collision-free against arbitrary ids", () => {
		assert.equal(nextWorkflowId([wf("wf-1", "", emptyStudySpace()), wf("wf-2", "", emptyStudySpace())]), "wf-3");
		assert.equal(nextWorkflowId([wf("wf-9", "", emptyStudySpace())]), "wf-10");
		assert.ok(!nextWorkflowId([wf("wf-3", "", emptyStudySpace()), wf("wf-3-x", "", emptyStudySpace())]).startsWith("wf-3"));
	});
});

describe("02-T148 — root reducer: zoom and selection", () => {
	it("zoomOut walks grid → overview → workflows and zoomIn reverses", () => {
		let state = root([wf("wf-1", "A", emptyStudySpace())]);
		assert.equal(state.zoom, "grid");
		state = reduce(state, { type: "zoomOut" });
		assert.equal(state.zoom, "overview");
		state = reduce(state, { type: "zoomOut" });
		assert.equal(state.zoom, "workflows");
		state = reduce(state, { type: "zoomOut" });
		assert.equal(state.zoom, "workflows", "stays at workflows");
		state = reduce(state, { type: "zoomIn" });
		assert.equal(state.zoom, "overview");
		state = reduce(state, { type: "zoomIn" });
		assert.equal(state.zoom, "grid");
		state = reduce(state, { type: "zoomIn" });
		assert.equal(state.zoom, "grid", "stays at grid");
	});

	it("setZoom is a direct assignment", () => {
		const state = root([wf("wf-1", "A", emptyStudySpace())]);
		assert.equal(reduce(state, { type: "setZoom", zoom: "workflows" }).zoom, "workflows");
		const gridState = reduce(state, { type: "setZoom", zoom: "workflows" });
		assert.equal(reduce(gridState, { type: "setZoom", zoom: "workflows" }), gridState, "same zoom is a no-op");
	});

	it("selectWorkflow and switchWorkflow wrap modulo and reset to grid", () => {
		const state = root([
			wf("wf-1", "A", emptyStudySpace()),
			wf("wf-2", "B", emptyStudySpace()),
			wf("wf-3", "C", emptyStudySpace()),
		], "wf-1", "workflows");

		const prev = reduce(state, { type: "switchWorkflow", direction: -1 });
		assert.equal(prev.activeWorkflowId, "wf-3", "wraps to the last workflow");
		assert.equal(prev.zoom, "grid");
		const next = reduce({ ...state, activeWorkflowId: "wf-3" }, { type: "switchWorkflow", direction: 1 });
		assert.equal(next.activeWorkflowId, "wf-1", "wraps to the first workflow");

		assert.equal(reduce(state, { type: "selectWorkflow", id: "wf-2" }).activeWorkflowId, "wf-2");
		assert.equal(reduce(state, { type: "selectWorkflow", id: "missing" }), state, "unknown id is a no-op");
	});
});

describe("02-T148 — grid wrapper", () => {
	it("applies a wrapped action to the active grid only", () => {
		const state = root([
			wf("wf-1", "A", gridWith(["a"], [tile("a")])),
			wf("wf-2", "B", gridWith(["b"], [tile("b")])),
		], "wf-1");
		const next = reduce(state, { type: "grid", action: { type: "close", id: "a" } });
		assert.equal(next.workflows[0]!.grid.tiles["a"], undefined);
		assert.equal(next.workflows[1]!.grid.tiles["b"]?.id, "b", "other workflow untouched");
		assert.deepEqual(state.workflows[0]!.grid.tiles["a"]?.id, "a", "input unchanged");
	});

	it("intercepts grid setOverview and maps it to root zoom", () => {
		const state = root([wf("wf-1", "A", emptyStudySpace())]);
		const opened = reduce(state, { type: "grid", action: { type: "setOverview", open: true } });
		assert.equal(opened.zoom, "overview");
		assert.equal(opened.workflows[0]!.grid.overviewOpen, false, "grid.overviewOpen is never the UI source");
		const closed = reduce(opened, { type: "grid", action: { type: "setOverview", open: false } });
		assert.equal(closed.zoom, "grid");
	});

	it("routes a v1 overviewDrop to the current workflow's grid", () => {
		const grid = gridWith(["a", "b"], [tile("a"), tile("b")]);
		const state = root([wf("wf-1", "A", grid)]);
		const next = reduce(state, {
			type: "grid",
			action: { type: "overviewDrop", id: "a", drop: { type: "empty" } },
		});
		assert.equal(next.workflows[0]!.grid.focusedTileId, "a");
	});
});

describe("02-T148 — moveTileToWorkflow", () => {
	const twoWorkflows = () => root([
		wf("wf-1", "A", gridWith(["a"], [tile("a", { state: { draft: "hello", page: 3 } })])),
		wf("wf-2", "B", gridWith(["b"], [tile("b")])),
	]);

	it("moves a tile across workflows with its TileRef state intact", () => {
		const next = reduce(twoWorkflows(), {
			type: "moveTileToWorkflow",
			tileId: "a",
			fromWorkflowId: "wf-1",
			toWorkflowId: "wf-2",
		});
		const source = next.workflows[0]!;
		const target = next.workflows[1]!;
		assert.equal(source.grid.tiles["a"], undefined, "source closed the tile");
		assert.equal(target.grid.tiles["a"]?.state?.draft, "hello");
		assert.equal(target.grid.tiles["a"]?.state?.page, 3);
		assert.deepEqual(columnTileIds(target.grid.columns[0]!), ["b", "a"], "tile opened into the target grid");
	});

	it("moves a tile into a target row when rowId is supplied", () => {
		const state = twoWorkflows();
		state.workflows[1]!.grid = {
			...state.workflows[1]!.grid,
			rows: [{ id: "row-1" }, { id: "row-2", scratch: true }],
		};
		const next = reduce(state, {
			type: "moveTileToWorkflow",
			tileId: "a",
			fromWorkflowId: "wf-1",
			toWorkflowId: "wf-2",
			rowId: "row-2",
		});
		const target = next.workflows[1]!.grid;
		const home = target.columns.find((c) => columnTileIds(c).includes("a"))!;
		assert.equal(home.rowId, "row-2");
		assert.equal(target.tiles["a"]?.state?.draft, "hello");
	});

	it("re-dropping onto a workflow that owns the tile focuses and switches to it", () => {
		const state = root([
			wf("wf-1", "A", gridWith(["a"], [tile("a")])),
			wf("wf-2", "B", gridWith(["a", "b"], [tile("a"), tile("b")])),
		], "wf-1");
		const next = reduce(state, {
			type: "moveTileToWorkflow",
			tileId: "a",
			fromWorkflowId: "wf-1",
			toWorkflowId: "wf-2",
		});
		assert.equal(next.activeWorkflowId, "wf-2");
		assert.equal(next.zoom, "grid");
		assert.equal(activeWorkflow(next).grid.focusedTileId, "a");
	});

	it("no-ops for equal ids, missing sides, unknown tiles and unknown workflows", () => {
		const state = twoWorkflows();
		for (const action of [
			{ type: "moveTileToWorkflow" as const, tileId: "a", fromWorkflowId: "wf-1", toWorkflowId: "wf-1" },
			{ type: "moveTileToWorkflow" as const, tileId: "a", fromWorkflowId: "wf-1", toWorkflowId: "missing" },
			{ type: "moveTileToWorkflow" as const, tileId: "missing", fromWorkflowId: "wf-1", toWorkflowId: "wf-2" },
		]) {
			assert.equal(reduce(state, action), state);
		}
	});
});
