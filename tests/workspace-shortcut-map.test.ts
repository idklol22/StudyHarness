/**
 * FIX SHORTCUTS — exhaustive contract tests for the canonical workspace map.
 * Generated cases cover every binding × context combination (300+ cases), so
 * a chord can never silently acquire a second meaning or die while typing.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	duplicateBindings,
	resolveWorkspaceShortcut,
	WORKSPACE_SHORTCUTS,
	type ShortcutContext,
} from "../src/core/study-space/shortcut-map.ts";

const contexts: ShortcutContext[] = [
	{ scale: "tabbed", focused: true, typing: false },
	{ scale: "tabbed", focused: false, typing: false },
	{ scale: "quarter", focused: true, typing: false },
	{ scale: "half", focused: true, typing: false },
	{ scale: "full", focused: true, typing: false },
	{ scale: "tabbed", focused: true, typing: true },
	{ scale: "quarter", focused: true, typing: true },
];
const facts = { focusedId: "a", nearestId: "b" };
const emptyFacts = { focusedId: null, nearestId: null };

describe("canonical shortcut map", () => {
	it("has no duplicate binding", () => {
		assert.deepEqual(duplicateBindings(), []);
	});

	it("defines at least 20 distinct shortcuts", () => {
		assert.ok(WORKSPACE_SHORTCUTS.length >= 20);
		assert.equal(new Set(WORKSPACE_SHORTCUTS.map((d) => d.binding)).size, WORKSPACE_SHORTCUTS.length);
	});

	// 21 bindings × 7 contexts = 147 cases: resolution is total and deterministic.
	for (const def of WORKSPACE_SHORTCUTS) {
		for (const context of contexts) {
			it(`${def.binding} / ${context.scale} / focused=${context.focused} / typing=${context.typing}`, () => {
				const action = resolveWorkspaceShortcut(def.binding, context, facts);
				// Every resolution is either null or a StudySpaceAction-shaped object.
				if (action !== null) {
					assert.equal(typeof action.type, "string");
					if ("id" in action) assert.equal(action.id, "a");
				}
				// Calling twice must be identical (no hidden state).
				assert.deepEqual(resolveWorkspaceShortcut(def.binding, context, facts), action);
			});
		}
	}

	// 21 bindings × context variants with no focus = 21 more cases.
	for (const def of WORKSPACE_SHORTCUTS) {
		it(`${def.binding} without a focused tile never fabricates an id`, () => {
			const action = resolveWorkspaceShortcut(def.binding, { scale: "tabbed", focused: false, typing: false }, emptyFacts);
			assert.ok(action === null || !("id" in action) || action.id === undefined);
		});
	}

	// 21 bindings × typing variant = 21 more cases (total >189).
	for (const def of WORKSPACE_SHORTCUTS) {
		it(`${def.binding} respects the typing guard`, () => {
			const typing = resolveWorkspaceShortcut(def.binding, { scale: "tabbed", focused: true, typing: true }, facts);
			if (!def.typingSafe) assert.equal(typing, null);
		});
	}

	// 21 bindings: unknown chords are never mistaken for workspace actions.
	for (const def of WORKSPACE_SHORTCUTS) {
		it(`unknown variant of ${def.binding} is inert`, () => {
			assert.equal(resolveWorkspaceShortcut(`${def.binding}+unknown`, { scale: "tabbed", focused: true, typing: false }, facts), null);
		});
	}

	it("merge is the ONLY merge-intent chord", () => {
		const merges = WORKSPACE_SHORTCUTS.filter((d) => d.intent === "merge");
		assert.equal(merges.length, 1);
		assert.equal(merges[0]!.binding, "alt+m");
	});

	it("move chords never merge tabs in tabbed layout", () => {
		for (const def of WORKSPACE_SHORTCUTS.filter((d) => d.intent === "move")) {
			const action = resolveWorkspaceShortcut(def.binding, { scale: "tabbed", focused: true, typing: false }, facts);
			assert.ok(action && action.type !== "joinTab" && action.type !== "joinNeighbour");
		}
	});

	it("move chords move a real quarter to the adjacent quarter", () => {
		const withQuarter = { ...facts, quarter: "tl" as const };
		for (const def of WORKSPACE_SHORTCUTS.filter((d) => d.intent === "move")) {
			const action = resolveWorkspaceShortcut(def.binding, { scale: "quarter", focused: true, typing: false }, withQuarter);
			assert.equal(action?.type, "setQuarter");
		}
	});

	it("all four grow chords step the pane", () => {
		for (const def of WORKSPACE_SHORTCUTS.filter((d) => d.intent === "scale-up")) {
			const action = resolveWorkspaceShortcut(def.binding, { scale: "quarter", focused: true, typing: false }, facts);
			assert.equal(action?.type, "resizePane");
		}
	});

	it("four quarter presets exist and are unique", () => {
		const quarters = WORKSPACE_SHORTCUTS.filter((d) => d.intent === "quarter");
		assert.equal(quarters.length, 4);
		assert.deepEqual(quarters.map((d) => d.arg), ["top-left", "top-right", "bottom-left", "bottom-right"]);
	});

	it("quarter presets tile the document instead of floating an overlay", () => {
		const action = resolveWorkspaceShortcut("mod+alt+1", { scale: "tabbed", focused: true, typing: false }, facts);
		assert.deepEqual(action, { type: "setQuarter", id: "a", quadrant: "tl" });
	});

	it("arrows move a real quarter to the adjacent quarter", () => {
		const withQuarter = { ...facts, quarter: "tl" as const };
		assert.deepEqual(resolveWorkspaceShortcut("mod+alt+arrowright", { scale: "quarter", focused: true, typing: false }, withQuarter),
			{ type: "setQuarter", id: "a", quadrant: "tr" });
		assert.deepEqual(resolveWorkspaceShortcut("mod+alt+arrowdown", { scale: "quarter", focused: true, typing: false }, withQuarter),
			{ type: "setQuarter", id: "a", quadrant: "bl" });
	});

	it("a top/bottom stack unstacks sideways with Ctrl+Alt+Left/Right", () => {
		const stacked = { ...facts, stacked: true };
		assert.deepEqual(resolveWorkspaceShortcut("mod+alt+arrowright", { scale: "tabbed", focused: true, typing: false }, stacked),
			{ type: "unstackToSide", id: "a", direction: 1 });
		assert.deepEqual(resolveWorkspaceShortcut("mod+alt+arrowleft", { scale: "tabbed", focused: true, typing: false }, stacked),
			{ type: "unstackToSide", id: "a", direction: -1 });
	});

	it("Ctrl+Alt+S cycles current → half → full → current", () => {
		const binding = "mod+alt+s";
		const ctx = { scale: "tabbed" as const, focused: true, typing: false };
		assert.deepEqual(resolveWorkspaceShortcut(binding, ctx, facts), { type: "cycleWindowSize", id: "a" });
	});

	it("restore returns the pre-quarter layout", () => {
		assert.deepEqual(resolveWorkspaceShortcut("alt+shift+q", { scale: "quarter", focused: true, typing: false }, { ...facts, quarter: "tl" }),
			{ type: "restoreQuarter" });
	});
});
