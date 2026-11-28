/**
 * 02-T148 — named study-space workflows with a third, zoomed-out stage.
 * No React, no DOM, no IO in the pure rules: the shell imports these through
 * `@/src/core` and the same rules are pinned by tests/study-space-workflows*.
 *
 * A workflow's `grid` is exactly the legacy `StudySpaceState` shape (including
 * T147 rows). This module never changes the v1 helpers or the v1 storage bytes:
 * it owns only the v2 root record and the migration from one v1 grid.
 */
import {
	STUDY_SPACE_STORAGE_KEY,
	emptyStudySpace,
	parseStudySpace,
	serializeStudySpace,
	studySpaceReducer,
	type StudySpaceAction,
	type StudySpaceState,
	type StudySpaceStorage,
	type TileRef,
} from "./layout.ts";

/** The v2 root key. The v1 key stays untouched for downgrade/compatibility. */
export const WORKFLOW_STORAGE_KEY = "lh.studyspace.v2";

/** Shared with the switcher's inline name field. */
export const WORKFLOW_NAME_MAX = 60;

/** Accumulated ctrl+wheel pixels before a zoom stage changes. */
export const PINCH_ZOOM_THRESHOLD = 80;

export type WorkflowZoom = "grid" | "overview" | "workflows";

export interface Workflow {
	id: string;
	name: string;
	grid: StudySpaceState;
}

export interface WorkflowState {
	workflows: Workflow[];
	activeWorkflowId: string;
	zoom: WorkflowZoom;
}

/** v2 storage uses the same tiny port as v1, under a different key. */
export type WorkflowStorage = StudySpaceStorage;

