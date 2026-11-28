/** FIX D — pure contracts for the pane scale/position keys, rebind guard,
 *  cheat-sheet merge and per-instance shortcut-recording flag. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	KEYBOARD_ACTIONS,
	actionForBinding,
	eventBinding,
	isTypingSafeWorkspaceBinding,
	keyActionConflicts,
	workspaceActionForBinding,
	type KeyAction,
} from "../src/core/keyboard.ts";
import {
	cheatSheetWorkspaceRows,
	isPaneScaleKeyAction,
	pagingRowForShortcut,
	paneKeyActionFor,
	paneScaleActionForEvent,
	paneMoveDirectionForAction,
	paneScaleDeltaForAction,
	studySpaceActionForWorkspace,
} from "../src/core/study-space/shortcuts.ts";
import {
	createShortcutRecording,
	isShortcutRecording,
	setShortcutRecording,
} from "../components/study-space/shortcut-capture.ts";
import { emptyStudySpace, studySpaceReducer, type StudySpaceState } from "../src/core/study-space/layout.ts";

const press = (init: { key: string; code: string; altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) =>
	({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...init }) as KeyboardEvent;

const PANE_BINDINGS: Record<string, string> = {
	"ws-scale-up": "alt+equal",
	"ws-scale-down": "alt+minus",
	"ws-pane-move-left": "alt+arrowleft",
	"ws-pane-move-right": "alt+arrowright",
	"ws-pane-move-up": "alt+arrowup",
	"ws-pane-move-down": "alt+arrowdown",
	"ws-row-move-up": "mod+shift+pageup",
	"ws-row-move-down": "mod+shift+pagedown",
};

describe("FIX D — pane registry bindings", () => {
	it("registers every pane/row chord once and resolves it through the live map", () => {
		for (const [id, binding] of Object.entries(PANE_BINDINGS)) {
			const def = KEYBOARD_ACTIONS.find((a) => a.id === id);
			assert.ok(def, `${id} is in the registry`);
			assert.equal(def!.binding, binding);
			assert.equal(def!.scope, "workspace");
			assert.equal(actionForBinding(binding), id as KeyAction);
			assert.equal(keyActionConflicts(binding, id as KeyAction).length, 0, `${binding} is unique`);
		}
		assert.equal(new Set(Object.values(PANE_BINDINGS)).size, Object.keys(PANE_BINDINGS).length);
	});

	it("Alt+= / Alt+- use physical Equal/Minus and cannot collide with browser zoom", () => {
		assert.equal(eventBinding(press({ key: "+", code: "Equal", altKey: true })), "alt+equal");
		assert.equal(eventBinding(press({ key: "-", code: "Minus", altKey: true })), "alt+minus");
		assert.equal(eventBinding(press({ key: "=", code: "Equal", altKey: true })), "alt+equal");
		// Browser zoom is Ctrl+= / Ctrl+- (and Ctrl+wheel); none is a registry
		// binding, and the resize chords keep their Mod+Alt prefix.
		assert.equal(actionForBinding("mod+equal"), undefined);
		assert.equal(actionForBinding("mod+minus"), undefined);
		assert.equal(actionForBinding("mod+alt+equal"), "ws-grow-width");
		assert.equal(actionForBinding("mod+alt+minus"), "ws-shrink-width");
	});

	it("bare Alt+Arrow is free for pane movement; focus/row moves have distinct chords", () => {
		assert.equal(actionForBinding("alt+arrowleft"), "ws-pane-move-left");
		assert.equal(actionForBinding("alt+arrowright"), "ws-pane-move-right");
		assert.equal(actionForBinding("alt+shift+arrowup"), "ws-focus-prev-window");
		assert.equal(actionForBinding("alt+shift+arrowdown"), "ws-focus-next-window");
		assert.equal(actionForBinding("mod+shift+arrowup"), "ws-move-up");
		assert.equal(actionForBinding("mod+shift+arrowdown"), "ws-move-down");
		// Up/down-within-column and cross-row moves are both reachable.
		const state = studySpaceReducer(emptyStudySpace(), {
			type: "open", tile: { id: "a", kind: "pdf", subjectId: "s1", title: "A" }, opts: { focus: true },
		});
		assert.deepEqual(studySpaceActionForWorkspace("ws-move-up", state), { type: "moveWindow", id: "a", direction: -1 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-row-move-down", state),
			{ type: "moveFocusedTileRow", direction: 1 });
		assert.deepEqual(studySpaceActionForWorkspace("ws-overview", state), { type: "setOverview", open: true });
	});
});

describe("FIX D — typing-safe rebinds", () => {
	it("explicitly marked workspace actions fire while typing; unmarked ones stay guarded", () => {
		assert.equal(isTypingSafeWorkspaceBinding("alt+x", "ws-scale-up"), true);
		assert.equal(isTypingSafeWorkspaceBinding("alt+x"), false);
		assert.equal(workspaceActionForBinding("alt+equal", true), "ws-scale-up");
		assert.equal(workspaceActionForBinding("alt+arrowleft", true), "ws-pane-move-left");
		assert.equal(workspaceActionForBinding("mod+shift+arrowup", true), "ws-move-up");
		assert.equal(workspaceActionForBinding("alt+bracketleft", true), null, "stack chords stay rejected");
		assert.equal(workspaceActionForBinding("alt+shift+arrowup", true), null, "focus-window is not marked safe");
		assert.equal(workspaceActionForBinding("?", true), null, "non-workspace actions stay out");
	});

	it("a rebind inherits its action's opt-in instead of dying in a note field", () => {
		// `ws-scale-up` is marked safe, so its override keeps firing while
		// typing; the guard is keyed on the resolved action, not the string.
		const overrides = { "ws-scale-up": "alt+j" };
		assert.equal(isTypingSafeWorkspaceBinding(overrides["ws-scale-up"], "ws-scale-up"), true);
		assert.deepEqual(keyActionConflicts("alt+j", "ws-scale-up", overrides), []);
	});
});

describe("FIX D — conflict detection", () => {
	it("spots a shadowed core binding, ignores self/display-only, and is override-aware", () => {
		assert.deepEqual(keyActionConflicts("mod+shift+k", "find"), ["open-model-picker"]);
		assert.deepEqual(keyActionConflicts("mod+shift+k", "open-model-picker"), []);
		assert.deepEqual(keyActionConflicts("tab", "find"), [], "surface-owned Tab is not shadowable here");
		const overrides = { "open-model-picker": "alt+k" };
		assert.deepEqual(keyActionConflicts("mod+shift+k", "find", overrides), []);
		assert.deepEqual(keyActionConflicts("alt+k", "find", overrides), ["open-model-picker"]);
	});
});

describe("FIX D — pane action contract", () => {
	it("maps action ids to Agent C's cycle/move shapes", () => {
		for (const id of Object.keys(PANE_BINDINGS)) if (id.startsWith("ws-pane-") || id.startsWith("ws-scale-")) {
			assert.equal(isPaneScaleKeyAction(id as KeyAction), true);
		}
		assert.equal(isPaneScaleKeyAction("ws-move-up"), false);
		assert.equal(paneScaleDeltaForAction("ws-scale-up"), 1);
		assert.equal(paneScaleDeltaForAction("ws-scale-down"), -1);
		assert.deepEqual(
			["left", "right", "up", "down"].map((direction) =>
				paneMoveDirectionForAction(`ws-pane-move-${direction}` as Parameters<typeof paneMoveDirectionForAction>[0])),
			["left", "right", "up", "down"],
		);
		assert.deepEqual(paneKeyActionFor("ws-scale-up"), { type: "cyclePaneScale", delta: 1 });
		assert.deepEqual(paneKeyActionFor("ws-scale-down"), { type: "cyclePaneScale", delta: -1 });
		assert.deepEqual(paneKeyActionFor("ws-pane-move-down"), { type: "movePane", direction: "down" });
		assert.equal(paneKeyActionFor("ws-move-up"), null);
	});

	it("resolves a real keyboard event the same way, with the typing guard", () => {
		assert.deepEqual(paneScaleActionForEvent(press({ key: "+", code: "Equal", altKey: true })),
			{ type: "cyclePaneScale", delta: 1 });
		assert.deepEqual(paneScaleActionForEvent(press({ key: "-", code: "Minus", altKey: true })),
			{ type: "cyclePaneScale", delta: -1 });
		assert.deepEqual(paneScaleActionForEvent(press({ key: "ArrowRight", code: "ArrowRight", altKey: true })),
			{ type: "movePane", direction: "right" });
		assert.deepEqual(paneScaleActionForEvent(press({ key: "=", code: "Equal", altKey: true }), true),
			{ type: "cyclePaneScale", delta: 1 }, "typing-safe chords still fire in a note field");
		assert.equal(paneScaleActionForEvent(press({ key: "=", code: "Equal", ctrlKey: true })), null,
			"browser zoom is not a pane chord");
		assert.equal(paneScaleActionForEvent(press({ key: "ArrowUp", code: "ArrowUp" })), null);
	});
});

describe("FIX D — cheat sheet merge and paging row", () => {
	it("prints one row per binding and lets the claimed gallery label win", () => {
		const rows = cheatSheetWorkspaceRows();
		const bindings = rows.map((row) => row.binding);
		assert.equal(new Set(bindings).size, bindings.length, "no duplicate chords");
		const snap = rows.find((row) => row.id === "ws-snap-left");
		assert.equal(snap, undefined, "claimed chord drops the registry row");
		const quarter = rows.find((row) => row.id === "ws-quarter-left");
		assert.equal(quarter?.label, "Quarter left");
		assert.equal(quarter?.source, "gallery");
		assert.ok(rows.find((row) => row.id === "ws-scale-up"));
		assert.ok(rows.find((row) => row.id === "ws-focus-5"), "unclaimed registry rows stay visible");
	});

	it("a gallery override that moves a claimed chord retires the old row", () => {
		const rows = cheatSheetWorkspaceRows({ "ws-quarter-left": "mod+alt+z" });
		assert.equal(rows.some((row) => row.id === "ws-snap-left"), true, "original chord is unclaimed again");
		assert.equal(rows.find((row) => row.id === "ws-quarter-left")?.binding, "mod+alt+z");
		assert.equal(new Set(rows.map((row) => row.binding)).size, rows.length);
	});

	it("paging targets the focused tile's row, never hardcoded row 0", () => {
		let state: StudySpaceState = emptyStudySpace();
		state = studySpaceReducer(state, { type: "open", tile: { id: "a", kind: "pdf", subjectId: "s1", title: "A" }, opts: { focus: true } });
		assert.equal(pagingRowForShortcut(state), "row-1");
		state = studySpaceReducer(state, { type: "addRow", tileId: "a" });
		assert.equal(pagingRowForShortcut(state), "row-2");
	});
});

describe("FIX D — per-instance shortcut recording", () => {
	it("one recorder cannot un-mute the shell while another is recording", () => {
		setShortcutRecording(false);
		const a = createShortcutRecording();
		const b = createShortcutRecording();
		a.set(true);
		b.set(true);
		assert.equal(isShortcutRecording(), true);
		a.set(false);
		assert.equal(isShortcutRecording(), true, "b still owns the flag");
		assert.equal(b.isActive(), true);
		b.release();
		assert.equal(isShortcutRecording(), false);
		assert.equal(b.isActive(), false);
		a.release();
		assert.equal(isShortcutRecording(), false);
		setShortcutRecording(false);
	});

	it("keeps the legacy owner-free API working", () => {
		setShortcutRecording(true);
		assert.equal(isShortcutRecording(), true);
		setShortcutRecording(false);
		assert.equal(isShortcutRecording(), false);
	});
});