export type WorkflowAction =
	| { type: "grid"; action: StudySpaceAction }
	| { type: "setZoom"; zoom: WorkflowZoom }
	| { type: "zoomOut" } | { type: "zoomIn" }
	| { type: "selectWorkflow"; id: string }
	| { type: "switchWorkflow"; direction: -1 | 1 }
	| { type: "createWorkflow"; name?: string }
	| { type: "renameWorkflow"; id: string; name: string }
	| { type: "duplicateWorkflow"; id: string }
	| { type: "deleteWorkflow"; id: string }
	| { type: "moveTileToWorkflow"; tileId: string; fromWorkflowId: string; toWorkflowId: string;
		rowId?: string; columnId?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isZoom = (value: unknown): value is WorkflowZoom =>
	value === "grid" || value === "overview" || value === "workflows";

/** Trim, drop empties and cap at 60 characters. Never mutate the input. */
export function normalizeWorkflowName(value: unknown, fallback = ""): string {
	const text = typeof value === "string" ? value.trim() : "";
	return (text || fallback).slice(0, WORKFLOW_NAME_MAX);
}

/** Deterministic, collision-free `wf-N` derived from every existing workflow id. */
export function nextWorkflowId(workflows: readonly Workflow[]): string {
	let max = 0;
	const used = new Set(workflows.map((workflow) => workflow.id));
	for (const id of used) {
		const match = /^wf-(\d+)$/.exec(id);
		if (match) max = Math.max(max, Number(match[1]!));
	}
	let candidate = `wf-${max + 1}`;
	while (used.has(candidate)) candidate = `wf-${max + 1}-${candidate.length}`;
	return candidate;
}

/** The active workflow, with defensive fallbacks so a bad id can never crash UI. */
export function activeWorkflow(state: WorkflowState): Workflow {
	if (!state || !Array.isArray(state.workflows) || state.workflows.length === 0) {
		return { id: "wf-1", name: "Workflow 1", grid: emptyStudySpace() };
	}
	return state.workflows.find((workflow) => workflow.id === state.activeWorkflowId)
		?? state.workflows[0]!;
}

function emptyWorkflowState(): WorkflowState {
	return {
		workflows: [{ id: "wf-1", name: "Workflow 1", grid: emptyStudySpace() }],
		activeWorkflowId: "wf-1",
		zoom: "grid",
	};
}

/** One v1 grid becomes one first workflow; `overviewOpen` becomes the zoom. */
export function workflowStateFromV1(raw: string | null | undefined): WorkflowState {
	const grid = parseStudySpace(raw);
	return {
		workflows: [{ id: "wf-1", name: "Workflow 1", grid }],
		activeWorkflowId: "wf-1",
		zoom: grid.overviewOpen ? "overview" : "grid",
	};
}

function gridFromRaw(value: unknown): StudySpaceState {
	if (typeof value === "string") return parseStudySpace(value);
	return parseStudySpace(isRecord(value) ? JSON.stringify(value) : null);
}

/**
 * Defensive v2 parse. Duplicate ids are re-issued, invalid/empty names get a
 * numbered fallback and every grid is repaired by the unchanged v1 parser.
 * A missing/corrupt v2 root migrates from `v1Raw`, then to one empty workflow.
 */
export function parseWorkflowState(
	raw: string | null | undefined,
	v1Raw?: string | null,
): WorkflowState {
	let root: unknown = null;
	if (typeof raw === "string") {
		try {
			root = JSON.parse(raw);
		} catch {
			root = null;
		}
	}
	if (isRecord(root) && Array.isArray(root.workflows) && root.workflows.length > 0) {
		const workflows: Workflow[] = [];
		const usedIds = new Set<string>();
		for (const [index, value] of root.workflows.entries()) {
			const record = isRecord(value) ? value : {};
			let id = typeof record.id === "string" && record.id ? record.id : `wf-${index + 1}`;
			if (usedIds.has(id)) id = nextWorkflowId(workflows);
			usedIds.add(id);
			workflows.push({
				id,
				name: normalizeWorkflowName(record.name, `Workflow ${index + 1}`),
				grid: gridFromRaw(record.grid),
			});
		}
		const active = typeof root.activeWorkflowId === "string"
			&& workflows.some((workflow) => workflow.id === root.activeWorkflowId)
			? root.activeWorkflowId
			: workflows[0]!.id;
		return { workflows, activeWorkflowId: active, zoom: isZoom(root.zoom) ? root.zoom : "grid" };
	}
	// A raw v1 grid passed directly as the test seam is migrated in place.
	if (isRecord(root) && Array.isArray(root.columns) && isRecord(root.tiles)) {
		return workflowStateFromV1(raw);
	}
	if (typeof v1Raw === "string") return workflowStateFromV1(v1Raw);
	return emptyWorkflowState();
}

/** Read v2 first; a missing/corrupt v2 record falls back to the v1 key. */
export function readWorkflowState(raw?: string | null, storage?: WorkflowStorage): WorkflowState {
	const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
	const read = (key: string): string | null => {
		try {
			return target?.getItem(key) ?? null;
		} catch {
			return null;
		}
	};
	return parseWorkflowState(raw === undefined ? read(WORKFLOW_STORAGE_KEY) : raw, read(STUDY_SPACE_STORAGE_KEY));
}

/** Stable, v1-compatible grid bytes inside the v2 root. */
export function serializeWorkflowState(state: WorkflowState): string {
	return JSON.stringify({
		workflows: state.workflows.map((workflow) => ({
			id: workflow.id,
			name: workflow.name,
			grid: JSON.parse(serializeStudySpace(workflow.grid)) as unknown,
		})),
		activeWorkflowId: state.activeWorkflowId,
		zoom: state.zoom,
	});
}

export function writeWorkflowState(state: WorkflowState, storage?: WorkflowStorage): void {
	try {
		const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
		target?.setItem(WORKFLOW_STORAGE_KEY, serializeWorkflowState(state));
	} catch {
		// Storage can be unavailable (private mode / SSR): never break the shell.
	}
}

function withGridAt(state: WorkflowState, index: number, grid: StudySpaceState): WorkflowState {
	if (index < 0 || !state.workflows[index] || state.workflows[index]!.grid === grid) return state;
	const workflows = state.workflows.slice();
	workflows[index] = { ...workflows[index]!, grid };
	return { ...state, workflows };
}

function gridOwnsTile(grid: StudySpaceState, id: string): boolean {
	return (grid.columns.some((column) => column.groups.some((group) => group.tabIds.includes(id))))
		|| Boolean(grid.floating?.[id]);
}

function moveTileBetween(
	state: WorkflowState,
	fromIndex: number,
	toIndex: number,
	tileId: string,
	columnId?: string,
	rowId?: string,
): WorkflowState {
	const source = state.workflows[fromIndex]!;
	const target = state.workflows[toIndex]!;
	// Captured BEFORE close: the whole TileRef (draft/page/parent links) travels.
	const ref: TileRef | undefined = source.grid.tiles[tileId];
	if (!ref) return state;
	const sourceGrid = studySpaceReducer(source.grid, { type: "close", id: tileId });
	if (sourceGrid === source.grid) return state;
	let targetGrid: StudySpaceState;
	if (rowId) {
		// moveTileToRow needs the tile in the target's tile map; seed it with the
		// captured ref so no renderer-owned state is lost in transit.
		const seeded: StudySpaceState = { ...target.grid, tiles: { ...target.grid.tiles, [tileId]: ref } };
		targetGrid = studySpaceReducer(seeded, {
			type: "moveTileToRow",
			id: tileId,
			toRowId: rowId,
			...(columnId ? { columnId } : {}),
		});
		if (targetGrid === seeded) return state;
	} else {
		targetGrid = studySpaceReducer(target.grid, {
			type: "open",
			tile: ref,
			opts: { ...(columnId ? { columnId } : {}), focus: true },
		});
		if (targetGrid === target.grid) return state;
	}
	const workflows = state.workflows.slice();
	workflows[fromIndex] = { ...source, grid: sourceGrid };
	workflows[toIndex] = { ...target, grid: targetGrid };
	return { ...state, workflows };
}

/** The one root reducer. Every changed branch returns fresh objects. */
export function workflowReducer(state: WorkflowState, action: WorkflowAction): WorkflowState {
	if (!state || !Array.isArray(state.workflows) || state.workflows.length === 0) return state;
	const index = Math.max(0, state.workflows.findIndex((workflow) => workflow.id === state.activeWorkflowId));
	switch (action.type) {
		case "grid": {
			// v2 never stores zoom in the grid: intercept the v1 overview toggle.
			if (action.action?.type === "setOverview") {
				return workflowReducer(state, { type: "setZoom", zoom: action.action.open ? "overview" : "grid" });
			}
			const grid = studySpaceReducer(activeWorkflow(state).grid, action.action);
			return withGridAt(state, index, grid);
		}
		case "setZoom":
			return state.zoom === action.zoom ? state : { ...state, zoom: action.zoom };
		case "zoomOut": {
			const zoom: WorkflowZoom = state.zoom === "grid" ? "overview" : "workflows";
			return state.zoom === zoom ? state : { ...state, zoom };
		}
		case "zoomIn": {
			const zoom: WorkflowZoom = state.zoom === "workflows" ? "overview" : "grid";
			return state.zoom === zoom ? state : { ...state, zoom };
		}
		case "selectWorkflow": {
			const at = state.workflows.findIndex((workflow) => workflow.id === action.id);
			if (at < 0) return state;
			const target = state.workflows[((at % state.workflows.length) + state.workflows.length) % state.workflows.length]!;
			if (target.id === state.activeWorkflowId && state.zoom === "grid") return state;
			return { ...state, activeWorkflowId: target.id, zoom: "grid" };
		}
		case "switchWorkflow": {
			const count = state.workflows.length;
			const next = (index + action.direction + count) % count;
			const target = state.workflows[next]!;
			if (target.id === state.activeWorkflowId && state.zoom === "grid") return state;
			return { ...state, activeWorkflowId: target.id, zoom: "grid" };
		}
		case "createWorkflow": {
			const id = nextWorkflowId(state.workflows);
			const number = Number(/^wf-(\d+)$/.exec(id)?.[1] ?? state.workflows.length + 1);
			const workflow: Workflow = { id, name: normalizeWorkflowName(action.name, `Workflow ${number}`), grid: emptyStudySpace() };
			return { ...state, workflows: [...state.workflows, workflow], activeWorkflowId: id };
		}
		case "renameWorkflow": {
			const name = normalizeWorkflowName(action.name);
			if (!name) return state;
			const at = state.workflows.findIndex((workflow) => workflow.id === action.id);
			if (at < 0 || state.workflows[at]!.name === name) return state;
			const workflows = state.workflows.slice();
			workflows[at] = { ...workflows[at]!, name };
			return { ...state, workflows };
		}
		case "duplicateWorkflow": {
			const at = state.workflows.findIndex((workflow) => workflow.id === action.id);
			if (at < 0) return state;
			const source = state.workflows[at]!;
			const id = nextWorkflowId(state.workflows);
			const copy: Workflow = {
				id,
				name: normalizeWorkflowName(`Copy of ${source.name}`).slice(0, WORKFLOW_NAME_MAX),
				grid: parseStudySpace(serializeStudySpace(source.grid)),
			};
			const workflows = state.workflows.slice();
			workflows.splice(at + 1, 0, copy);
			return { ...state, workflows, activeWorkflowId: id };
		}
		case "deleteWorkflow": {
			if (state.workflows.length <= 1) return state;
			const at = state.workflows.findIndex((workflow) => workflow.id === action.id);
			if (at < 0) return state;
			const workflows = state.workflows.filter((workflow) => workflow.id !== action.id);
			// The previous neighbour wins; at index 0 there is none, so the
			// first survivor does. `workflows[at-1]` refers to the surviving
			// array, so deleting wf-1 correctly lands on wf-2.
			const neighbour = workflows[Math.max(0, at - 1)]!;
			return {
				...state,
				workflows,
				activeWorkflowId: state.activeWorkflowId === action.id ? neighbour.id : state.activeWorkflowId,
			};
		}
		case "moveTileToWorkflow": {
			const { tileId, fromWorkflowId, toWorkflowId, rowId, columnId } = action;
			if (!tileId || fromWorkflowId === toWorkflowId) return state;
			const fromIndex = state.workflows.findIndex((workflow) => workflow.id === fromWorkflowId);
			const toIndex = state.workflows.findIndex((workflow) => workflow.id === toWorkflowId);
			if (fromIndex < 0 || toIndex < 0) return state;
			const source = state.workflows[fromIndex]!;
			const target = state.workflows[toIndex]!;
			if (!source.grid.tiles[tileId]) return state;
			if (gridOwnsTile(target.grid, tileId)) {
				// A repeat drop focuses the existing tile and reveals its workflow.
				return withGridAt(
					{ ...state, activeWorkflowId: toWorkflowId, zoom: "grid" },
					toIndex,
					studySpaceReducer(target.grid, { type: "focus", id: tileId }),
				);
			}
			return moveTileBetween(state, fromIndex, toIndex, tileId, columnId, rowId);
		}
		default:
			return state;
	}
}

/** Exact Ctrl+Alt+arrow detection. Meta/Shift and other chords never switch. */
export function workflowSwitchDirection(
	event: { key?: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean } | null | undefined,
): -1 | 1 | null {
	if (!event || !event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey) return null;
	const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
	if (key === "arrowleft") return -1;
	if (key === "arrowright") return 1;
	return null;
}

/**
 * Accumulate a trackpad pinch (a ctrl+wheel) into pixels — line mode is 16px —
 * and fire one zoom step at +/-80, resetting the accumulator. `dir > 0` means
 * zoom out one stage, `dir < 0` means zoom in one stage.
 */
export function zoomStepFromPinch(
	deltaY: number,
	deltaMode: number,
	accumulator: number,
): { acc: number; dir: -1 | 0 | 1; fired: boolean } {
	const delta = Number.isFinite(deltaY) ? deltaY : 0;
	const pixels = delta * (deltaMode === 1 ? 16 : 1);
	const acc = (Number.isFinite(accumulator) ? accumulator : 0) + pixels;
	if (Math.abs(acc) >= PINCH_ZOOM_THRESHOLD) {
		return { acc: 0, dir: acc > 0 ? 1 : -1, fired: true };
	}
	return { acc, dir: 0, fired: false };
}

/** Pure drop action emitted by the workflow switcher's thumbnail drag. */
export function workflowDropAction(
	tileId: string,
	fromWorkflowId: string,
	toWorkflowId: string,
	rowId?: string,
): WorkflowAction {
	return {
		type: "moveTileToWorkflow",
		tileId,
		fromWorkflowId,
		toWorkflowId,
		...(rowId ? { rowId } : {}),
	};
}
